package auditlog

import (
	"bytes"
	"compress/flate"
	"encoding/binary"
	"hash/crc32"
	"math"
)

// Chunk layout.  Every column chunk starts with a fixed header followed by
// a payload (compressed when Codec != codecRaw).
//
//	header: magic u32 | type u8 | codec u8 | flags u8 | reserved u8 |
//	        rows u32 | validCount u32 | decodedSize u32 | storedSize u32 |
//	        crc32 u32
//
// crc32 covers the stored payload bytes exactly as they appear on disk
// (compressed when Codec != codecRaw).
const chunkHeaderSize = 28

const (
	codecRaw   = 0
	codecFlate = 1

	chunkFlagHasValid = 1 << 0

	zoneNone   = 0
	zoneInt    = 1
	zoneFloat  = 2
	zoneString = 3
	zoneBool   = 4

	// maxZoneStringBytes caps the size of string zone bounds kept in the
	// footer.  Longer bounds are truncated.  A truncated lower bound is still
	// a hard lower bound (it is a prefix of the real minimum); a truncated
	// upper bound is not, so only conservative rules are used for it.
	maxZoneStringBytes = 256
)

var chunkMagic = [4]byte{'C', 'H', 'N', 'K'}

// zigzag maps a signed int64 onto uint64 so small magnitudes encode as short
// varints.
func zigzag(v int64) uint64 { return uint64(v<<1) ^ uint64(v>>63) }

func unzigzag(u uint64) int64 { return int64(u>>1) ^ -int64(u&1) }

func crcOf(b []byte) uint32 { return crc32.ChecksumIEEE(b) }

// zoneMap summarises one chunk for query skipping.  Bounds are hard bounds
// over non-null values only.  Kind is derived from the column type and its
// null count by the writer.
type zoneMap struct {
	Kind byte

	IntMin, IntMax     int64
	FloatMin, FloatMax float64
	StrMin, StrMax     string
	StrTruncated       bool
	BoolHasTrue        bool
	BoolHasFalse       bool
}

func truncateZoneString(s string) (string, bool) {
	if len(s) <= maxZoneStringBytes {
		return s, false
	}
	return s[:maxZoneStringBytes], true
}

func appendShortString(b []byte, s string) []byte {
	b = binary.AppendUvarint(b, uint64(len(s)))
	return append(b, s...)
}

// encodeZone serialises a zone map.  Kind must already be set.
func encodeZone(z zoneMap) []byte {
	b := []byte{z.Kind}
	switch z.Kind {
	case zoneInt:
		b = binary.AppendVarint(b, z.IntMin)
		b = binary.AppendVarint(b, z.IntMax)
	case zoneFloat:
		b = binary.AppendUvarint(b, math.Float64bits(z.FloatMin))
		b = binary.AppendUvarint(b, math.Float64bits(z.FloatMax))
	case zoneString:
		var fl byte
		if z.StrTruncated {
			fl = 1
		}
		b = append(b, fl)
		b = appendShortString(b, z.StrMin)
		b = appendShortString(b, z.StrMax)
	case zoneBool:
		var fl byte
		if z.BoolHasTrue {
			fl |= 1
		}
		if z.BoolHasFalse {
			fl |= 2
		}
		if fl == 0 {
			// A bool zone without any observed value is invalid; keep the
			// serialised form well-defined by downgrading it.
			return []byte{zoneNone}
		}
		b = append(b, fl)
	}
	return b
}

