package auditlog

import (
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
	"os"
	"sync"
	"sync/atomic"
)

// Reader reads a table file.  A Reader is safe for concurrent use: any number
// of goroutines may call Query / ReadAll simultaneously.  Close must not race
// with in-flight reads; closing while other goroutines are reading is a
// programming error, though Close itself will not cause a data race.
type Reader struct {
	f    *os.File
	meta footerMeta

	mu     sync.RWMutex
	closed bool

	// bytesRead counts bytes fetched through the reader, including header,
	// footer and chunk payloads, but excluding the fixed trailer.
	bytesRead atomic.Int64
}

// Open opens path for reads.  The header, trailer and footer are validated
// immediately; a malformed file is rejected here with a descriptive error.
// The caller owns the returned Reader and must Close it.
func Open(path string) (*Reader, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	r, err := openFile(f, path)
	if err != nil {
		f.Close()
		return nil, err
	}
	return r, nil
}

func openFile(f *os.File, path string) (*Reader, error) {
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	size := info.Size()
	if size < int64(headerSize+footerTrailerSize) {
		return nil, wrapf(ErrTruncated, "%q is %d bytes, smaller than the minimum file size", path, size)
	}

	hdr := make([]byte, headerSize)
	if _, err := f.ReadAt(hdr, 0); err != nil {
		return nil, wrapf(ErrTruncated, "reading file header: %v", err)
	}
	if [8]byte(hdr[0:8]) != fileMagic {
		return nil, wrapf(ErrCorruptMagic, "%q does not start with the auditlog magic", path)
	}
	if v := binary.LittleEndian.Uint32(hdr[8:12]); v != formatVersion {
		return nil, wrapf(ErrUnsupported, "file version %d, supported %d", v, formatVersion)
	}
	if crc32.ChecksumIEEE(hdr[0:headerChecksumOffset]) != binary.LittleEndian.Uint32(hdr[headerChecksumOffset:headerChecksumOffset+4]) {
		return nil, wrapf(ErrCorruptChecksum, "file header checksum mismatch")
	}

	trailer := make([]byte, footerTrailerSize)
	if _, err := f.ReadAt(trailer, size-footerTrailerSize); err != nil {
		return nil, wrapf(ErrTruncated, "reading file trailer: %v", err)
	}
	if [8]byte(trailer[8:16]) != trailerMagic {
		return nil, wrapf(ErrCorruptMagic, "%q does not end with the auditlog trailer magic", path)
	}
	footerLen := int64(binary.LittleEndian.Uint32(trailer[0:4]))
	if footerLen <= 0 || footerLen > MaxFooterBytes {
		return nil, wrapf(ErrTooLarge, "footer declares %d bytes (limit %d)", footerLen, MaxFooterBytes)
	}
	footerStart := size - footerTrailerSize - footerLen
	if footerStart < headerSize {
		return nil, wrapf(ErrOffsetOutOfRange, "footer offset %d is before the first data page", footerStart)
	}
	body := make([]byte, footerLen)
	if _, err := f.ReadAt(body, footerStart); err != nil {
		return nil, wrapf(ErrTruncated, "reading footer: %v", err)
	}
	if crc32.ChecksumIEEE(body) != binary.LittleEndian.Uint32(trailer[4:8]) {
		return nil, wrapf(ErrCorruptChecksum, "footer checksum mismatch")
	}
	meta, err := decodeFooter(body, size, footerStart)
	if err != nil {
		return nil, err
	}
	r := &Reader{f: f, meta: meta}
	r.bytesRead.Store(int64(headerSize + footerTrailerSize + len(body)))
	return r, nil
}

// Schema returns the file's schema.
func (r *Reader) Schema() Schema { return r.meta.schema }

// NumRows returns the total number of rows in the file.
func (r *Reader) NumRows() int64 { return r.meta.totalRows }

// NumRowGroups returns the number of row groups.
func (r *Reader) NumRowGroups() int { return len(r.meta.groups) }

// BytesRead returns the cumulative number of payload bytes read so far,
// including the header and footer.
func (r *Reader) BytesRead() int64 {
	return r.bytesRead.Load()
}

