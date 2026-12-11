// Package wal implements the append-only write-ahead log.
//
// Every frame carries a CRC32 checksum, so recovery can tell a complete,
// trustworthy frame apart from a half-written tail left by a power loss or a
// zero-filled final page. Only committed transactions are applied during
// recovery; aborted and dangling frames are ignored.
package wal

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
)

// Frame types.
const (
	TypeBegin    byte = 1
	TypeCommit   byte = 2
	TypeAbort    byte = 3
	TypePut      byte = 4
	TypeSnapshot byte = 5
	TypeGC       byte = 6
)

var magic = [4]byte{'R', 'L', 'W', 'F'}

const (
	headerLen = 4 + 1 + 8 + 8 + 4 // magic, type, txnID, seq, payloadLen
	crcLen    = 4
)

// Frame is one log record.
type Frame struct {
	Type    byte
	TxnID   uint64
	Seq     uint64
	Payload []byte
	Offset  int64 // start offset inside the WAL file
}

// TailReason explains why recovery stopped before the physical end of file.
type TailReason string

const (
	TailNone       TailReason = ""          // log fully consumed
	TailTruncated  TailReason = "truncated" // header/body/crc partially written
	TailChecksum   TailReason = "checksum"  // full frame present but CRC mismatch
	TailZeroFilled TailReason = "zeros"     // trailing page is empty/zero-filled
)

// TailError marks the first unreadable frame region. LastGoodOffset is the
// byte offset up to which every frame is verified.
type TailError struct {
	Reason         TailReason
	LastGoodOffset int64
	BadOffset      int64
	GarbageBytes   int64
}

func (e *TailError) Error() string {
	return fmt.Sprintf("wal: torn tail at %d (%s), %d garbage byte(s), last good offset %d",
		e.BadOffset, e.Reason, e.GarbageBytes, e.LastGoodOffset)
}

// IsTorn reports whether err describes a recoverable torn/zero tail.
func IsTorn(err error) (*TailError, bool) {
	var te *TailError
	if errors.As(err, &te) {
		return te, true
	}
	return nil, false
}

var crcTable = crc32.MakeTable(crc32.IEEE)

// Writer appends frames to a WAL file.
type Writer struct {
	f *os.File
}

// Create creates (or truncates) the WAL at path.
func Create(path string) (*Writer, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_TRUNC, 0o644)
	if err != nil {
		return nil, err
	}
	return &Writer{f: f}, nil
}

// Open opens an existing WAL for appending; it is the caller's job to run
// Recover first.
func Open(path string) (*Writer, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	if _, err := f.Seek(0, io.SeekEnd); err != nil {
		f.Close()
		return nil, err
	}
	return &Writer{f: f}, nil
}

// Append writes one frame. Call Sync to make it durable; Commit frames are
// synced by the store before a transaction is acknowledged.
func (w *Writer) Append(fr Frame) error {
	var hdr [headerLen]byte
	copy(hdr[0:4], magic[:])
	hdr[4] = fr.Type
	binary.BigEndian.PutUint64(hdr[5:13], fr.TxnID)
	binary.BigEndian.PutUint64(hdr[13:21], fr.Seq)
	binary.BigEndian.PutUint32(hdr[21:25], uint32(len(fr.Payload)))
	if _, err := w.f.Write(hdr[:]); err != nil {
		return err
	}
	if len(fr.Payload) > 0 {
		if _, err := w.f.Write(fr.Payload); err != nil {
			return err
		}
	}
	var crcb [crcLen]byte
	crc := crc32.New(crcTable)
	crc.Write(hdr[:])
	crc.Write(fr.Payload)
	binary.BigEndian.PutUint32(crcb[:], crc.Sum32())
	if _, err := w.f.Write(crcb[:]); err != nil {
		return err
	}
	return nil
}

// Sync flushes appended frames to stable storage.
func (w *Writer) Sync() error { return w.f.Sync() }

// Close flushes and closes the WAL.
func (w *Writer) Close() error { return w.f.Close() }

