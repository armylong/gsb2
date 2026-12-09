package auditlog

import (
	"encoding/binary"
	"hash/crc32"
)

// Footer layout (all integers are varints unless noted):
//
//	footer body:
//	  footerMagic u32 | version u8
//	  fieldCount uvarint
//	  fields: name(len+bytes) | type u8 | nullable u8
//	  totalRows uvarint
//	  rowGroupCount uvarint
//	  per row group:
//	    rows uvarint | offset uvarint (absolute start of first chunk)
//	    per column:
//	      chunkRows u32 | validCount u32 | storedSize u32 | decodedSize u32
//	      zoneLen uvarint | zone bytes
//
// Chunks are written contiguously in (row group, column) order.  The reader
// recomputes every chunk offset from the group's first offset and walks
// forward, which makes any forged/overlapping length visible immediately.
var footerMagic = [4]byte{'A', 'F', 'L', 'T'}

const footerHeaderSize = 5 // magic + version

type chunkMeta struct {
	offset      int64
	rows        int
	validCount  int
	storedSize  int // payload bytes, excluding the chunk header
	decodedSize int
	zone        zoneMap
	typ         Type
}

type rowGroupMeta struct {
	rows   int
	offset int64
	chunks []chunkMeta
}

type footerMeta struct {
	schema    Schema
	totalRows int64
	groups    []rowGroupMeta
	footerLen int64 // length of the footer body
}

func encodeFooter(m footerMeta) ([]byte, error) {
	b := make([]byte, 0, 64+len(m.schema.Fields)*8+len(m.groups)*40)
	b = append(b, footerMagic[:]...)
	b = append(b, formatVersion)
	b = binary.AppendUvarint(b, uint64(len(m.schema.Fields)))
	for _, f := range m.schema.Fields {
		b = appendShortString(b, f.Name)
		b = append(b, byte(f.Type))
		if f.Nullable {
			b = append(b, 1)
		} else {
			b = append(b, 0)
		}
	}
	b = binary.AppendUvarint(b, uint64(m.totalRows))
	b = binary.AppendUvarint(b, uint64(len(m.groups)))
	for _, g := range m.groups {
		b = binary.AppendUvarint(b, uint64(g.rows))
		b = binary.AppendUvarint(b, uint64(g.offset))
		for _, c := range g.chunks {
			var fixed [16]byte
			binary.LittleEndian.PutUint32(fixed[0:4], uint32(c.rows))
			binary.LittleEndian.PutUint32(fixed[4:8], uint32(c.validCount))
			binary.LittleEndian.PutUint32(fixed[8:12], uint32(c.storedSize))
			binary.LittleEndian.PutUint32(fixed[12:16], uint32(c.decodedSize))
			b = append(b, fixed[:]...)
			z := encodeZone(c.zone)
			b = binary.AppendUvarint(b, uint64(len(z)))
			b = append(b, z...)
		}
	}
	return b, nil
}

