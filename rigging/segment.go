package rigging

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
)

// Receipt segments are immutable sorted files. Entries are ordered by
// (reqID asc, seq desc) so all versions of one request id sit together, the
// newest first. A sparse index in the footer (every indexEvery-th entry)
// allows binary search with a handful of preads; lookup memory is O(1)
// regardless of segment size.
//
// File layout:
//
//	entries:   [u32 crc][u16 klen][reqID][u64 seq][u32 vlen][receipt]...
//	footer:    index entries [u16 klen][reqID][u64 offset]...
//	           [u64 indexOffset][u32 indexCount][8-byte magic]

var segMagic = []byte("RIGSEG01")

const segIndexEvery = 32

type segment struct {
	path    string
	f       *os.File
	size    int64
	dataEnd uint64 // offset where entries end and the footer index begins

	// sparse index, loaded once at open: keys[i] is the first key of the
	// block starting at offs[i].
	keys []string
	offs []uint64
}

func segmentPath(dir string, id uint64) string {
	return filepath.Join(dir, fmt.Sprintf("rcpt-%08d.seg", id))
}

type segEntry struct {
	reqID string
	seq   uint64
	val   []byte // encoded receipt (without reqID)
}

// segWriter streams entries into a new segment file. Entries must be added
// in (reqID asc, seq desc) order.
type segWriter struct {
	f     *os.File
	bw    *bufio.Writer
	off   uint64
	count uint64
	keys  []string
	offs  []uint64
}

func newSegWriter(path string) (*segWriter, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return nil, err
	}
	return &segWriter{f: f, bw: bufio.NewWriterSize(f, 1<<20)}, nil
}

func (w *segWriter) add(e segEntry) error {
	if w.count%segIndexEvery == 0 {
		w.keys = append(w.keys, e.reqID)
		w.offs = append(w.offs, w.off)
	}
	rec := make([]byte, 0, 2+len(e.reqID)+8+4+len(e.val)+4)
	body := make([]byte, 0, len(rec))
	body = appendU16(body, uint16(len(e.reqID)))
	body = append(body, e.reqID...)
	body = appendU64(body, e.seq)
	body = appendU32(body, uint32(len(e.val)))
	body = append(body, e.val...)
	rec = appendU32(rec, crc32.ChecksumIEEE(body))
	rec = append(rec, body...)
	if _, err := w.bw.Write(rec); err != nil {
		return err
	}
	w.off += uint64(len(rec))
	w.count++
	return nil
}

func (w *segWriter) finish() error {
	indexOff := w.off
	for i, k := range w.keys {
		b := appendU16(nil, uint16(len(k)))
		b = append(b, k...)
		b = appendU64(b, w.offs[i])
		if _, err := w.bw.Write(b); err != nil {
			return err
		}
	}
	tail := make([]byte, 0, 8+4+8)
	tail = appendU64(tail, indexOff)
	tail = appendU32(tail, uint32(len(w.keys)))
	tail = append(tail, segMagic...)
	if _, err := w.bw.Write(tail); err != nil {
		return err
	}
	if err := w.bw.Flush(); err != nil {
		return err
	}
	return w.f.Sync()
}

func (w *segWriter) close() error { return w.f.Close() }

// openSegment loads a segment's sparse index. Data is read lazily via pread.
func openSegment(path string) (*segment, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	size := st.Size()
	if size < int64(8+4+8) {
		f.Close()
		return nil, errCorrupt
	}
	tail := make([]byte, 8+4+8)
	if _, err := f.ReadAt(tail, size-int64(len(tail))); err != nil {
		f.Close()
		return nil, err
	}
	if !bytes.Equal(tail[12:], segMagic) {
		f.Close()
		return nil, errCorrupt
	}
	indexOff := binary.BigEndian.Uint64(tail[0:8])
	n := binary.BigEndian.Uint32(tail[8:12])
	if n > 1<<26 || int64(indexOff) >= size {
		f.Close()
		return nil, errCorrupt
	}
	s := &segment{path: path, f: f, size: size, dataEnd: indexOff}
	// Read the index block in one pread.
	idxLen := size - int64(indexOff) - int64(len(tail))
	if idxLen < 0 {
		f.Close()
		return nil, errCorrupt
	}
	idx := make([]byte, idxLen)
	if _, err := f.ReadAt(idx, int64(indexOff)); err != nil {
		f.Close()
		return nil, err
	}
	d := &decoder{buf: idx}
	for i := uint32(0); i < n; i++ {
		k := d.str()
		o := d.u64()
		if d.err != nil {
			f.Close()
			return nil, d.err
		}
		s.keys = append(s.keys, k)
		s.offs = append(s.offs, o)
	}
	return s, nil
}

