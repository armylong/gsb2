// Package frame implements the length-prefixed, CRC-protected frame format
// used by the registry write-ahead log.
//
// Every frame is self delimiting: a fixed header carries a magic number, a
// monotonic transaction sequence, a transaction id and an in-transaction
// operation index, followed by the payload and a CRC32 checksum covering the
// whole frame up to the checksum. A reader can therefore recover valid frames
// even when the physical file has been truncated at the tail or when frames
// have landed in a different physical order than their logical sequence.
package frame

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
)

const (
	// Magic is the four byte prefix of every frame.
	Magic = "FRLG"
	// Version is the only supported frame format version.
	Version byte = 1

	// TypeOp carries one key/value operation of a transaction.
	TypeOp byte = 1
	// TypeCommit marks the end of a transaction and carries its digest.
	TypeCommit byte = 2

	headerFixedLen = 20 // magic(4) ver(1) type(1) flags(2) seq(8) opIndex(4)
	crcLen         = 4
)

var (
	// ErrBadMagic means a frame started with an unexpected magic prefix.
	ErrBadMagic = errors.New("frame: bad magic")
	// ErrCorrupt means a fully read frame failed its checksum or is malformed.
	ErrCorrupt = errors.New("frame: corrupt frame")
	// ErrTruncated means the log ends in the middle of a frame.
	ErrTruncated = errors.New("frame: truncated frame tail")
)

// Frame is one decoded log frame.
type Frame struct {
	Type    byte
	Flags   uint16
	Seq     uint64
	TxID    string
	OpIndex uint32
	Payload []byte
}

// RawFrame is a decoded frame together with its exact on-disk bytes and offset.
type RawFrame struct {
	Frame
	Offset int64
	// Raw is the complete frame bytes including header and CRC.
	Raw []byte
}

// commitPayload is the payload of a TypeCommit frame.
type commitPayload struct {
	OpCount uint32
	Digest  [32]byte
}

// EncodeCommit builds the payload of a commit frame.
func EncodeCommit(opCount uint32, digest []byte) ([]byte, error) {
	if len(digest) != 32 {
		return nil, fmt.Errorf("frame: commit digest must be 32 bytes, got %d", len(digest))
	}
	buf := make([]byte, 4+32)
	binary.BigEndian.PutUint32(buf[0:4], opCount)
	copy(buf[4:36], digest)
	return buf, nil
}

// DecodeCommit parses a commit frame payload.
func DecodeCommit(p []byte) (opCount uint32, digest [32]byte, err error) {
	if len(p) != 36 {
		return 0, [32]byte{}, fmt.Errorf("frame: bad commit payload length %d", len(p))
	}
	opCount = binary.BigEndian.Uint32(p[0:4])
	copy(digest[:], p[4:36])
	return opCount, digest, nil
}

// EncodeOpPayload encodes a single key/value operation as a frame payload:
// keyLen(u32) key valLen(u32) value.
func EncodeOpPayload(key, value []byte) []byte {
	buf := make([]byte, 8+len(key)+len(value))
	binary.BigEndian.PutUint32(buf[0:4], uint32(len(key)))
	copy(buf[4:4+len(key)], key)
	off := 4 + len(key)
	binary.BigEndian.PutUint32(buf[off:off+4], uint32(len(value)))
	copy(buf[off+4:], value)
	return buf
}

// DecodeOpPayload decodes an operation frame payload. The returned slices
// alias p.
func DecodeOpPayload(p []byte) (key, value []byte, err error) {
	if len(p) < 8 {
		return nil, nil, ErrCorrupt
	}
	kl := int(binary.BigEndian.Uint32(p[0:4]))
	if kl < 0 || 4+kl+4 > len(p) {
		return nil, nil, ErrCorrupt
	}
	key = p[4 : 4+kl]
	off := 4 + kl
	vl := int(binary.BigEndian.Uint32(p[off : off+4]))
	if off+4+vl != len(p) {
		return nil, nil, ErrCorrupt
	}
	value = p[off+4:]
	return key, value, nil
}

// Encode serializes f into its exact wire representation.
func Encode(f Frame) ([]byte, error) {
	if len(f.TxID) > 65535 {
		return nil, errors.New("frame: txid too long")
	}
	if len(f.Payload) > 1<<31 {
		return nil, errors.New("frame: payload too large")
	}
	txLen := len(f.TxID)
	total := headerFixedLen + 2 + txLen + 4 + len(f.Payload) + crcLen
	buf := make([]byte, total)
	copy(buf[0:4], Magic)
	buf[4] = Version
	buf[5] = f.Type
	binary.BigEndian.PutUint16(buf[6:8], f.Flags)
	binary.BigEndian.PutUint64(buf[8:16], f.Seq)
	binary.BigEndian.PutUint32(buf[16:20], f.OpIndex)
	binary.BigEndian.PutUint16(buf[20:22], uint16(txLen))
	copy(buf[22:22+txLen], f.TxID)
	off := 22 + txLen
	binary.BigEndian.PutUint32(buf[off:off+4], uint32(len(f.Payload)))
	off += 4
	copy(buf[off:off+len(f.Payload)], f.Payload)
	off += len(f.Payload)
	crc := crc32.ChecksumIEEE(buf[:off])
	binary.BigEndian.PutUint32(buf[off:off+4], crc)
	return buf, nil
}

// Write encodes f and writes it to w in a single Write call.
func Write(w io.Writer, f Frame) error {
	buf, err := Encode(f)
	if err != nil {
		return err
	}
	n, err := w.Write(buf)
	if err != nil {
		return err
	}
	if n != len(buf) {
		return io.ErrShortWrite
	}
	return nil
}