// decodeFooter parses and fully validates footer metadata against the file
// geometry.  It never trusts a count before checking it against the bytes
// actually available.
func decodeFooter(body []byte, fileSize, footerStart int64) (footerMeta, error) {
	var m footerMeta
	if len(body) < footerHeaderSize {
		return m, wrapf(ErrCorruptFooter, "footer body is %d bytes", len(body))
	}
	if [4]byte(body[0:4]) != footerMagic {
		return m, wrapf(ErrCorruptFooter, "bad footer magic")
	}
	if body[4] != formatVersion {
		return m, wrapf(ErrUnsupported, "footer version %d", body[4])
	}
	p := body[footerHeaderSize:]

	fieldCount, n, err := readFooterUvarint(p)
	if err != nil {
		return m, err
	}
	p = p[n:]
	if fieldCount == 0 || fieldCount > MaxFieldsLimit {
		return m, wrapf(ErrInvalidSchema, "footer declares %d fields (limit %d)", fieldCount, MaxFieldsLimit)
	}
	// A field costs at least lenvarint + name + type + nullable >= 3 bytes.
	if fieldCount*3 > uint64(len(p)) {
		return m, wrapf(ErrCorruptFooter, "field count %d exceeds footer size", fieldCount)
	}
	fields := make([]Field, fieldCount)
	seen := make(map[string]struct{}, fieldCount)
	for i := range fields {
		name, rest, err := readFooterString(p, MaxNameBytes)
		if err != nil {
			return m, err
		}
		p = rest
		if len(p) < 2 {
			return m, wrapf(ErrCorruptFooter, "truncated field type")
		}
		typ := Type(p[0])
		if !typ.valid() {
			return m, wrapf(ErrInvalidSchema, "field %d has invalid type %d", i, p[0])
		}
		if _, dup := seen[name]; dup || name == "" {
			return m, wrapf(ErrInvalidSchema, "invalid or duplicate field name %q", name)
		}
		seen[name] = struct{}{}
		fields[i] = Field{Name: name, Type: typ, Nullable: p[1] != 0}
		if p[1] > 1 {
			return m, wrapf(ErrCorruptFooter, "field %q nullable flag %d", name, p[1])
		}
		p = p[2:]
	}
	m.schema = Schema{Fields: fields}

	totalRows, n, err := readFooterUvarint(p)
	if err != nil {
		return m, err
	}
	p = p[n:]
	if totalRows > uint64(MaxRowsLimit) {
		return m, wrapf(ErrTooLarge, "footer declares %d rows (limit %d)", totalRows, MaxRowsLimit)
	}
	m.totalRows = int64(totalRows)

	groupCount, n, err := readFooterUvarint(p)
	if err != nil {
		return m, err
	}
	p = p[n:]
	if groupCount > MaxRowGroupsLimit {
		return m, wrapf(ErrTooLarge, "footer declares %d row groups (limit %d)", groupCount, MaxRowGroupsLimit)
	}
	if totalRows > 0 && groupCount == 0 {
		return m, wrapf(ErrCorruptFooter, "footer declares rows but no row groups")
	}
	// Each group costs at least 2 varints + one chunk meta per field.
	perGroupMin := uint64(2 + uint64(fieldCount)*17)
	if groupCount > uint64(len(p))/perGroupMin+1 {
		return m, wrapf(ErrCorruptFooter, "row group count %d exceeds footer size", groupCount)
	}
	if groupCount*uint64(fieldCount) > MaxChunkMetas {
		return m, wrapf(ErrTooLarge, "footer declares %d chunk records (limit %d)", groupCount*uint64(fieldCount), MaxChunkMetas)
	}

	if groupCount > 0 {
		m.groups = make([]rowGroupMeta, groupCount)
	}
	expectOffset := int64(headerSize)
	var sumRows int64
	for gi := range m.groups {
		rows, n, err := readFooterUvarint(p)
		if err != nil {
			return m, err
		}
		p = p[n:]
		if rows > MaxRowGroupRows {
			return m, wrapf(ErrTooLarge, "row group %d declares %d rows (limit %d)", gi, rows, MaxRowGroupRows)
		}
		offset, n, err := readFooterUvarint(p)
		if err != nil {
			return m, err
		}
		p = p[n:]
		g := rowGroupMeta{rows: int(rows), offset: int64(offset), chunks: make([]chunkMeta, fieldCount)}
		if g.offset != expectOffset {
			return m, wrapf(ErrOverlapping, "row group %d starts at %d, expected %d", gi, g.offset, expectOffset)
		}
		if sumRows+int64(rows) > MaxRowsLimit {
			return m, wrapf(ErrTooLarge, "row groups imply more than %d rows", MaxRowsLimit)
		}
		sumRows += int64(rows)

		cur := g.offset
		for ci := range g.chunks {
			if len(p) < 16 {
				return m, wrapf(ErrCorruptFooter, "truncated chunk metadata")
			}
			c := chunkMeta{
				typ:         fields[ci].Type,
				offset:      cur,
				rows:        int(binary.LittleEndian.Uint32(p[0:4])),
				validCount:  int(binary.LittleEndian.Uint32(p[4:8])),
				storedSize:  int(binary.LittleEndian.Uint32(p[8:12])),
				decodedSize: int(binary.LittleEndian.Uint32(p[12:16])),
			}
			p = p[16:]
			if c.rows != g.rows {
				return m, wrapf(ErrInvalidIndex, "chunk %d/%d declares %d rows, group has %d", gi, ci, c.rows, g.rows)
			}
			if c.validCount < 0 || c.validCount > c.rows {
				return m, wrapf(ErrNullCountMismatch, "chunk %d/%d valid count %d for %d rows", gi, ci, c.validCount, c.rows)
			}
			if err := validateChunkSizes(c.typ, c.rows, c.storedSize, c.decodedSize); err != nil {
				return m, wrapf(errClass(err), "chunk %d/%d: %v", gi, ci, err)
			}
			zl, n, err := readFooterUvarint(p)
			if err != nil {
				return m, err
			}
			p = p[n:]
			if zl > uint64(len(p)) || zl > uint64(maxZoneStringBytes*2+64) {
				return m, wrapf(ErrCorruptFooter, "chunk %d/%d zone map length %d", gi, ci, zl)
			}
			zoneBytes := p[:zl]
			p = p[zl:]
			if len(zoneBytes) == 0 {
				return m, wrapf(ErrCorruptFooter, "chunk %d/%d missing zone map", gi, ci)
			}
			z, _, err := decodeZone(zoneBytes, c.typ)
			if err != nil {
				return m, wrapf(ErrCorruptFooter, "chunk %d/%d: %v", gi, ci, err)
			}
			c.zone = z
			chunkEnd := cur + int64(chunkHeaderSize) + int64(c.storedSize)
			if chunkEnd < cur {
				return m, wrapf(ErrOverlapping, "chunk %d/%d offset overflow", gi, ci)
			}
			if c.offset < headerSize || chunkEnd > footerStart {
				return m, wrapf(ErrOffsetOutOfRange, "chunk %d/%d spans [%d,%d) outside [%d,%d)", gi, ci, c.offset, chunkEnd, int64(headerSize), footerStart)
			}
			if chunkEnd > footerStart {
				return m, wrapf(ErrOverlapping, "chunk %d/%d overlaps footer", gi, ci)
			}
			g.chunks[ci] = c
			cur = chunkEnd
		}
		g.offset = int64(offset)
		expectOffset = cur
		m.groups[gi] = g
	}
	if sumRows != m.totalRows {
		return m, wrapf(ErrNullCountMismatch, "row groups sum to %d rows, footer declares %d", sumRows, m.totalRows)
	}
	if expectOffset != footerStart {
		return m, wrapf(ErrOverlapping, "last chunk ends at %d, footer starts at %d", expectOffset, footerStart)
	}
	if len(p) != 0 {
		return m, wrapf(ErrCorruptFooter, "%d trailing bytes in footer", len(p))
	}
	m.footerLen = int64(len(body))
	return m, nil
}

func readFooterUvarint(b []byte) (uint64, int, error) {
	v, n := binary.Uvarint(b)
	if n <= 0 {
		return 0, 0, wrapf(ErrCorruptFooter, "invalid uvarint")
	}
	return v, n, nil
}

func readFooterString(b []byte, max int) (string, []byte, error) {
	n, m := binary.Uvarint(b)
	if m <= 0 {
		return "", nil, wrapf(ErrCorruptFooter, "invalid string length")
	}
	b = b[m:]
	if n > uint64(max) {
		return "", nil, wrapf(ErrCorruptFooter, "string length %d exceeds limit %d", n, max)
	}
	if uint64(len(b)) < n {
		return "", nil, wrapf(ErrTruncated, "string extends past footer")
	}
	return string(b[:n]), b[n:], nil
}

// footerChecksum covers the whole footer body.
func footerChecksum(body []byte) uint32 { return crc32.ChecksumIEEE(body) }
