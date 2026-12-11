package archive

import (
	"bufio"
	"container/heap"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
)

// extSorter sorts (key, offset) pairs with bounded memory. Pairs accumulate in
// a fixed-size in-memory buffer; when full, the run is sorted and spilled to a
// temporary file. copyInto merges the runs and emits a sorted 16-byte-per-entry
// index. At most one run worth of pairs plus a few read buffers is resident, so
// a multi-million-record publish still fits the memory budget.
type extSorter struct {
	dir  string
	name string
	buf  []keyOff
	max  int
	runs []string
	seq  int
	err  error
}

const sorterRunEntries = 1 << 18 // 262,144 pairs = 4 MiB per run

func newExtSorter(dir, name string) (*extSorter, error) {
	return &extSorter{dir: dir, name: name, max: sorterRunEntries}, nil
}

func (s *extSorter) add(key, off int64) error {
	s.buf = append(s.buf, keyOff{key, off})
	if len(s.buf) >= s.max {
		// Error is recorded lazily through s.err; spill failures will surface
		// on the next add or copyInto.
		if err := s.spill(); err != nil {
			s.err = err
			return err
		}
	}
	return s.err
}

func (s *extSorter) spill() error {
	if s.err != nil {
		return s.err
	}
	sortPairs(s.buf)
	s.seq++
	path := filepath.Join(s.dir, fmt.Sprintf(".%s.run%d", s.name, s.seq))
	f, err := os.Create(path)
	if err != nil {
		return err
	}
	w := bufio.NewWriterSize(f, 256<<10)
	var b [16]byte
	for _, p := range s.buf {
		binary.LittleEndian.PutUint64(b[0:], uint64(p.key))
		binary.LittleEndian.PutUint64(b[8:], uint64(p.off))
		if _, err := w.Write(b[:]); err != nil {
			f.Close()
			os.Remove(path)
			return err
		}
	}
	if err := w.Flush(); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(path)
		return err
	}
	s.runs = append(s.runs, path)
	s.buf = s.buf[:0]
	return nil
}

// copyInto writes the merged sorted index into w and returns the entry count.
func (s *extSorter) copyInto(w io.Writer, dir string) (int64, error) {
	if s.err != nil {
		return 0, s.err
	}
	if len(s.runs) == 0 {
		sortPairs(s.buf)
		var b [16]byte
		for _, p := range s.buf {
			binary.LittleEndian.PutUint64(b[0:], uint64(p.key))
			binary.LittleEndian.PutUint64(b[8:], uint64(p.off))
			if _, err := w.Write(b[:]); err != nil {
				return int64(len(s.buf)), err
			}
		}
		return int64(len(s.buf)), nil
	}
	if len(s.buf) > 0 {
		if err := s.spill(); err != nil {
			return 0, err
		}
	}
	defer s.discard()
	rrs := make([]*runReader, 0, len(s.runs))
	for i, path := range s.runs {
		f, err := os.Open(path)
		if err != nil {
			return 0, err
		}
		r := &runReader{f: f, br: bufio.NewReaderSize(f, 64<<10), idx: i}
		rrs = append(rrs, r)
	}
	defer func() {
		for _, r := range rrs {
			r.f.Close()
		}
	}()
	for _, r := range rrs {
		r.advance()
	}
	h := &mergeHeap{}
	heap.Init(h)
	for _, r := range rrs {
		if r.ok {
			heap.Push(h, r)
		}
	}
	var n int64
	var b [16]byte
	for h.Len() > 0 {
		r := heap.Pop(h).(*runReader)
		binary.LittleEndian.PutUint64(b[0:], uint64(r.cur.key))
		binary.LittleEndian.PutUint64(b[8:], uint64(r.cur.off))
		if _, err := w.Write(b[:]); err != nil {
			return n, err
		}
		n++
		r.advance()
		if r.ok {
			heap.Push(h, r)
		}
	}
	return n, nil
}

type runReader struct {
	f   *os.File
	br  *bufio.Reader
	cur keyOff
	ok  bool
	idx int
}

func (r *runReader) advance() {
	var b [16]byte
	if _, err := io.ReadFull(r.br, b[:]); err != nil {
		r.ok = false
		return
	}
	r.cur = keyOff{key: int64(binary.LittleEndian.Uint64(b[0:])), off: int64(binary.LittleEndian.Uint64(b[8:]))}
	r.ok = true
}

type mergeHeap []*runReader

func (h mergeHeap) Len() int { return len(h) }
func (h mergeHeap) Less(i, j int) bool {
	a, b := h[i].cur, h[j].cur
	if a.key != b.key {
		return a.key < b.key
	}
	if a.off != b.off {
		return a.off < b.off
	}
	return h[i].idx < h[j].idx
}
func (h mergeHeap) Swap(i, j int) { h[i], h[j] = h[j], h[i] }
func (h *mergeHeap) Push(x any)   { *h = append(*h, x.(*runReader)) }
func (h *mergeHeap) Pop() any {
	old := *h
	n := len(old)
	x := old[n-1]
	old[n-1] = nil
	*h = old[:n-1]
	return x
}

func (s *extSorter) discard() {
	for _, p := range s.runs {
		os.Remove(p)
	}
	s.runs = nil
	s.buf = nil
}

func sortPairs(p []keyOff) {
	sort.Slice(p, func(i, j int) bool {
		if p[i].key != p[j].key {
			return p[i].key < p[j].key
		}
		return p[i].off < p[j].off
	})
}