// lookup finds the newest version of reqID with seq <= maxSeq. Returns nil
// if the segment has no such entry.
func (s *segment) lookup(reqID string, maxSeq uint64) (*segEntry, error) {
	if len(s.keys) == 0 {
		return nil, nil
	}
	// Binary search for the last index key <= reqID.
	lo, hi := 0, len(s.keys) // search in offs space
	i := 0
	if len(s.keys) > 0 {
		// sort.Search equivalent, inlined to avoid allocations.
		lo, hi = 0, len(s.keys)
		for lo < hi {
			mid := (lo + hi) / 2
			if s.keys[mid] <= reqID {
				lo = mid + 1
			} else {
				hi = mid
			}
		}
		i = lo - 1
		if i < 0 {
			i = 0
		}
	}
	off := uint64(0)
	if len(s.offs) > 0 {
		off = s.offs[i]
	}
	// Scan forward entry by entry until we pass reqID. Entries for one id
	// are seq-desc, so the first match with seq <= maxSeq is the answer.
	// The scan must stop at dataEnd: past it lies the footer index, which
	// is not entry-framed.
	buf := make([]byte, 4+2)
	for {
		if off >= s.dataEnd {
			return nil, nil
		}
		if _, err := s.f.ReadAt(buf, int64(off)); err != nil {
			if err == io.EOF {
				return nil, nil
			}
			return nil, err
		}
		crc := binary.BigEndian.Uint32(buf[0:4])
		klen := uint64(binary.BigEndian.Uint16(buf[4:6]))
		hdr := make([]byte, klen+8+4)
		if _, err := s.f.ReadAt(hdr, int64(off+6)); err != nil {
			return nil, err
		}
		key := string(hdr[:klen])
		seq := binary.BigEndian.Uint64(hdr[klen : klen+8])
		vlen := binary.BigEndian.Uint32(hdr[klen+8 : klen+12])
		if key > reqID {
			return nil, nil
		}
		next := off + 4 + 2 + klen + 8 + 4 + uint64(vlen)
		if key == reqID && seq <= maxSeq {
			body := make([]byte, int(2+klen+8+4+uint64(vlen)))
			if _, err := s.f.ReadAt(body, int64(off+4)); err != nil {
				return nil, err
			}
			if crc32.ChecksumIEEE(body) != crc {
				return nil, errCorrupt
			}
			val := body[2+klen+8+4:]
			return &segEntry{reqID: key, seq: seq, val: append([]byte(nil), val...)}, nil
		}
		off = next
	}
}

// segIterator streams a segment's data section sequentially (used by merge).
type segIterator struct {
	f       *os.File
	br      *bufio.Reader
	hdr     [6]byte
	off     int64
	dataEnd int64
}

func newSegIterator(path string) (*segIterator, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	size := st.Size()
	if size < int64(8+4+8) {
		f.Close()
		return nil, errCorrupt
	}
	tail := make([]byte, 8+4+8)
	if _, err := f.ReadAt(tail, size-int64(len(tail))); err != nil {
		f.Close()
		return nil, err
	}
	if !bytes.Equal(tail[12:], segMagic) {
		f.Close()
		return nil, errCorrupt
	}
	return &segIterator{
		f:       f,
		br:      bufio.NewReaderSize(f, 1<<20),
		dataEnd: int64(binary.BigEndian.Uint64(tail[0:8])),
	}, nil
}

// next returns the next entry, or nil at the end of the data section. The
// index footer is never reached because iteration stops at dataEnd.
func (it *segIterator) next() (*segEntry, error) {
	if it.off >= it.dataEnd {
		return nil, nil
	}
	if _, err := io.ReadFull(it.br, it.hdr[:]); err != nil {
		return nil, errCorrupt
	}
	crc := binary.BigEndian.Uint32(it.hdr[0:4])
	klen := int(binary.BigEndian.Uint16(it.hdr[4:6]))
	rest := make([]byte, klen+8+4)
	if _, err := io.ReadFull(it.br, rest); err != nil {
		return nil, errCorrupt
	}
	vlen := int(binary.BigEndian.Uint32(rest[klen+8 : klen+12]))
	val := make([]byte, vlen)
	if _, err := io.ReadFull(it.br, val); err != nil {
		return nil, errCorrupt
	}
	it.off += int64(6 + klen + 8 + 4 + vlen)
	body := make([]byte, 0, 2+klen+8+4+vlen)
	body = append(body, it.hdr[4:6]...)
	body = append(body, rest...)
	body = append(body, val...)
	if crc32.ChecksumIEEE(body) != crc {
		return nil, errCorrupt
	}
	return &segEntry{
		reqID: string(rest[:klen]),
		seq:   binary.BigEndian.Uint64(rest[klen : klen+8]),
		val:   val,
	}, nil
}

func (it *segIterator) close() error { return it.f.Close() }
