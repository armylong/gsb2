package batchdb

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"math"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
)

// WAL frame layout (all integers big endian):
//
//	magic   uint32  walMagic
//	length  uint32  payload length
//	crc     uint32  CRC-32C over payload
//	payload []byte  "WB1" base sequence u64 op count u32 ops...
//
// A frame is appended with a single write and fsynced before its receipt is
// released. On recovery a torn or partial frame ends the log; it is truncated
// away and its write batch is treated as never signed for. The last frame of
// a log is therefore lost whole or not at all.
const (
	walMagic   = 0x47534257 // "GSBW"
	walHdrSize = 12
	// maxFrameSize bounds one payload, also the largest write batch.
	maxFrameSize = 15 + maxOps*wireOpLen
)

type pendingFrame struct {
	end  int64
	base uint64
}

// wal is an append-only log with a group-commit syncer. Appenders never
// fsync: they enqueue a frame and wait for the syncer to cover it. One fsync
// releases every waiter whose frame is covered, so N concurrent writers pay
// for one fsync instead of N.
type wal struct {
	mu     sync.Mutex
	cond   *sync.Cond
	syncMu sync.Mutex // held while fsync runs, and by close
	f      *os.File
	path   string

	size    int64 // bytes appended
	synced  int64 // bytes durable
	pending []pendingFrame

	// firstBase is the first base sequence in this segment; lastBase the
	// newest appended; durableBase the newest one known durable. Bases are
	// globally increasing and segments cover contiguous ranges.
	firstBase   uint64
	lastBase    atomic.Uint64
	durableBase atomic.Uint64

	closed bool
	stop   bool
	err    error
	done   chan struct{}
}

// openWAL opens path for appending, truncating any torn tail, and starts the
// background syncer.
func openWAL(path string) (*wal, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	valid, err := scanWAL(f)
	if err != nil {
		f.Close()
		return nil, err
	}
	if err := f.Truncate(valid); err != nil {
		f.Close()
		return nil, err
	}
	if _, err := f.Seek(valid, 0); err != nil {
		f.Close()
		return nil, err
	}
	w := &wal{f: f, path: path, size: valid, synced: valid, done: make(chan struct{})}
	w.cond = sync.NewCond(&w.mu)
	go w.syncLoop()
	return w, nil
}

// scanWAL validates frames and returns the length of the valid prefix.
func scanWAL(f *os.File) (int64, error) {
	fi, err := f.Stat()
	if err != nil {
		return 0, err
	}
	total := fi.Size()
	var off int64
	hdr := make([]byte, walHdrSize)
	var payload []byte
	for {
		if total-off < walHdrSize {
			return off, nil
		}
		if _, err := f.ReadAt(hdr, off); err != nil {
			return 0, err
		}
		if binary.BigEndian.Uint32(hdr[0:4]) != walMagic {
			return off, nil
		}
		n := int64(binary.BigEndian.Uint32(hdr[4:8]))
		if n <= 0 || n > maxFrameSize || total-off-walHdrSize < n {
			return off, nil
		}
		if int64(cap(payload)) < n {
			payload = make([]byte, n)
		}
		payload = payload[:n]
		if _, err := f.ReadAt(payload, off+walHdrSize); err != nil {
			return 0, err
		}
		if crc32.Checksum(payload, castagnoli) != binary.BigEndian.Uint32(hdr[8:12]) {
			return off, nil
		}
		off += walHdrSize + n
	}
}

var castagnoli = crc32.MakeTable(crc32.Castagnoli)

