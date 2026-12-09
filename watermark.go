package docstore

import "sync"

// watermark tracks the oldest live snapshot sequence. Compaction may only
// discard history below it. Registration is lock-free relative to reads in
// the common case and fully serialized against background compaction.
type watermark struct {
	mu      sync.Mutex
	nextTok uint64
	active  map[uint64]uint64 // token -> snapshot seq
	cond    *sync.Cond
}

func newWatermark() *watermark {
	w := &watermark{active: make(map[uint64]uint64)}
	w.cond = &sync.Cond{L: &w.mu}
	return w
}

// acquire pins seq for the lifetime of a read snapshot.
func (w *watermark) acquire(seq uint64) uint64 {
	w.mu.Lock()
	tok := w.nextTok
	w.nextTok++
	w.active[tok] = seq
	w.mu.Unlock()
	return tok
}

func (w *watermark) release(tok uint64) {
	w.mu.Lock()
	delete(w.active, tok)
	if len(w.active) == 0 {
		w.cond.Broadcast()
	}
	w.mu.Unlock()
}

// oldest returns the minimum pinned seq, or currentSeq if no readers exist.
func (w *watermark) oldest(currentSeq uint64) uint64 {
	w.mu.Lock()
	oldest := currentSeq
	for _, s := range w.active {
		if s < oldest {
			oldest = s
		}
	}
	w.mu.Unlock()
	return oldest
}

// waitDrained blocks until no snapshot older than (or equal to) seq remains.
// Compaction calls it before deleting superseded on-disk files so a long range
// scan can never have its backing storage removed mid-iteration (in this
// design readers never touch disk, but the watermark also governs future
// retention and makes the guarantee explicit/testable).
func (w *watermark) waitDrained(seq uint64) {
	w.mu.Lock()
	for {
		any := false
		for _, s := range w.active {
			if s <= seq {
				any = true
				break
			}
		}
		if !any {
			w.mu.Unlock()
			return
		}
		w.cond.Wait()
	}
}

func (w *watermark) count() int {
	w.mu.Lock()
	n := len(w.active)
	w.mu.Unlock()
	return n
}
