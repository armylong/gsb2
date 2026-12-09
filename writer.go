package auditlog

import (
	"encoding/binary"
	"hash/crc32"
	"io"
	"os"
)

const (
	// footerTrailerSize is u32 footerLen, u32 footerCRC, 8-byte magic.
	footerTrailerSize = 16
	// headerChecksumOffset is where the header CRC lives.
	headerChecksumOffset = 20
)

// Writer writes a table into a seekable file (or any io.Writer via WriteTo).
//
// Rows from consecutive WriteBatch calls are buffered and packed into full
// row groups, so small batches do not each become a row group.  A Writer is
// not safe for concurrent use; distinct Writers on distinct files are.
type Writer struct {
	f      io.Writer
	closer io.Closer
	cfg    Config
	schema Schema

	groups []rowGroupMeta
	total  int64

	curStart int64 // file offset of the current group's first chunk
	curEnd   int64

	// maxRows caps the table so the emitted footer stays within the reader's
	// metadata limits.
	maxRows int64

	// Pending rows not yet written as a row group.
	pend      []Column
	pendRows  int
	pendBytes int

	closed bool
}

// CreateWriter creates or truncates path and prepares it for writing.  The
// Writer must be closed to produce a valid file; on a write error, call
// Abort so no partial footer is emitted.
func CreateWriter(path string, schema Schema, cfg Config) (*Writer, error) {
	if err := schema.Validate(); err != nil {
		return nil, err
	}
	cfg, err := cfg.validate()
	if err != nil {
		return nil, err
	}
	f, err := os.Create(path)
	if err != nil {
		return nil, err
	}
	w, err := newWriter(f, schema, cfg)
	if err != nil {
		f.Close()
		os.Remove(path)
		return nil, err
	}
	w.closer = f
	return w, nil
}

// WriteTo writes a table to an arbitrary io.Writer.  Close emits the footer
// but does not close out, which is the caller's responsibility.
func WriteTo(out io.Writer, schema Schema, cfg Config) (*Writer, error) {
	if err := schema.Validate(); err != nil {
		return nil, err
	}
	cfg, err := cfg.validate()
	if err != nil {
		return nil, err
	}
	return newWriter(out, schema, cfg)
}

func newWriter(f io.Writer, schema Schema, cfg Config) (*Writer, error) {
	w := &Writer{f: f, cfg: cfg, schema: schema}
	w.curStart = headerSize
	w.curEnd = headerSize
	w.maxRows = int64(MaxChunkMetas/len(schema.Fields)) * int64(cfg.RowGroupRows)
	if w.maxRows > MaxRowsLimit {
		w.maxRows = MaxRowsLimit
	}
	w.pend = make([]Column, len(schema.Fields))
	for i, fl := range schema.Fields {
		w.pend[i].Type = fl.Type
	}
	if err := w.writeHeader(); err != nil {
		return nil, err
	}
	return w, nil
}

func (w *Writer) writeHeader() error {
	var h [headerSize]byte
	copy(h[0:8], fileMagic[:])
	binary.LittleEndian.PutUint32(h[8:12], formatVersion)
	binary.LittleEndian.PutUint32(h[12:16], uint32(w.cfg.RowGroupRows))
	binary.LittleEndian.PutUint32(h[16:20], uint32(w.cfg.RowGroupBytes))
	binary.LittleEndian.PutUint32(h[headerChecksumOffset:headerChecksumOffset+4], crc32.ChecksumIEEE(h[0:headerChecksumOffset]))
	_, err := w.f.Write(h[:])
	return err
}

// WriteBatch appends rows.  Columns must be in schema order and each must
// hold exactly NumRows values.  A non-zero ErrClosed is returned after Close
// or Abort.
func (w *Writer) WriteBatch(b Batch) error {
	if w.closed {
		return ErrClosed
	}
	if b.NumRows < 0 {
		return wrapf(ErrInvalidArgument, "negative row count")
	}
	if w.total+int64(w.pendRows)+int64(b.NumRows) > w.maxRows {
		return wrapf(ErrTooLarge, "table would exceed %d rows for this row group size and schema", w.maxRows)
	}
	if len(b.Columns) != len(w.schema.Fields) {
		return wrapf(ErrInvalidArgument, "batch has %d columns, schema has %d", len(b.Columns), len(w.schema.Fields))
	}
	for i := range b.Columns {
		if b.Columns[i].Type != w.schema.Fields[i].Type {
			return wrapf(ErrInvalidArgument, "column %q type %s, schema says %s", w.schema.Fields[i].Name, b.Columns[i].Type, w.schema.Fields[i].Type)
		}
		if got := b.Columns[i].Len(); got != b.NumRows {
			return wrapf(ErrInvalidArgument, "column %q has %d values, batch declares %d rows", w.schema.Fields[i].Name, got, b.NumRows)
		}
	}
	for start := 0; start < b.NumRows; {
		room := w.cfg.RowGroupRows - w.pendRows
		if room <= 0 {
			if err := w.flushGroup(); err != nil {
				return err
			}
			continue
		}
		n := b.NumRows - start
		if n > room {
			n = room
		}
		if err := w.appendRows(&b, start, n); err != nil {
			return err
		}
		start += n
		if w.pendRows >= w.cfg.RowGroupRows || w.pendBytes >= w.cfg.RowGroupBytes {
			if err := w.flushGroup(); err != nil {
				return err
			}
		}
	}
	return nil
}