// Close releases the underlying file handle.  It is idempotent.  Close
// blocks until in-flight queries finish and prevents new ones from starting.
func (r *Reader) Close() error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.closed {
		return nil
	}
	r.closed = true
	return r.f.Close()
}

// readAt reads exactly len(dst) bytes, counts them and maps short reads to
// ErrTruncated.
func (r *Reader) readAt(dst []byte, off int64) error {
	n, err := r.f.ReadAt(dst, off)
	r.bytesRead.Add(int64(n))
	if err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return wrapf(ErrTruncated, "read %d of %d bytes at offset %d", n, len(dst), off)
		}
		return err
	}
	if n != len(dst) {
		return wrapf(ErrTruncated, "read %d of %d bytes at offset %d", n, len(dst), off)
	}
	return nil
}

// ReadAll reads the whole table.
func (r *Reader) ReadAll() (*Table, QueryStats, error) {
	return r.Query(Query{})
}

// readChunk decodes one column chunk.  The chunk header is re-checked against
// the footer metadata so a modified chunk cannot disagree with what the
// footer promised.  The chunk header is 28 bytes and the footer already
// validated that the header fits before the footer start, so the read here
// can never address outside the data region.
// readChunk is called with r.mu held for reading.
func (r *Reader) readChunk(g *rowGroupMeta, ci int) (Column, error) {
	c := &g.chunks[ci]
	var out Column
	hdrBytes := make([]byte, chunkHeaderSize)
	if err := r.readAt(hdrBytes, c.offset); err != nil {
		return out, err
	}
	h, err := parseChunkHeader(hdrBytes)
	if err != nil {
		return out, wrapf(errClass(err), "row group column %d chunk header: %v", ci, err)
	}
	if h.typ != c.typ {
		return out, wrapf(ErrInvalidData, "chunk type %s disagrees with footer %s", h.typ, c.typ)
	}
	if h.rows != c.rows || h.validCount != c.validCount || h.storedSize != c.storedSize || h.decodedSize != c.decodedSize {
		return out, wrapf(ErrInvalidIndex, "chunk metadata disagrees with footer")
	}

	// decodedSize was checked against MaxChunkBytes by the footer decoder.
	// The raw payload itself is bounded by the file geometry, so reading it
	// cannot allocate beyond what the file can possibly contain.
	if c.storedSize > 0 {
		payload := make([]byte, c.storedSize)
		if err := r.readAt(payload, c.offset+chunkHeaderSize); err != nil {
			return out, err
		}
		if crcOf(payload) != h.crc {
			return out, wrapf(ErrCorruptChecksum, "column chunk checksum mismatch")
		}
		raw, err := decompressPayload(payload, h.codec, h.decodedSize)
		if err != nil {
			return out, err
		}
		col, err := decodeChunkPayload(raw, h.typ, h.rows, h.flags, h.validCount)
		if err != nil {
			return out, wrapf(errClass(err), "row group column %d: %v", ci, err)
		}
		if col.Len() != h.rows {
			return out, wrapf(ErrInvalidData, "decoded %d values, chunk declares %d", col.Len(), h.rows)
		}
		return col, nil
	}
	if h.decodedSize != 0 {
		return out, wrapf(ErrInvalidData, "empty chunk declares %d decoded bytes", h.decodedSize)
	}
	col, err := decodeChunkPayload(nil, h.typ, h.rows, h.flags, h.validCount)
	if err != nil {
		return out, wrapf(errClass(err), "row group column %d: %v", ci, err)
	}
	return col, nil
}

// errClass returns the sentinel error embedded in err if there is one, or
// ErrInvalidData otherwise.  It is used to re-wrap context without losing the
// original error class.
func errClass(err error) error {
	for _, class := range errClasses() {
		if errors.Is(err, class) {
			return class
		}
	}
	return ErrInvalidData
}

func errClasses() []error {
	return []error{
		ErrCorruptMagic, ErrUnsupported, ErrCorruptChecksum, ErrCorruptFooter,
		ErrOffsetOutOfRange, ErrInvalidIndex, ErrNullCountMismatch, ErrOverlapping,
		ErrTooLarge, ErrTruncated, ErrInvalidSchema, ErrInvalidArgument,
		ErrInvalidData, ErrQuery, ErrClosed,
	}
}