// readWALFrames streams every valid frame of path to fn.
func readWALFrames(path string, fn func(payload []byte) error) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return err
	}
	total := fi.Size()
	var off int64
	hdr := make([]byte, walHdrSize)
	for {
		if total-off < walHdrSize {
			return nil
		}
		if _, err := f.ReadAt(hdr, off); err != nil {
			return err
		}
		if binary.BigEndian.Uint32(hdr[0:4]) != walMagic {
			return nil
		}
		n := int64(binary.BigEndian.Uint32(hdr[4:8]))
		if n <= 0 || n > maxFrameSize || total-off-walHdrSize < n {
			return nil
		}
		payload := make([]byte, n)
		if _, err := f.ReadAt(payload, off+walHdrSize); err != nil {
			return err
		}
		if crc32.Checksum(payload, castagnoli) != binary.BigEndian.Uint32(hdr[8:12]) {
			return nil
		}
		if err := fn(payload); err != nil {
			return err
		}
		off += walHdrSize + n
	}
}

// encodedOp is one operation inside an encoded write batch.
type encodedOp struct {
	kind   OpKind
	batch  BatchID
	no     SampleNo
	weight float64
	atNs   int64
}

// encodeWB serialises a write batch at the given base sequence.
func encodeWB(base uint64, ops []encodedOp) []byte {
	buf := make([]byte, 0, 15+wireOpLen*len(ops))
	var tmp [8]byte
	buf = append(buf, "WB1"...)
	binary.BigEndian.PutUint64(tmp[:], base)
	buf = append(buf, tmp[:]...)
	binary.BigEndian.PutUint32(tmp[0:4], uint32(len(ops)))
	buf = append(buf, tmp[0:4]...)
	for _, op := range ops {
		buf = append(buf, byte(op.kind))
		binary.BigEndian.PutUint64(tmp[:], uint64(op.batch))
		buf = append(buf, tmp[:]...)
		binary.BigEndian.PutUint32(tmp[0:4], uint32(op.no))
		buf = append(buf, tmp[0:4]...)
		binary.BigEndian.PutUint64(tmp[:], math.Float64bits(op.weight))
		buf = append(buf, tmp[:]...)
		binary.BigEndian.PutUint64(tmp[:], uint64(op.atNs))
		buf = append(buf, tmp[:]...)
	}
	return buf
}

func decodeWB(buf []byte) (base uint64, ops []encodedOp, err error) {
	if len(buf) < 15 || string(buf[:3]) != "WB1" {
		return 0, nil, ErrCorrupt
	}
	base = binary.BigEndian.Uint64(buf[3:11])
	n := int(binary.BigEndian.Uint32(buf[11:15]))
	if n <= 0 || n > maxOps {
		return 0, nil, ErrCorrupt
	}
	rest := buf[15:]
	if len(rest) != n*wireOpLen {
		return 0, nil, ErrCorrupt
	}
	ops = make([]encodedOp, n)
	for i := range ops {
		b := rest[i*wireOpLen:]
		ops[i] = encodedOp{
			kind:   OpKind(b[0]),
			batch:  BatchID(binary.BigEndian.Uint64(b[1:9])),
			no:     SampleNo(binary.BigEndian.Uint32(b[9:13])),
			weight: math.Float64frombits(binary.BigEndian.Uint64(b[13:21])),
			atNs:   int64(binary.BigEndian.Uint64(b[21:29])),
		}
	}
	return base, ops, nil
}

// append writes one frame and returns its end offset. The frame becomes
// durable when the syncer reaches end.
func (w *wal) append(payload []byte, base uint64) (end int64, err error) {
	if len(payload) > maxFrameSize {
		return 0, ErrBatchTooBig
	}
	frame := make([]byte, walHdrSize+len(payload))
	binary.BigEndian.PutUint32(frame[0:4], walMagic)
	binary.BigEndian.PutUint32(frame[4:8], uint32(len(payload)))
	binary.BigEndian.PutUint32(frame[8:12], crc32.Checksum(payload, castagnoli))
	copy(frame[walHdrSize:], payload)

	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return 0, ErrClosed
	}
	if w.err != nil {
		return 0, w.err
	}
	if _, err := w.f.Write(frame); err != nil {
		w.err = err
		w.cond.Broadcast()
		return 0, err
	}
	w.size += int64(len(frame))
	if w.firstBase == 0 {
		w.firstBase = base
	}
	w.pending = append(w.pending, pendingFrame{end: w.size, base: base})
	for {
		old := w.lastBase.Load()
		if base <= old || w.lastBase.CompareAndSwap(old, base) {
			break
		}
	}
	w.cond.Broadcast()
	return w.size, nil
}

