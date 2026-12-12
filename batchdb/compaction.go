package batchdb

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

// retainIter filters an internal-key-ordered stream down to versions that must
// survive compaction.
//
// For each user key the stream arrives newest first. A snapshot with sequence
// S sees the newest version whose sequence is <= S, so the only versions an
// open snapshot can ever see are "floors": for each open snapshot, the first
// version at or below its sequence. Together with the newest version (which
// every future snapshot sees) those floors must be kept; every other older
// version is unreachable and is dropped.
type retainIter struct {
	src   iterator
	snaps []uint64 // open snapshot sequences, ascending
	ok    bool
	cur   []byte // user key of the current group
	prev  uint64 // sequence of the previous (newer) version in this group
}

func newRetainIter(src iterator, snaps []uint64) *retainIter {
	sort.Slice(snaps, func(i, j int) bool { return snaps[i] < snaps[j] })
	return &retainIter{src: src, snaps: snaps}
}

func (r *retainIter) First() {
	r.src.First()
	r.cur = nil
	r.advance()
}

// floorNeeded reports whether a version with sequence seq is the version some
// open snapshot sees, given that the next newer version of the same key has
// sequence prev. That is exactly: some snapshot S satisfies seq <= S < prev.
func (r *retainIter) floorNeeded(seq, prev uint64) bool {
	for _, s := range r.snaps {
		if s >= prev {
			return false
		}
		if s >= seq {
			return true
		}
	}
	return false
}

// advance yields the next version that must survive. It carries the previous
// newer version's sequence in r.prev so floors across a group are evaluated
// against the real predecessor, not a reset sentinel.
func (r *retainIter) advance() {
	for r.src.Valid() {
		uk, seq := splitInternalKey(r.src.Key())
		if r.cur == nil || !bytesEqual(uk, r.cur) {
			// New user key: its newest version is always kept.
			r.cur = append(r.cur[:0], uk...)
			r.prev = seq
			r.ok = true
			return
		}
		keep := r.floorNeeded(seq, r.prev)
		r.prev = seq
		if keep {
			r.ok = true
			return
		}
		r.src.Next()
	}
	r.ok = false
}

