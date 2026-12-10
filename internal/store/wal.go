package store

import (
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

// segmentName is the WAL segment file pattern. Zero padding keeps lexical
// order equal to creation order.
func segmentName(n int) string {
	return "seg-" + pad9(n) + ".log"
}

func pad9(n int) string {
	s := ""
	for i := 0; i < 9; i++ {
		s = string(rune('0'+n%10)) + s
		n /= 10
	}
	return s
}

type segmentInfo struct {
	name     string
	path     string
	number   int
	firstSeq uint64
	lastSeq  uint64
	size     int64
	active   bool
}

// WAL is a directory of append-only, CRC-framed transaction segments.
//
// All writes go through the single commit loop via AppendFrames, which holds
// w.mu for the whole write+fsync. Rotation and reclamation take the same
// mutex, so they can never interleave with a partial batch write.
type WAL struct {
	dir string
	mu  sync.Mutex

	active    *os.File
	activeSeg *segmentInfo
	segs      []*segmentInfo
	nextNum   int
}

// RecoverWAL scans every segment in order, returns all intact records, and
// truncates a torn frame tail from the highest-numbered segment (the only
// segment that can contain a partial write at crash time).
func RecoverWAL(dir string) ([]*Record, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	paths, err := listSegments(dir)
	if err != nil {
		return nil, err
	}
	var all []*Record
	for i, p := range paths {
		recs, validEnd, torn, err := scanSegment(p)
		if err != nil {
			return nil, err
		}
		if os.Getenv("GSB_DEBUG_RECOVERY") == "1" {
			sz, _ := fileSize(p)
			first, last := uint64(0), uint64(0)
			if len(recs) > 0 {
				first, last = recs[0].Seq, recs[len(recs)-1].Seq
			}
			fmt.Fprintf(os.Stderr, "[recovery-debug] segment=%s idx=%d size=%d validEnd=%d recs=%d seqRange=%d..%d torn=%v\n",
				filepath.Base(p), i, sz, validEnd, len(recs), first, last, torn)
		}
		all = append(all, recs...)
		if torn {
			if i != len(paths)-1 {
				return nil, &CorruptTailError{Path: p}
			}
			// Repair the torn active tail: drop everything after the last
			// complete frame so future appends start on a frame boundary.
			f, err := os.OpenFile(p, os.O_RDWR, 0o644)
			if err != nil {
				return nil, err
			}
			if os.Getenv("GSB_DEBUG_RECOVERY") == "1" {
				st, _ := f.Stat()
				fmt.Fprintf(os.Stderr, "[recovery-debug] truncating torn tail %s from %d to %d\n", filepath.Base(p), st.Size(), validEnd)
			}
			if err := f.Truncate(validEnd); err != nil {
				f.Close()
				return nil, err
			}
			if err := f.Sync(); err != nil {
				f.Close()
				return nil, err
			}
			if err := f.Close(); err != nil {
				return nil, err
			}
		}
	}
	return all, nil
}

func fileSize(p string) (int64, error) {
	st, err := os.Stat(p)
	if err != nil {
		return 0, err
	}
	return st.Size(), nil
}

// CorruptTailError reports a torn frame in a non-active segment.
type CorruptTailError struct{ Path string }

func (e *CorruptTailError) Error() string {
	return "store: torn WAL tail in non-active segment " + e.Path
}

func listSegments(dir string) ([]string, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, e := range entries {
		if !e.IsDir() && hasSegPrefix(e.Name()) {
			paths = append(paths, filepath.Join(dir, e.Name()))
		}
	}
	sort.Strings(paths)
	return paths, nil
}

func hasSegPrefix(name string) bool {
	return len(name) == len("seg-000000000.log") &&
		name[:4] == "seg-" && name[len(name)-4:] == ".log"
}

// scanSegment decodes frames until clean EOF or the first invalid/torn frame.
// validEnd is the byte offset immediately after the last fully valid frame.
func scanSegment(path string) (recs []*Record, validEnd int64, torn bool, err error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, 0, false, err
	}
	defer f.Close()

	var hdr [walHeaderSize]byte
	for {
		n, rerr := io.ReadFull(f, hdr[:])
		if rerr == io.EOF && n == 0 {
			break // clean end of file
		}
		if rerr == io.ErrUnexpectedEOF || rerr == io.EOF {
			torn = true // partial header
			break
		}
		if rerr != nil {
			return nil, 0, false, rerr
		}
		if string(hdr[0:4]) != walMagic || hdr[4] != walFrameVer {
			torn = true
			break
		}
		payloadLen := binary.BigEndian.Uint32(hdr[5:9])
		wantCRC := binary.BigEndian.Uint32(hdr[9:13])
		if payloadLen == 0 || payloadLen > maxPayload {
			torn = true
			break
		}
		payload := make([]byte, payloadLen)
		if _, rerr := io.ReadFull(f, payload); rerr != nil {
			torn = true // partial payload
			break
		}
		if crc32.ChecksumIEEE(payload) != wantCRC {
			torn = true // half-written or corrupted frame
			break
		}
		rec, derr := decodeRecord(payload)
		if derr != nil {
			torn = true
			break
		}
		recs = append(recs, rec)
		validEnd += int64(walHeaderSize + payloadLen)
	}
	return recs, validEnd, torn, nil
}