// decodeZone parses a zone map and validates it against the column type.
func decodeZone(b []byte, typ Type) (zoneMap, []byte, error) {
	var z zoneMap
	if len(b) == 0 {
		return z, nil, wrapf(ErrCorruptFooter, "missing zone map")
	}
	z.Kind = b[0]
	b = b[1:]
	switch z.Kind {
	case zoneNone:
		return z, b, nil
	case zoneInt:
		if typ != TypeInt64 {
			return z, nil, wrapf(ErrCorruptFooter, "int zone for %s column", typ)
		}
		lo, n, err := readVarint(b)
		if err != nil {
			return z, nil, err
		}
		b = b[n:]
		hi, n2, err := readVarint(b)
		if err != nil {
			return z, nil, err
		}
		b = b[n2:]
		if hi < lo {
			return z, nil, wrapf(ErrCorruptFooter, "int zone bounds inverted")
		}
		z.IntMin, z.IntMax = lo, hi
	case zoneFloat:
		if typ != TypeFloat64 {
			return z, nil, wrapf(ErrCorruptFooter, "float zone for %s column", typ)
		}
		lo, n, err := readUvarint(b)
		if err != nil {
			return z, nil, err
		}
		b = b[n:]
		hi, n2, err := readUvarint(b)
		if err != nil {
			return z, nil, err
		}
		b = b[n2:]
		z.FloatMin = math.Float64frombits(lo)
		z.FloatMax = math.Float64frombits(hi)
		if math.IsNaN(z.FloatMin) || math.IsNaN(z.FloatMax) || z.FloatMax < z.FloatMin {
			return z, nil, wrapf(ErrCorruptFooter, "invalid float zone bounds")
		}
	case zoneString:
		if typ != TypeString {
			return z, nil, wrapf(ErrCorruptFooter, "string zone for %s column", typ)
		}
		if len(b) < 1 {
			return z, nil, wrapf(ErrCorruptFooter, "string zone flags")
		}
		z.StrTruncated = b[0]&1 != 0
		b = b[1:]
		var err error
		z.StrMin, b, err = readZoneString(b)
		if err != nil {
			return z, nil, err
		}
		z.StrMax, b, err = readZoneString(b)
		if err != nil {
			return z, nil, err
		}
		if z.StrMax < z.StrMin {
			return z, nil, wrapf(ErrCorruptFooter, "string zone bounds inverted")
		}
	case zoneBool:
		if typ != TypeBool {
			return z, nil, wrapf(ErrCorruptFooter, "bool zone for %s column", typ)
		}
		if len(b) < 1 {
			return z, nil, wrapf(ErrCorruptFooter, "bool zone flags")
		}
		fl := b[0]
		if fl&^byte(3) != 0 || fl == 0 {
			return z, nil, wrapf(ErrCorruptFooter, "invalid bool zone flags %d", fl)
		}
		z.BoolHasTrue = fl&1 != 0
		z.BoolHasFalse = fl&2 != 0
		b = b[1:]
	default:
		return z, nil, wrapf(ErrCorruptFooter, "unknown zone kind %d", z.Kind)
	}
	return z, b, nil
}

func readVarint(b []byte) (int64, int, error) {
	v, n := binary.Varint(b)
	if n <= 0 {
		return 0, 0, wrapf(ErrCorruptFooter, "invalid varint")
	}
	return v, n, nil
}

func readUvarint(b []byte) (uint64, int, error) {
	v, n := binary.Uvarint(b)
	if n <= 0 {
		return 0, 0, wrapf(ErrCorruptFooter, "invalid uvarint")
	}
	return v, n, nil
}

func readZoneString(b []byte) (string, []byte, error) {
	n, m := binary.Uvarint(b)
	if m <= 0 {
		return "", nil, wrapf(ErrCorruptFooter, "zone string length")
	}
	b = b[m:]
	if n > uint64(maxZoneStringBytes) {
		return "", nil, wrapf(ErrCorruptFooter, "zone string length %d exceeds limit", n)
	}
	if uint64(len(b)) < n {
		return "", nil, wrapf(ErrCorruptFooter, "zone string past end of footer")
	}
	return string(b[:n]), b[n:], nil
}