func (r *retainIter) SeekGE(key []byte) {
	r.src.SeekGE(key)
	r.cur = nil
	r.advance()
}
func (r *retainIter) Valid() bool   { return r.ok }
func (r *retainIter) Key() []byte   { return r.src.Key() }
func (r *retainIter) Value() []byte { return r.src.Value() }
func (r *retainIter) Next() {
	r.src.Next()
	r.advance()
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// compactOne performs at most one compaction step and reports whether it did
// anything. Level 0 is merged with all of level 1 when it reaches the trigger;
// deeper levels are compacted whole when they exceed their size target.
func (db *DB) compactOne(ctx context.Context) (bool, error) {
	db.mu.Lock()
	if db.closed {
		db.mu.Unlock()
		return false, ErrClosed
	}
	nv := db.ver.clone()
	trigger := db.opts.L0CompactTrigger
	l1 := db.opts.L1Bytes
	target := db.opts.TableTargetBytes
	snaps := db.openSnapshotSeqsLocked()
	db.mu.Unlock()

	var from, to int
	var inputs []*table
	switch {
	case len(nv.levels) > 0 && len(nv.levels[0]) >= trigger:
		from, to = 0, 1
		inputs = append(inputs, nv.levels[0]...)
		if len(nv.levels) > 1 {
			inputs = append(inputs, nv.levels[1]...)
		}
	default:
		found := false
		for level := 1; level < len(nv.levels); level++ {
			limit := l1
			for i := 1; i < level; i++ {
				limit *= 10
			}
			if nv.sizeOf(level) > limit && len(nv.levels[level]) > 0 {
				from, to = level, level+1
				inputs = append(inputs, nv.levels[level]...)
				if to < len(nv.levels) {
					inputs = append(inputs, nv.levels[to]...)
				}
				found = true
				break
			}
		}
		if !found {
			return false, nil
		}
	}
	if len(inputs) == 0 {
		return false, nil
	}

	outputs, err := db.runCompaction(ctx, inputs, target, snaps)
	if err != nil {
		return false, err
	}

	db.mu.Lock()
	defer db.mu.Unlock()
	if db.closed {
		removeTables(outputs)
		return false, ErrClosed
	}
	// Re-clone from the current version. Flush and compaction are serialised,
	// so the inputs are still exactly the tables of these two levels.
	nv = db.ver.clone()
	for len(nv.levels) <= to {
		nv.levels = append(nv.levels, nil)
	}
	keptFrom := make([]*table, 0, len(nv.levels[from]))
	for _, t := range nv.levels[from] {
		if !containsTable(inputs, t) {
			keptFrom = append(keptFrom, t)
		}
	}
	keptTo := make([]*table, 0, len(nv.levels[to]))
	for _, t := range nv.levels[to] {
		if !containsTable(inputs, t) {
			keptTo = append(keptTo, t)
		}
	}
	nv.levels[from] = keptFrom
	merged := make([]*table, 0, len(outputs)+len(keptTo))
	if from == 0 {
		// Level 0 is searched newest first.
		merged = append(merged, outputs...)
		merged = append(merged, keptTo...)
	} else {
		merged = append(merged, keptTo...)
		merged = append(merged, outputs...)
	}
	nv.levels[to] = merged
	if err := db.installLocked(nv); err != nil {
		removeTables(outputs)
		return false, err
	}
	db.comps++
	return true, nil
}

// openSnapshotSeqsLocked returns the sequence of every open snapshot,
// deduplicated and sorted ascending. The caller holds db.mu.
func (db *DB) openSnapshotSeqsLocked() []uint64 {
	if len(db.snapBase) == 0 {
		return nil
	}
	out := make([]uint64, 0, len(db.snapBase))
	for base := range db.snapBase {
		out = append(out, base<<seqShift|seqAll)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func removeTables(ts []*table) {
	for _, t := range ts {
		t.file.Close()
		os.Remove(t.path)
	}
}

func containsTable(list []*table, t *table) bool {
	for _, x := range list {
		if x == t {
			return true
		}
	}
	return false
}

// runCompaction merges inputs, retaining every version an open snapshot can
// reach. Every output is fsynced and renamed into place before it is returned;
// on error or abort all partial outputs are removed and nothing else changes.
func (db *DB) runCompaction(ctx context.Context, inputs []*table, target int64, snaps []uint64) ([]*table, error) {
	iters := make([]iterator, len(inputs))
	for i, t := range inputs {
		iters[i] = t.newIter()
	}
	src := newRetainIter(newMergeIter(iters), snaps)
	src.First()

	var outputs []*table
	for src.Valid() {
		if err := ctx.Err(); err != nil {
			removeTables(outputs)
			return nil, ErrAborted
		}
		tmp := tempTableName(db.dir)
		f, err := os.OpenFile(tmp, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
		if err != nil {
			removeTables(outputs)
			return nil, err
		}
		tw := newTableWriter(f, db.opts.BlockBytes)
		var n int64
		for src.Valid() {
			if err := tw.add(src.Key(), src.Value()); err != nil {
				f.Close()
				os.Remove(tmp)
				removeTables(outputs)
				return nil, err
			}
			n += int64(len(src.Key()) + len(src.Value()))
			src.Next()
			if n >= target {
				break
			}
		}
		_, entries, err := tw.finish()
		if err != nil {
			os.Remove(tmp)
			removeTables(outputs)
			return nil, err
		}
		if err := ctx.Err(); err != nil {
			os.Remove(tmp)
			removeTables(outputs)
			return nil, ErrAborted
		}
		db.mu.Lock()
		if db.closed {
			db.mu.Unlock()
			os.Remove(tmp)
			removeTables(outputs)
			return nil, ErrClosed
		}
		name := fmt.Sprintf("%06d.sst", db.fileNo)
		db.fileNo++
		final := filepath.Join(db.dir, name)
		if err := os.Rename(tmp, final); err != nil {
			db.mu.Unlock()
			os.Remove(tmp)
			removeTables(outputs)
			return nil, err
		}
		if err := syncDir(db.dir); err != nil {
			db.mu.Unlock()
			os.Remove(final)
			removeTables(outputs)
			return nil, err
		}
		db.mu.Unlock()

		t, err := openTable(final, db.cache)
		if err != nil {
			os.Remove(final)
			removeTables(outputs)
			return nil, err
		}
		t.entries = entries
		t.minSeq, t.maxSeq = tableSeqRange(t)
		outputs = append(outputs, t)
	}
	return outputs, nil
}

// tableSeqRange scans a freshly written table for its sequence extremes.
func tableSeqRange(t *table) (uint64, uint64) {
	it := t.newIter()
	minSeq, maxSeq := ^uint64(0), uint64(0)
	for it.First(); it.Valid(); it.Next() {
		s := seqOf(it.Key())
		if s < minSeq {
			minSeq = s
		}
		if s > maxSeq {
			maxSeq = s
		}
	}
	if minSeq == ^uint64(0) {
		return 0, 0
	}
	return minSeq, maxSeq
}

// Compact runs a maintenance pass. Cancelling ctx aborts the pass; an aborted
// pass leaves the current version untouched and removes only its own
// temporary files, so open reports never lose samples.
func (db *DB) Compact(ctx context.Context) error {
	db.maint.Lock()
	defer db.maint.Unlock()
	for {
		if err := ctx.Err(); err != nil {
			return ErrAborted
		}
		did, err := db.compactOne(ctx)
		if err != nil {
			return err
		}
		if !did {
			return nil
		}
	}
}
