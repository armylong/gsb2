package checklist

import (
	"container/heap"
	"fmt"
)

// source is a forward-only sorted stream of cells ordered by (Key, Seq).
type source interface {
	seekGE(key string) error
	next() (Cell, bool, error)
}

// scannedRow is one key resolved at a snapshot watermark.
type scannedRow struct {
	key    string
	winner Cell
	chain  []Cell // every version of the key visible to the merge (for proof)
}

// scanOptions controls one keyset scan.
type scanOptions struct {
	anchorSeq    uint64 // visibility watermark: cells with Seq <= anchor
	lower        string // inclusive lower key
	upper        string // exclusive upper key ("" = unbounded)
	skipKey      string // key to omit from output (the previous cursor key)
	limit        int    // max MATCHED rows returned
	includeVoid  bool
	collectChain bool
}

// scanRows merges all sources in key order and resolves each key to the newest
// cell at or below anchorSeq. It fetches limit+1 matching rows so callers can
// tell whether another page exists without a second probe.
func scanRows(sources []source, o scanOptions) ([]scannedRow, bool, error) {
	if o.limit <= 0 {
		o.limit = DefaultPageLimit
	}
	h := &cellHeap{}
	for _, src := range sources {
		if err := src.seekGE(o.lower); err != nil {
			return nil, false, err
		}
		c, ok, err := src.next()
		if err != nil {
			return nil, false, err
		}
		if !ok {
			continue
		}
		if o.upper != "" && c.Key >= o.upper {
			continue
		}
		hc := &heapCursor{src: src, cell: c}
		heap.Push(h, hc)
	}

	var rows []scannedRow
	matched := 0
	for h.Len() > 0 {
		top := heap.Pop(h).(*heapCursor)
		minKey := top.cell.Key
		if o.upper != "" && minKey >= o.upper {
			break
		}
		// Drain every cell of minKey from every source. A source may carry
		// several versions of the same key (memtable chain / merged segment).
		var chain []Cell
		for {
			chain = append(chain, top.cell)
			c, ok, err := top.src.next()
			if err != nil {
				return nil, false, err
			}
			if ok && (o.upper == "" || c.Key < o.upper) {
				top.cell = c
				heap.Push(h, top)
			}
			if h.Len() == 0 || (*h)[0].cell.Key != minKey {
				break
			}
			top = heap.Pop(h).(*heapCursor)
		}

		winner := visibleCell(chain, o.anchorSeq)
		if winner == nil {
			continue
		}
		if minKey == o.skipKey {
			continue
		}
		if !o.includeVoid && winner.isVoid() {
			continue
		}
		row := scannedRow{key: minKey, winner: *winner}
		if o.collectChain {
			row.chain = append([]Cell(nil), chain...)
		}
		rows = append(rows, row)
		matched++
		if matched > o.limit {
			// We fetched one extra row to know there is more. Drop it.
			rows = rows[:o.limit]
			return rows, false, nil
		}
	}
	return rows, true, nil
}

// visibleCell returns the newest chain cell at or below anchor.
func visibleCell(chain []Cell, anchor uint64) *Cell {
	var best *Cell
	for i := range chain {
		c := &chain[i]
		if c.Seq <= anchor && (best == nil || c.Seq > best.Seq) {
			best = c
		}
	}
	return best
}

// cellHeap orders cursors by current key; ties are arbitrary because the drain
// groups equal keys.
type heapCursor struct {
	src  source
	cell Cell
	idx  int
}

type cellHeap []*heapCursor

func (h cellHeap) Len() int { return len(h) }
func (h cellHeap) Less(i, j int) bool {
	if h[i].cell.Key != h[j].cell.Key {
		return h[i].cell.Key < h[j].cell.Key
	}
	return h[i].cell.Seq < h[j].cell.Seq
}
func (h cellHeap) Swap(i, j int) {
	h[i], h[j] = h[j], h[i]
	h[i].idx = i
	h[j].idx = j
}
func (h *cellHeap) Push(x any) {
	c := x.(*heapCursor)
	c.idx = len(*h)
	*h = append(*h, c)
}
func (h *cellHeap) Pop() any {
	old := *h
	n := len(old)
	c := old[n-1]
	old[n-1] = nil
	*h = old[:n-1]
	return c
}

// buildSources assembles the read sources for the current view. The caller
// must hold Store.viewMu at least RLock for the duration of the scan.
func (s *Store) buildSourcesLocked() []source {
	srcs := make([]source, 0, len(s.segs)+1)
	srcs = append(srcs, s.mem.source())
	for _, seg := range s.segs {
		srcs = append(srcs, seg.source())
	}
	return srcs
}

func cellToView(c Cell) FrameView {
	v := FrameView{
		Key:          mustParseKey(c.Key),
		BornSeq:      c.BornSeq,
		VoidReason:   c.Reason,
		StatusWinner: Ref{Seq: c.StatusSeq, Group: c.StatusGrp, RequestID: c.StatusReq},
		FocusWinner:  Ref{Seq: c.FocusSeq, Group: c.FocusGrp, RequestID: c.FocusReq},
	}
	if c.isVoid() {
		v.Status = StatusVoid
	} else {
		v.Status = StatusActive
	}
	if c.hasFocus() {
		v.Focus = Focus{Score: c.Focus, State: FocusState(c.FState), Note: c.FNote}
	}
	return v
}

func mustParseKey(canonical string) FrameKey {
	k, err := ParseCanonical(canonical)
	if err != nil {
		panic(fmt.Sprintf("checklist: stored canonical key unparseable: %v", err))
	}
	return k
}
