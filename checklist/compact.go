package checklist

import (
	"container/heap"
	"context"
	"math"
	"sort"
	"time"
)

// flushLocked writes the memtable's version chains into one sorted segment,
// publishes a new manifest and truncates the data WAL whose frames are now
// represented by segments. Caller holds s.mu.
func (s *Store) flushLocked() error {
	m := s.mem
	if m.count == 0 {
		return nil
	}
	s.nextSegID++
	id := s.nextSegID
	w, err := createSegmentWriter(s.dir, id)
	if err != nil {
		return err
	}
	src := m.source()
	if err := src.seekGE(""); err != nil {
		w.abort()
		return err
	}
	for {
		c, ok, err := src.next()
		if err != nil {
			w.abort()
			return err
		}
		if !ok {
			break
		}
		if err := w.add(c); err != nil {
			w.abort()
			return err
		}
	}
	meta, err := w.close()
	if err != nil {
		return err
	}
	seg, err := openSegment(s.dir, meta, s.cache)
	if err != nil {
		return err
	}

	s.viewMu.Lock()
	s.segs = append(s.segs, seg)
	s.mem = newMemTable()
	s.viewMu.Unlock()

	s.manifest.Format = 1
	s.manifest.CheckpointSeq = s.lastDataSeq.Load()
	s.manifest.Segments = append(s.manifest.Segments, meta)
	s.manifest.WrittenAt = time.Now()
	if err := s.publishManifestLocked(); err != nil {
		return err
	}
	if err := s.dataWal.truncateTo(0); err != nil {
		return err
	}
	s.flushes.Add(1)
	return nil
}

// Compact merges all segments and the memtable into fresh segments, dropping
// cell versions no retained version can observe. It reclaims segment files and
// resets the data WAL. It is the explicit space-reclamation entry point and is
// safe to call concurrently with readers; writes are serialized around it.
func (s *Store) Compact(ctx context.Context) (*CompactStats, error) {
	if err := s.checkOpen(); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.compMu.Lock()
	defer s.compMu.Unlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	start := time.Now()

	before := len(s.segs)
	var beforeBytes int64
	for _, seg := range s.segs {
		beforeBytes += seg.meta.Bytes
	}

	anchors := s.retentionAnchorsLocked()
	sort.Slice(anchors, func(i, j int) bool { return anchors[i] < anchors[j] })
	anchors = dedupUint64(anchors)

	srcs := make([]source, 0, len(s.segs)+1)
	srcs = append(srcs, s.mem.source())
	for _, seg := range s.segs {
		srcs = append(srcs, seg.source())
	}

	roller := &segmentRoller{dir: s.dir, nextID: &s.nextSegID, maxBytes: 64 << 20}
	var kept, dropped int64

	h := &cellHeap{}
	for _, src := range srcs {
		if err := src.seekGE(""); err != nil {
			roller.abortAll()
			return nil, err
		}
		c, ok, err := src.next()
		if err != nil {
			roller.abortAll()
			return nil, err
		}
		if ok {
			heap.Push(h, &heapCursor{src: src, cell: c})
		}
	}

	for h.Len() > 0 {
		top := heap.Pop(h).(*heapCursor)
		minKey := top.cell.Key
		var chain []Cell
		for {
			chain = append(chain, top.cell)
			c, ok, err := top.src.next()
			if err != nil {
				roller.abortAll()
				return nil, err
			}
			if ok {
				top.cell = c
				heap.Push(h, top)
			}
			if h.Len() == 0 || (*h)[0].cell.Key != minKey {
				break
			}
			top = heap.Pop(h).(*heapCursor)
		}

		retained := retainChain(chain, anchors, &kept, &dropped)
		for i := range retained {
			if err := roller.add(retained[i]); err != nil {
				roller.abortAll()
				return nil, err
			}
		}
	}
	if err := roller.close(); err != nil {
		return nil, err
	}

	newMetas := roller.metas
	newSegs := make([]*segment, 0, len(newMetas))
	for _, m := range newMetas {
		seg, err := openSegment(s.dir, m, s.cache)
		if err != nil {
			return nil, err
		}
		newSegs = append(newSegs, seg)
	}

	s.manifest = manifestData{
		Format:        1,
		CheckpointSeq: s.lastDataSeq.Load(),
		Segments:      newMetas,
		WrittenAt:     time.Now(),
	}
	if err := s.publishManifestLocked(); err != nil {
		return nil, err
	}

	oldSegs := s.segs
	s.viewMu.Lock()
	s.segs = newSegs
	s.mem = newMemTable()
	s.viewMu.Unlock()

	for _, seg := range oldSegs {
		s.cache.dropGeneration(seg.meta.ID)
		_ = seg.removeFile()
	}
	s.compactions.Add(1)

	var afterBytes int64
	for _, m := range newMetas {
		afterBytes += m.Bytes
	}
	walBefore := int64(0)
	if s.dataWal != nil {
		walBefore = s.dataWal.size()
	}
	if err := s.dataWal.truncateTo(0); err != nil {
		return nil, err
	}
	s.compactions.Add(1)

	return &CompactStats{
		SegmentsBefore:  before,
		SegmentsAfter:   len(newMetas),
		CellsKept:       kept,
		CellsDropped:    dropped,
		BytesReclaimed:  beforeBytes - afterBytes + walBefore,
		WALFilesRemoved: 0,
		DurationMS:      time.Since(start).Milliseconds(),
	}, nil
}

// retainChain applies the anchor-aware GC rule to one key's version chain.
// A cell at seq ci is needed iff some retained anchor a satisfies
// ci <= a < nextCellSeq (the cell is the visible state at that anchor).
func retainChain(chain []Cell, anchors []uint64, kept, dropped *int64) []Cell {
	sortCellsBySeq(chain)
	out := make([]Cell, 0, len(chain))
	for i := range chain {
		ci := chain[i].Seq
		next := uint64(math.MaxUint64)
		if i+1 < len(chain) {
			next = chain[i+1].Seq
		}
		idx := sort.Search(len(anchors), func(j int) bool { return anchors[j] >= ci })
		needed := idx < len(anchors) && anchors[idx] < next
		if needed {
			out = append(out, chain[i])
			*kept++
		} else {
			*dropped++
		}
	}
	return out
}

func dedupUint64(in []uint64) []uint64 {
	if len(in) == 0 {
		return in
	}
	out := in[:1]
	for _, v := range in[1:] {
		if v != out[len(out)-1] {
			out = append(out, v)
		}
	}
	return out
}

// segmentRoller writes compaction output, rolling at maxBytes.
type segmentRoller struct {
	dir      string
	nextID   *uint64
	maxBytes int64
	w        *segmentWriter
	metas    []segMeta
}

func (r *segmentRoller) rotate() error {
	*r.nextID++
	w, err := createSegmentWriter(r.dir, *r.nextID)
	if err != nil {
		return err
	}
	r.w = w
	return nil
}

func (r *segmentRoller) add(c Cell) error {
	if r.w == nil {
		if err := r.rotate(); err != nil {
			return err
		}
	}
	if err := r.w.add(c); err != nil {
		return err
	}
	if r.w.bytesWritten() >= r.maxBytes {
		return r.close()
	}
	return nil
}

func (r *segmentRoller) close() error {
	if r.w == nil {
		return nil
	}
	m, err := r.w.close()
	r.w = nil
	if err != nil {
		return err
	}
	r.metas = append(r.metas, m)
	return nil
}

func (r *segmentRoller) abortAll() {
	if r.w != nil {
		r.w.abort()
		r.w = nil
	}
}
