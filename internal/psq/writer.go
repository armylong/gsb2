package psq

import (
	"crypto/sha256"
	"fmt"
	"io"
)

// RecordSpec describes a photo record before its payload is streamed.
type RecordSpec struct {
	Seq         uint64
	PhotoID     string
	ContentType string
	Annotations []KV
}

// Writer appends PSQ blocks to an underlying writer.  A Writer is not safe
// for concurrent use; the Store serialises access to one archive.
type Writer struct {
	w    io.Writer
	enc  *blockEncoder
	pos  int64 // absolute offset of the next byte (base + bytes written)
	base int64
}

// NewWriter wraps w with position tracking starting at zero.
func NewWriter(w io.Writer) *Writer {
	return &Writer{w: w, enc: newBlockEncoder(w)}
}

// NewWriterAt wraps w and assumes the first byte written lands at base (for
// appending to an existing file whose current end is base).
func NewWriterAt(w io.Writer, base int64) *Writer {
	return &Writer{w: w, enc: newBlockEncoder(w), pos: base, base: base}
}

// Position returns the absolute offset of the next byte to be written.
func (w *Writer) Position() int64 { return w.pos }

func (w *Writer) write(p []byte) error {
	n, err := w.w.Write(p)
	w.pos += int64(n)
	return err
}

// WritePreamble writes the fixed 12-byte file preamble.
func (w *Writer) WritePreamble() error {
	pre := make([]byte, PreambleSize)
	copy(pre[0:8], Magic)
	putUint16(pre[8:10], FormatVersion)
	putUint16(pre[10:12], 0)
	return w.write(pre)
}

// WriteShootHeader writes the shoot header block.  CreatedAt is encoded as
// UTC Unix nanoseconds so identical inputs produce identical bytes.
func (w *Writer) WriteShootHeader(h Header) error {
	if h.ShootID == "" {
		return fmt.Errorf("psq: shoot id is required")
	}
	var p []byte
	p = encodeTLVString(p, TagShootID, h.ShootID)
	if !h.CreatedAt.IsZero() {
		p = encodeTLVUint64(p, TagCreatedAtNano, uint64(h.CreatedAt.UTC().UnixNano()))
	}
	if h.Note != "" {
		p = encodeTLVString(p, TagShootNote, h.Note)
	}
	if h.Options != 0 {
		p = encodeTLVUint32(p, TagFormatOptions, h.Options)
	}
	if err := writeBlock(w.w, BlockShootHeader, 0, p); err != nil {
		return err
	}
	// writeBlock writes straight to the underlying writer; advance the
	// tracked absolute position by the exact framed size.
	w.pos += int64(BlockHeaderSize + len(p) + CRCTrailerSize)
	return nil
}

// WriteRecord streams payload as bounded Data blocks and commits the record
// with a RecordEnd marker.  The returned Record carries absolute offsets and
// the computed SHA-256 of the payload.  Because RecordEnd is the commit
// marker, a crash or truncation before this call completes leaves a record
// that readers treat as a half photo.
func (w *Writer) WriteRecord(spec RecordSpec, payload io.Reader) (*Record, error) {
	if spec.Seq == 0 {
		return nil, fmt.Errorf("psq: sequence number must be >= 1")
	}
	pid := spec.PhotoID
	if pid == "" {
		pid = fmt.Sprintf("seq-%06d", spec.Seq)
	}

	beginStart := w.pos
	var begin []byte
	begin = encodeTLVUint64(begin, TagSeq, spec.Seq)
	begin = encodeTLVString(begin, TagPhotoID, pid)
	if spec.ContentType != "" {
		begin = encodeTLVString(begin, TagContentType, spec.ContentType)
	}
	if err := writeBlock(w.w, BlockRecordBegin, 0, begin); err != nil {
		return nil, err
	}
	w.pos += int64(BlockHeaderSize + len(begin) + CRCTrailerSize)

	if len(spec.Annotations) > 0 {
		ap, err := encodeKVs(spec.Annotations)
		if err != nil {
			return nil, err
		}
		if err := writeBlock(w.w, BlockAnnotations, 0, ap); err != nil {
			return nil, err
		}
		w.pos += int64(BlockHeaderSize + len(ap) + CRCTrailerSize)
	}

	h := sha256.New()
	var size int64
	var chunks uint32
	buf := make([]byte, MaxDataChunk)
	for {
		n, rerr := payload.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			if err := w.enc.begin(BlockData, 0, uint32(n)); err != nil {
				return nil, err
			}
			if err := w.enc.payload(chunk); err != nil {
				return nil, err
			}
			if err := w.enc.end(); err != nil {
				return nil, err
			}
			// The encoder wrote header+payload+crc through w.w; account for
			// the exact bytes.
			w.pos += int64(BlockHeaderSize + n + CRCTrailerSize)
			h.Write(chunk)
			size += int64(n)
			chunks++
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return nil, rerr
		}
	}

	var end []byte
	end = encodeTLVUint64(end, TagPayloadSize, uint64(size))
	end = encodeTLV(encodeTLV(end, TagPayloadSHA256, h.Sum(nil)), TagChunkCount, uint32ToBytes(chunks))
	if err := writeBlock(w.w, BlockRecordEnd, 0, end); err != nil {
		return nil, err
	}
	w.pos += int64(BlockHeaderSize + len(end) + CRCTrailerSize)

	return &Record{
		Seq:         spec.Seq,
		PhotoID:     pid,
		ContentType: spec.ContentType,
		Annotations: append([]KV(nil), spec.Annotations...),
		Size:        size,
		SHA256:      fmt.Sprintf("%x", h.Sum(nil)),
		ChunkCount:  chunks,
		StartOffset: beginStart,
		EndOffset:   w.pos,
	}, nil
}

func putUint16(b []byte, v uint16) {
	b[0] = byte(v)
	b[1] = byte(v >> 8)
}

func uint32ToBytes(v uint32) []byte {
	return []byte{byte(v), byte(v >> 8), byte(v >> 16), byte(v >> 24)}
}