// appendRows copies rows [start,start+n) of b into the pending buffers.
func (w *Writer) appendRows(b *Batch, start, n int) error {
	for ci := range b.Columns {
		src := &b.Columns[ci]
		dst := &w.pend[ci]
		switch dst.Type {
		case TypeInt64:
			dst.Int64s = append(dst.Int64s, src.Int64s[start:start+n]...)
		case TypeFloat64:
			dst.Float64s = append(dst.Float64s, src.Float64s[start:start+n]...)
		case TypeString:
			dst.Strings = append(dst.Strings, src.Strings[start:start+n]...)
		case TypeBool:
			dst.Bools = append(dst.Bools, src.Bools[start:start+n]...)
		}
		w.appendValid(dst, src, start, n, w.pendRows)
	}
	w.pendRows += n
	w.pendBytes += estimatePendingBytes(b.Columns, start, n)
	return nil
}

// appendValid merges the source validity bitmap into the pending column.
// A nil pending bitmap means "all rows so far are valid"; the first null
// materialises the bitmap.
func (w *Writer) appendValid(dst, src *Column, start, n int, base int) {
	if src.Valid == nil {
		if dst.Valid != nil {
			// Columns previously marked null somewhere need explicit bits
			// for these fresh valid rows.
			for i := 0; i < n; i++ {
				dst.Valid.Set(base + i)
			}
		}
		return
	}
	if dst.Valid == nil {
		dst.Valid = NewBitmap(base + n)
		dst.Valid.SetAll(base)
	}
	for i := 0; i < n; i++ {
		if src.Valid.Get(start + i) {
			dst.Valid.Set(base + i)
		} else {
			dst.Valid.Clear(base + i)
		}
	}
}

func estimatePendingBytes(cols []Column, start, n int) int {
	b := n * 2
	for i := range cols {
		c := &cols[i]
		switch c.Type {
		case TypeInt64:
			b += n * 10
		case TypeFloat64:
			b += n * 8
		case TypeBool:
			b += n / 8
		case TypeString:
			for _, s := range c.Strings[start : start+n] {
				b += len(s) + 1
			}
		}
	}
	return b
}

// flushGroup encodes the pending rows as one row group (one chunk per column).
func (w *Writer) flushGroup() error {
	if w.pendRows == 0 {
		return nil
	}
	rows := w.pendRows
	chunks := make([]chunkMeta, len(w.pend))
	for ci := range w.pend {
		col := &w.pend[ci]
		raw, zone, err := buildChunkPayload(col, rows)
		if err != nil {
			return err
		}
		stored, codec, err := compressPayload(raw, w.cfg.Compression)
		if err != nil {
			return err
		}
		if len(stored) > MaxChunkBytes {
			return wrapf(ErrTooLarge, "chunk stored size %d exceeds limit", len(stored))
		}
		validCount := rows
		flags := byte(0)
		if col.Valid != nil {
			validCount = col.Valid.CountValid(rows)
			if validCount != rows {
				flags |= chunkFlagHasValid
			}
		}
		hdr := encodeChunkHeader(chunkHeader{
			typ:         col.Type,
			codec:       codec,
			flags:       flags,
			rows:        rows,
			validCount:  validCount,
			decodedSize: len(raw),
			storedSize:  len(stored),
			crc:         crcOf(stored),
		})
		if _, err := w.f.Write(hdr[:]); err != nil {
			return err
		}
		if _, err := w.f.Write(stored); err != nil {
			return err
		}
		chunks[ci] = chunkMeta{
			offset:      w.curEnd,
			rows:        rows,
			validCount:  validCount,
			storedSize:  len(stored),
			decodedSize: len(raw),
			zone:        zone,
			typ:         col.Type,
		}
		w.curEnd += int64(chunkHeaderSize + len(stored))
	}
	w.groups = append(w.groups, rowGroupMeta{rows: rows, offset: w.curStart, chunks: chunks})
	w.total += int64(rows)
	w.curStart = w.curEnd
	w.resetPending()
	return nil
}

func (w *Writer) resetPending() {
	for i := range w.pend {
		c := &w.pend[i]
		switch c.Type {
		case TypeInt64:
			c.Int64s = c.Int64s[:0]
		case TypeFloat64:
			c.Float64s = c.Float64s[:0]
		case TypeString:
			c.Strings = c.Strings[:0]
		case TypeBool:
			c.Bools = c.Bools[:0]
		}
		c.Valid = nil
	}
	w.pendRows = 0
	w.pendBytes = 0
}

// Close flushes pending rows and writes the footer.  It is idempotent.
func (w *Writer) Close() error {
	if w.closed {
		return nil
	}
	w.closed = true
	if err := w.flushGroup(); err != nil {
		return err
	}
	body, err := encodeFooter(footerMeta{schema: w.schema, totalRows: w.total, groups: w.groups})
	if err != nil {
		return err
	}
	if len(body) > MaxFooterBytes {
		return wrapf(ErrTooLarge, "footer body %d bytes exceeds limit %d", len(body), MaxFooterBytes)
	}
	var trailer [footerTrailerSize]byte
	binary.LittleEndian.PutUint32(trailer[0:4], uint32(len(body)))
	binary.LittleEndian.PutUint32(trailer[4:8], footerChecksum(body))
	copy(trailer[8:16], trailerMagic[:])
	if _, err := w.f.Write(body); err != nil {
		return err
	}
	if _, err := w.f.Write(trailer[:]); err != nil {
		return err
	}
	if w.closer != nil {
		return w.closer.Close()
	}
	return nil
}

// Abort closes the underlying file (if any) without writing a footer.  The
// resulting file is invalid and readers reject it.
func (w *Writer) Abort() error {
	if w.closed {
		return nil
	}
	w.closed = true
	if w.closer != nil {
		return w.closer.Close()
	}
	return nil
}