// buildChunkPayload encodes one column's values into a raw payload and
// derives its zone map.  When at least one row is null the payload begins
// with a validity bitmap of ceil(rows/8) bytes.
func buildChunkPayload(col *Column, rows int) ([]byte, zoneMap, error) {
	var z zoneMap
	if rows < 0 || rows > MaxRowGroupRows {
		return nil, z, wrapf(ErrInvalidArgument, "row count %d outside [0,%d]", rows, MaxRowGroupRows)
	}
	if col.Len() != rows {
		return nil, z, wrapf(ErrInvalidArgument, "column has %d values, want rows %d", col.Len(), rows)
	}
	validCount := rows
	hasValid := false
	if col.Valid != nil {
		if col.Valid.Len() < rows {
			return nil, z, wrapf(ErrNullCountMismatch, "validity bitmap has %d bits, want %d", col.Valid.Len(), rows)
		}
		validCount = col.Valid.CountValid(rows)
		hasValid = validCount != rows
	}
	nullCount := rows - validCount

	var buf bytes.Buffer
	buf.Grow(estimateRawPayload(col.Type, rows))
	if hasValid {
		buf.Write(bitmapToBytes(col.Valid, rows))
	}

	switch col.Type {
	case TypeInt64:
		z.Kind = zoneNone
		prev := int64(0)
		for i := 0; i < rows; i++ {
			if hasValid && !col.Valid.Get(i) {
				// A zero delta leaves the delta chain untouched, so arbitrary
				// placeholder values never poison subsequent rows.
				buf.WriteByte(0)
				continue
			}
			v := col.Int64s[i]
			buf.Write(binary.AppendUvarint(nil, zigzag(v-prev)))
			prev = v
			if z.Kind == zoneNone {
				z.IntMin, z.IntMax, z.Kind = v, v, zoneInt
			} else {
				if v < z.IntMin {
					z.IntMin = v
				}
				if v > z.IntMax {
					z.IntMax = v
				}
			}
		}
	case TypeFloat64:
		z.Kind = zoneNone
		usable := true
		fixed := make([]byte, 8)
		for i := 0; i < rows; i++ {
			v := col.Float64s[i]
			if hasValid && !col.Valid.Get(i) {
				v = 0
			} else {
				if math.IsNaN(v) {
					usable = false
				} else if usable {
					if z.Kind == zoneNone {
						z.FloatMin, z.FloatMax, z.Kind = v, v, zoneFloat
					} else {
						if v < z.FloatMin {
							z.FloatMin = v
						}
						if v > z.FloatMax {
							z.FloatMax = v
						}
					}
				}
			}
			binary.LittleEndian.PutUint64(fixed, math.Float64bits(v))
			buf.Write(fixed)
		}
		if !usable {
			z = zoneMap{Kind: zoneNone}
		}
	case TypeString:
		z.Kind = zoneNone
		// Per-chunk dictionary: repeated strings are stored once and
		// referenced by a per-row index.  Audit logs tend to have very
		// repetitive string columns, so this is both compact and fast.
		dict := make(map[string]uint32)
		dictVals := make([]string, 0, 16)
		codes := make([]uint32, rows)
		for i := 0; i < rows; i++ {
			if hasValid && !col.Valid.Get(i) {
				continue
			}
			s := col.Strings[i]
			if len(s) > MaxValueBytes {
				return nil, z, wrapf(ErrTooLarge, "string value is %d bytes (limit %d)", len(s), MaxValueBytes)
			}
			idx, ok := dict[s]
			if !ok {
				if len(dictVals) >= MaxChunkBytes {
					return nil, z, wrapf(ErrTooLarge, "string dictionary too large")
				}
				dictVals = append(dictVals, s)
				idx = uint32(len(dictVals))
				dict[s] = idx
			}
			codes[i] = idx
			if z.Kind == zoneNone {
				z.StrMin, z.StrMax, z.Kind = s, s, zoneString
			} else {
				if s < z.StrMin {
					z.StrMin = s
				}
				if s > z.StrMax {
					z.StrMax = s
				}
			}
		}
		buf.Write(binary.AppendUvarint(nil, uint64(len(dictVals))))
		for _, s := range dictVals {
			buf.Write(binary.AppendUvarint(nil, uint64(len(s))))
			buf.WriteString(s)
		}
		for i := 0; i < rows; i++ {
			buf.Write(binary.AppendUvarint(nil, uint64(codes[i])))
		}
		var trunc bool
		z.StrMin, trunc = truncateZoneString(z.StrMin)
		z.StrTruncated = z.StrTruncated || trunc
		z.StrMax, trunc = truncateZoneString(z.StrMax)
		z.StrTruncated = z.StrTruncated || trunc
	case TypeBool:
		z.Kind = zoneNone
		packed := make([]byte, (rows+7)/8)
		for i := 0; i < rows; i++ {
			v := col.Bools[i]
			if hasValid && !col.Valid.Get(i) {
				v = false
			} else {
				if v {
					z.BoolHasTrue = true
				} else {
					z.BoolHasFalse = true
				}
				z.Kind = zoneBool
			}
			if v {
				packed[i/8] |= 1 << (uint(i) % 8)
			}
		}
		buf.Write(packed)
	default:
		return nil, z, wrapf(ErrInvalidData, "unknown type %d", uint8(col.Type))
	}

	if z.Kind == zoneNone && nullCount < rows && rows > 0 && col.Type != TypeFloat64 {
		// Float chunks legitimately have no bounds when they contain NaN.
		return nil, z, wrapf(ErrInvalidData, "zone bounds missing for non-null chunk")
	}
	return buf.Bytes(), z, nil
}