// syncLoop is the group-commit engine. Whenever bytes are pending it syncs
// once; all callers whose frames are covered wake together.
func (w *wal) syncLoop() {
	defer close(w.done)
	for {
		w.mu.Lock()
		for w.synced >= w.size && !w.stop && w.err == nil {
			w.cond.Wait()
		}
		if w.err != nil || (w.stop && w.synced >= w.size) {
			w.mu.Unlock()
			return
		}
		target := w.size
		w.mu.Unlock()

		w.syncMu.Lock()
		err := w.f.Sync()
		w.syncMu.Unlock()

		w.mu.Lock()
		if err != nil {
			if w.err == nil {
				w.err = err
			}
			w.cond.Broadcast()
			w.mu.Unlock()
			return
		}
		if target > w.synced {
			w.synced = target
		}
		var durable uint64
		for len(w.pending) > 0 && w.pending[0].end <= w.synced {
			if w.pending[0].base > durable {
				durable = w.pending[0].base
			}
			w.pending = w.pending[1:]
		}
		w.cond.Broadcast()
		w.mu.Unlock()
		if durable > 0 {
			// Durable is recorded here, but visibility is NOT advanced here:
			// the memtable entry may not have been applied yet. Publication is
			// driven by Receipt.Wait (which runs strictly after Commit applied
			// the batch) and by freeze/close after their full sync.
			for {
				old := w.durableBase.Load()
				if durable <= old || w.durableBase.CompareAndSwap(old, durable) {
					break
				}
			}
		}
	}
}

// syncTo blocks until every byte up to end is durable.
func (w *wal) syncTo(end int64) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	for w.synced < end && w.err == nil && !w.closed {
		w.cond.Wait()
	}
	if w.err != nil {
		return w.err
	}
	if w.synced < end {
		return ErrClosed
	}
	return nil
}

// syncAll makes everything appended so far durable.
func (w *wal) syncAll() error {
	w.mu.Lock()
	end := w.size
	w.mu.Unlock()
	return w.syncTo(end)
}

func (w *wal) sizeBytes() int64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.size
}

// close stops the syncer, performs a final sync and closes the file.
func (w *wal) close() error {
	w.mu.Lock()
	if w.closed {
		w.mu.Unlock()
		return nil
	}
	w.closed = true
	end := w.size
	w.stop = true
	w.cond.Broadcast()
	w.mu.Unlock()

	<-w.done
	var err error
	if w.err != nil {
		err = w.err
	}
	w.syncMu.Lock()
	if w.syncedBytes() < end {
		if serr := w.f.Sync(); serr != nil && err == nil {
			err = serr
		}
	}
	w.syncMu.Unlock()
	if cerr := w.f.Close(); cerr != nil && err == nil {
		err = cerr
	}
	return err
}

func (w *wal) syncedBytes() int64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.synced
}

// syncDir fsyncs a directory so a newly created or renamed file survives
// power loss.
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	if err := d.Sync(); err != nil && !errors.Is(err, os.ErrInvalid) {
		return err
	}
	return nil
}

func tempTableName(dir string) string {
	return filepath.Join(dir, fmt.Sprintf("tmp-%d-%d.sst", os.Getpid(), nextTempNo()))
}

var tempCounter struct {
	sync.Mutex
	n uint64
}

func nextTempNo() uint64 {
	tempCounter.Lock()
	defer tempCounter.Unlock()
	tempCounter.n++
	return tempCounter.n
}