// Size returns the current WAL size in bytes.
func (w *Writer) Size() (int64, error) {
	info, err := w.f.Stat()
	if err != nil {
		return 0, err
	}
	return info.Size(), nil
}

// Rewrite atomically replaces the WAL at path with the given frames. Used for
// checkpoints after a memtable flush or compaction.
func Rewrite(path string, frames []Frame) error {
	tmp := path + ".tmp"
	w, err := Create(tmp)
	if err != nil {
		return err
	}
	for i := range frames {
		if err := w.Append(frames[i]); err != nil {
			w.Close()
			os.Remove(tmp)
			return err
		}
	}
	if err := w.Sync(); err != nil {
		w.Close()
		os.Remove(tmp)
		return err
	}
	if err := w.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return syncDir(filepath.Dir(path))
}

// ReadFrame streams one frame. At end of file it returns io.EOF; any damaged
// region is reported as *TailError with the offset of the last good frame.
type Reader struct {
	f        *os.File
	offset   int64
	size     int64
	lastGood int64
}

// NewReader opens the WAL for sequential recovery reads.
func NewReader(path string) (*Reader, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	return &Reader{f: f, size: info.Size()}, nil
}

// Next returns the next verified frame, io.EOF at a clean end, or *TailError.
func (r *Reader) Next() (*Frame, error) {
	start := r.offset
	if start == r.size {
		return nil, io.EOF
	}
	hdr := make([]byte, headerLen)
	n, err := io.ReadFull(r.f, hdr)
	r.offset += int64(n)
	if err == io.ErrUnexpectedEOF || err == io.EOF {
		return nil, r.tail(TailTruncated, start)
	}
	if err != nil {
		return nil, err
	}
	if string(hdr[0:4]) != string(magic[:]) {
		return nil, r.badMagic(start)
	}
	plen := binary.BigEndian.Uint32(hdr[21:25])
	payload := make([]byte, plen)
	n, err = io.ReadFull(r.f, payload)
	r.offset += int64(n)
	if err == io.ErrUnexpectedEOF || err == io.EOF {
		return nil, r.tail(TailTruncated, start)
	}
	if err != nil {
		return nil, err
	}
	var crcb [crcLen]byte
	n, err = io.ReadFull(r.f, crcb[:])
	r.offset += int64(n)
	if err == io.ErrUnexpectedEOF || err == io.EOF {
		return nil, r.tail(TailTruncated, start)
	}
	if err != nil {
		return nil, err
	}
	want := binary.BigEndian.Uint32(crcb[:])
	got := crc32.New(crcTable)
	got.Write(hdr)
	got.Write(payload)
	if got.Sum32() != want {
		return nil, r.tail(TailChecksum, start)
	}
	fr := &Frame{
		Type:    hdr[4],
		TxnID:   binary.BigEndian.Uint64(hdr[5:13]),
		Seq:     binary.BigEndian.Uint64(hdr[13:21]),
		Payload: payload,
		Offset:  start,
	}
	r.lastGood = r.offset
	return fr, nil
}

func (r *Reader) badMagic(start int64) error {
	// Distinguish a zero-filled tail page (common after power loss on
	// page-sized files) from genuinely corrupted bytes.
	rest, err := io.ReadAll(r.f)
	r.offset = r.size
	if err != nil {
		return err
	}
	allZero := true
	for _, b := range rest {
		if b != 0 {
			allZero = false
			break
		}
	}
	reason := TailChecksum
	if allZero {
		reason = TailZeroFilled
	}
	return r.tail(reason, start)
}

func (r *Reader) tail(reason TailReason, badOffset int64) *TailError {
	return &TailError{
		Reason:         reason,
		LastGoodOffset: r.lastGood,
		BadOffset:      badOffset,
		GarbageBytes:   r.size - badOffset,
	}
}

// Close releases the WAL file.
func (r *Reader) Close() error { return r.f.Close() }

// Exists reports whether a WAL file is present.
func Exists(path string) (bool, int64, error) {
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, 0, nil
	}
	if err != nil {
		return false, 0, err
	}
	return true, info.Size(), nil
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