func estimateRawPayload(typ Type, rows int) int {
	switch typ {
	case TypeInt64, TypeFloat64:
		return rows*9 + (rows+7)/8
	case TypeBool:
		return (rows+7)/8*2 + 8
	default:
		return rows*2 + (rows+7)/8 + 8
	}
}

// chunkHeader is the parsed fixed header of a column chunk.
type chunkHeader struct {
	typ         Type
	codec       byte
	flags       byte
	rows        int
	validCount  int
	decodedSize int
	storedSize  int
	crc         uint32
}

func encodeChunkHeader(h chunkHeader) [chunkHeaderSize]byte {
	var b [chunkHeaderSize]byte
	binary.LittleEndian.PutUint32(b[0:4], binary.LittleEndian.Uint32(chunkMagic[:]))
	b[4] = byte(h.typ)
	b[5] = h.codec
	b[6] = h.flags
	b[7] = 0
	binary.LittleEndian.PutUint32(b[8:12], uint32(h.rows))
	binary.LittleEndian.PutUint32(b[12:16], uint32(h.validCount))
	binary.LittleEndian.PutUint32(b[16:20], uint32(h.decodedSize))
	binary.LittleEndian.PutUint32(b[20:24], uint32(h.storedSize))
	binary.LittleEndian.PutUint32(b[24:28], h.crc)
	return b
}

func parseChunkHeader(b []byte) (chunkHeader, error) {
	var h chunkHeader
	if len(b) < chunkHeaderSize {
		return h, wrapf(ErrTruncated, "chunk header is %d bytes", len(b))
	}
	if [4]byte(b[0:4]) != chunkMagic {
		return h, wrapf(ErrCorruptMagic, "bad column chunk magic")
	}
	h.typ = Type(b[4])
	if !h.typ.valid() {
		return h, wrapf(ErrInvalidData, "invalid chunk column type %d", b[4])
	}
	h.codec = b[5]
	if h.codec != codecRaw && h.codec != codecFlate {
		return h, wrapf(ErrInvalidData, "invalid chunk codec %d", h.codec)
	}
	h.flags = b[6]
	if h.flags&^byte(chunkFlagHasValid) != 0 || b[7] != 0 {
		return h, wrapf(ErrInvalidData, "invalid chunk flags")
	}
	h.rows = int(binary.LittleEndian.Uint32(b[8:12]))
	h.validCount = int(binary.LittleEndian.Uint32(b[12:16]))
	h.decodedSize = int(binary.LittleEndian.Uint32(b[16:20]))
	h.storedSize = int(binary.LittleEndian.Uint32(b[20:24]))
	h.crc = binary.LittleEndian.Uint32(b[24:28])
	return h, nil
}

// compressPayload returns the stored bytes and codec for a raw payload.
func compressPayload(raw []byte, compression Compression) ([]byte, byte, error) {
	codec, err := compression.codec()
	if err != nil {
		return nil, 0, err
	}
	if codec == codecRaw || len(raw) == 0 {
		return raw, codecRaw, nil
	}
	var buf bytes.Buffer
	buf.Grow(len(raw) / 2)
	w, err := flate.NewWriter(&buf, flate.BestSpeed)
	if err != nil {
		return nil, 0, err
	}
	if _, err := w.Write(raw); err != nil {
		return nil, 0, err
	}
	if err := w.Close(); err != nil {
		return nil, 0, err
	}
	if buf.Len() >= len(raw) {
		// Compression did not help; storing raw is smaller and avoids
		// decompression cost on read.
		return raw, codecRaw, nil
	}
	return buf.Bytes(), codecFlate, nil
}