// OpenWALForWrite opens (or creates) the active segment for appending and
// builds segment metadata from the recovered records.
func OpenWALForWrite(dir string, records []*Record) (*WAL, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	paths, err := listSegments(dir)
	if err != nil {
		return nil, err
	}
	w := &WAL{dir: dir, nextNum: 1}
	if len(paths) == 0 {
		// First segment gets number 1; advance the counter so the first
		// Rotate creates seg-000000002.log instead of reusing this name
		// (name reuse would make reclaim unlink a file still backing the
		// active segment).
		name := segmentName(w.nextNum)
		path := filepath.Join(dir, name)
		f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o644)
		if err != nil {
			return nil, err
		}
		info := &segmentInfo{name: name, path: path, number: w.nextNum, active: true}
		w.nextNum++
		w.active = f
		w.activeSeg = info
		w.segs = append(w.segs, info)
		return w, nil
	}

	// Build metadata per segment from recovered records in order. Records are
	// ordered segment-by-segment; walk segments and slice by counts is not
	// possible without per-segment scans, so rescan cheaply for metadata via
	// the records grouped by sequence ranges is unnecessary: derive ranges
	// from a fresh scan inside attachSegment.
	for i, p := range paths {
		recs, _, _, err := scanSegment(p)
		if err != nil {
			return nil, err
		}
		num := segmentNumber(filepath.Base(p))
		w.nextNum = maxInt(w.nextNum, num+1)
		st, err := os.Stat(p)
		if err != nil {
			return nil, err
		}
		info := &segmentInfo{name: filepath.Base(p), path: p, number: num, size: st.Size()}
		if len(recs) > 0 {
			info.firstSeq = recs[0].Seq
			info.lastSeq = recs[len(recs)-1].Seq
		}
		w.segs = append(w.segs, info)
		_ = i
	}
	// Highest-numbered segment is the active append target.
	active := w.segs[len(w.segs)-1]
	active.active = true
	f, err := os.OpenFile(active.path, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	w.active = f
	w.activeSeg = active
	_ = records
	return w, nil
}

func segmentNumber(name string) int {
	// seg-000000001.log
	n := 0
	for i := 4; i < len(name)-4; i++ {
		n = n*10 + int(name[i]-'0')
	}
	return n
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

// AppendFrames writes a concatenated batch of frames and fsyncs it. loSeq and
// hiSeq are the first/last transaction sequences in the batch (for metadata).
func (w *WAL) AppendFrames(frames []byte, loSeq, hiSeq uint64) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.active == nil {
		return ErrClosed
	}
	n, err := writeFull(w.active, frames)
	w.activeSeg.size += int64(n)
	if loSeq != 0 {
		if w.activeSeg.firstSeq == 0 || loSeq < w.activeSeg.firstSeq {
			w.activeSeg.firstSeq = loSeq
		}
		if hiSeq > w.activeSeg.lastSeq {
			w.activeSeg.lastSeq = hiSeq
		}
	}
	if err != nil {
		return err
	}
	return w.active.Sync()
}

// MaybeRotate rotates the active segment if it exceeds maxBytes.
func (w *WAL) MaybeRotate(maxBytes int64) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.active != nil && w.activeSeg.size >= maxBytes {
		return w.rotateLocked()
	}
	return nil
}

// Rotate closes the active segment and opens a fresh one.
func (w *WAL) Rotate() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.rotateLocked()
}

func (w *WAL) rotateLocked() error {
	if w.active != nil {
		if err := w.active.Close(); err != nil {
			return err
		}
		w.active = nil
		w.activeSeg.active = false
	}
	name := segmentName(w.nextNum)
	w.nextNum++
	path := filepath.Join(w.dir, name)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	info := &segmentInfo{name: name, path: path, number: w.nextNum - 1, active: true}
	w.active = f
	w.activeSeg = info
	w.segs = append(w.segs, info)
	return nil
}

// ReclaimBefore deletes closed segments whose highest sequence is <= seq.
// The active segment is never deleted. It returns removed segment names and
// reclaimed bytes.
func (w *WAL) ReclaimBefore(seq uint64) (removed []string, bytes int64, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	activePath := ""
	if w.activeSeg != nil {
		activePath = w.activeSeg.path
	}
	kept := w.segs[:0]
	for _, seg := range w.segs {
		if seg.active || seg.path == activePath || seg.lastSeq == 0 || seg.lastSeq > seq {
			kept = append(kept, seg)
			continue
		}
		// Never unlink a path shared with another segment info (this would
		// orphan records still appended through the shared inode).
		shared := false
		for _, other := range w.segs {
			if other != seg && other.path == seg.path {
				shared = true
				break
			}
		}
		if shared {
			kept = append(kept, seg)
			continue
		}
		if rmErr := os.Remove(seg.path); rmErr != nil && !os.IsNotExist(rmErr) {
			return removed, bytes, rmErr
		}
		removed = append(removed, seg.name)
		bytes += seg.size
	}
	w.segs = kept
	return removed, bytes, nil
}

// SegmentCount returns the number of known segments.
func (w *WAL) SegmentCount() int {
	w.mu.Lock()
	defer w.mu.Unlock()
	return len(w.segs)
}

// WALBytes returns the total size of segment files.
func (w *WAL) WALBytes() int64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	var total int64
	for _, seg := range w.segs {
		total += seg.size
	}
	return total
}

// Close closes the active segment.
func (w *WAL) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.active == nil {
		return nil
	}
	err := w.active.Close()
	w.active = nil
	w.activeSeg = nil
	return err
}

func writeFull(f *os.File, b []byte) (int, error) {
	total := 0
	for len(b) > 0 {
		n, err := f.Write(b)
		total += n
		if err != nil {
			return total, err
		}
		if n == 0 {
			return total, io.ErrShortWrite
		}
		b = b[n:]
	}
	return total, nil
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