// Reader reads a stream of frames. A Reader is not safe for concurrent use.
type Reader struct {
	r   io.Reader
	buf []byte
}

// NewReader wraps r.
func NewReader(r io.Reader) *Reader {
	return &Reader{r: r, buf: make([]byte, 0, 64*1024)}
}

// ReadFrame reads the next frame. On a clean end of stream it returns
// io.EOF. A torn tail returns ErrTruncated (possibly wrapped) with the frames
// already delivered. A checksum failure returns ErrCorrupt.
func (rd *Reader) ReadFrame() (Frame, error) {
	var head [20]byte
	if _, err := io.ReadFull(rd.r, head[:]); err != nil {
		if errors.Is(err, io.EOF) {
			return Frame{}, io.EOF
		}
		if errors.Is(err, io.ErrUnexpectedEOF) {
			return Frame{}, fmt.Errorf("%w: short fixed header", ErrTruncated)
		}
		return Frame{}, err
	}
	if string(head[0:4]) != Magic {
		return Frame{}, fmt.Errorf("%w: %q", ErrBadMagic, head[0:4])
	}
	if head[4] != Version {
		return Frame{}, fmt.Errorf("frame: unsupported version %d", head[4])
	}
	f := Frame{
		Type:    head[5],
		Flags:   binary.BigEndian.Uint16(head[6:8]),
		Seq:     binary.BigEndian.Uint64(head[8:16]),
		OpIndex: binary.BigEndian.Uint32(head[16:20]),
	}
	var txLenBuf [2]byte
	if _, err := io.ReadFull(rd.r, txLenBuf[:]); err != nil {
		return Frame{}, fmt.Errorf("%w: txid length", ErrTruncated)
	}
	txLen := int(binary.BigEndian.Uint16(txLenBuf[:]))
	txID := make([]byte, txLen)
	if _, err := io.ReadFull(rd.r, txID); err != nil {
		return Frame{}, fmt.Errorf("%w: txid", ErrTruncated)
	}
	f.TxID = string(txID)
	var plLenBuf [4]byte
	if _, err := io.ReadFull(rd.r, plLenBuf[:]); err != nil {
		return Frame{}, fmt.Errorf("%w: payload length", ErrTruncated)
	}
	plLen := int(binary.BigEndian.Uint32(plLenBuf[:]))
	if plLen > 256<<20 {
		return Frame{}, fmt.Errorf("%w: implausible payload length %d", ErrCorrupt, plLen)
	}
	payload := make([]byte, plLen)
	if _, err := io.ReadFull(rd.r, payload); err != nil {
		return Frame{}, fmt.Errorf("%w: payload", ErrTruncated)
	}
	var crcBuf [4]byte
	if _, err := io.ReadFull(rd.r, crcBuf[:]); err != nil {
		return Frame{}, fmt.Errorf("%w: checksum", ErrTruncated)
	}
	wantCRC := binary.BigEndian.Uint32(crcBuf[:])
	// Recompute over header + variable fields + payload.
	h := make([]byte, 0, 26+txLen+4+plLen)
	h = append(h, head[:]...)
	h = append(h, txLenBuf[:]...)
	h = append(h, txID...)
	h = append(h, plLenBuf[:]...)
	h = append(h, payload...)
	if got := crc32.ChecksumIEEE(h); got != wantCRC {
		return Frame{}, fmt.Errorf("%w: crc mismatch seq=%d tx=%s", ErrCorrupt, f.Seq, f.TxID)
	}
	f.Payload = payload
	return f, nil
}

// ScanFile reads every complete frame in path. It returns the frames in
// physical order and the byte offset immediately after the last complete
// frame (the truncation point for a torn tail). If the file ends cleanly at a
// frame boundary, tailOffset equals the file size.
func ScanFile(path string) (frames []RawFrame, tailOffset int64, err error) {
	f, err := openRead(path)
	if err != nil {
		return nil, 0, err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	size := fi.Size()
	rd := NewReader(f)
	var off int64
	for {
		start := off
		fr, rerr := rd.ReadFrame()
		if rerr == io.EOF {
			return frames, off, nil
		}
		if rerr != nil {
			if errors.Is(rerr, ErrTruncated) {
				return frames, start, nil
			}
			return frames, start, rerr
		}
		// Reconstruct the exact raw bytes by re-encoding is not safe for the
		// caller's block shuffling; instead read the frame span from file.
		end, err := f.Seek(0, io.SeekCurrent)
		if err != nil {
			return nil, 0, err
		}
		raw := make([]byte, end-start)
		if _, err := f.ReadAt(raw, start); err != nil && !errors.Is(err, io.EOF) {
			return nil, 0, err
		}
		frames = append(frames, RawFrame{Frame: fr, Offset: start, Raw: raw})
		off = end
		_ = size
	}
}

// SplitBlocks returns the exact frame byte blocks of a log file in physical
// order. It is a test helper for simulating out-of-order landing.
func SplitBlocks(path string) ([][]byte, error) {
	frames, _, err := ScanFile(path)
	if err != nil {
		return nil, err
	}
	blocks := make([][]byte, len(frames))
	for i, fr := range frames {
		blocks[i] = append([]byte(nil), fr.Raw...)
	}
	return blocks, nil
}

// WriteBlocks writes frame blocks back to path atomically-ish (direct write,
// used by fault injection tests).
func WriteBlocks(path string, blocks [][]byte) error {
	var buf bytes.Buffer
	for _, b := range blocks {
		buf.Write(b)
	}
	return writeFileAtomic(path, buf.Bytes(), 0o644)
}