// maxDecodedChunkBytes returns the largest decoded payload that a chunk of
// the given type and row count can legitimately produce.  For strings the
// payload is a dictionary plus per-row codes, so the bound instead comes from
// the compressibility ratio applied to the stored size (see
// validateChunkSizes).
func maxDecodedChunkBytes(typ Type, rows int) int64 {
	switch typ {
	case TypeInt64:
		// A zigzag varint delta needs at most 10 bytes; plus validity bitmap.
		return int64(rows)*10 + int64((rows+7)/8)
	case TypeFloat64:
		return int64(rows)*8 + int64((rows+7)/8)
	case TypeBool:
		return int64((rows+7)/8) * 2
	default:
		return -1 // unknown/string: ratio-based bound
	}
}

// validateChunkSizes rejects decoded sizes a real chunk of this type can
// never produce.  It is called both when parsing the footer (fail fast at
// Open) and when reading a chunk header.
func validateChunkSizes(typ Type, rows, storedSize, decodedSize int) error {
	if decodedSize < 0 || decodedSize > MaxChunkBytes {
		return wrapf(ErrTooLarge, "decoded chunk size %d exceeds limit %d", decodedSize, MaxChunkBytes)
	}
	if storedSize < 0 || storedSize > MaxChunkBytes {
		return wrapf(ErrTooLarge, "stored chunk size %d exceeds limit %d", storedSize, MaxChunkBytes)
	}
	if decodedSize == 0 {
		if rows > 0 {
			return wrapf(ErrInvalidData, "chunk declares %d rows but an empty decoded payload", rows)
		}
		return nil
	}
	max := maxDecodedChunkBytes(typ, rows)
	if max >= 0 {
		if int64(decodedSize) > max {
			return wrapf(ErrTooLarge, "chunk declares %d decoded bytes, max possible is %d", decodedSize, max)
		}
		return nil
	}
	// String chunks: DEFLATE cannot expand beyond its documented maximum
	// ratio, so a larger claim can only be forged.  This bounds allocation
	// from small files.
	if int64(decodedSize) > int64(storedSize)*maxStringDecodeRatio+decodeSlack {
		return wrapf(ErrTooLarge, "string chunk declares %d decoded bytes from %d stored bytes", decodedSize, storedSize)
	}
	return nil
}

// decompressPayload expands a stored payload.  The caller must have checked
// decodedSize with validateChunkSizes first; this function additionally caps
// the output at decodedSize so a lying header cannot overrun it.
func decompressPayload(stored []byte, codec byte, decodedSize int) ([]byte, error) {
	if decodedSize < 0 || decodedSize > MaxChunkBytes {
		return nil, wrapf(ErrTooLarge, "decoded chunk size %d exceeds limit %d", decodedSize, MaxChunkBytes)
	}
	if codec == codecRaw {
		if len(stored) != decodedSize {
			return nil, wrapf(ErrInvalidData, "raw chunk has %d bytes, header says %d", len(stored), decodedSize)
		}
		return stored, nil
	}
	if codec != codecFlate {
		return nil, wrapf(ErrInvalidData, "invalid chunk codec %d", codec)
	}
	if decodedSize == 0 {
		return nil, nil
	}
	initial := decodedSize
	if initial > 1<<16 {
		initial = 1 << 16
	}
	out := make([]byte, 0, initial)
	r := flate.NewReader(bytes.NewReader(stored))
	defer r.Close()
	buf := make([]byte, 4096)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			if len(out)+n > decodedSize {
				return nil, wrapf(ErrInvalidData, "chunk expands past declared decoded size %d", decodedSize)
			}
			out = append(out, buf[:n]...)
		}
		if err != nil {
			if len(out) != decodedSize {
				return nil, wrapf(ErrInvalidData, "chunk decoded to %d bytes, header says %d", len(out), decodedSize)
			}
			break
		}
	}
	return out, nil
}
