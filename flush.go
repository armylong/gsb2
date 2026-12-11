package relib

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"

	"relib/internal/codes"
	"relib/internal/manifest"
	"relib/internal/memtable"
	"relib/internal/sstable"
	"relib/internal/wal"
)

func (s *Store) persistManifestLocked() error {
	return s.man.Save(filepath.Join(s.dir, manifestName))
}

// Flush forces the active memtable into a new SSTable and checkpoints the WAL.
func (s *Store) Flush() error {
	s.flushMu.Lock()
	defer s.flushMu.Unlock()

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return ErrClosed
	}
	old := s.mem
	if old.Count() == 0 {
		// No table to write, but still checkpoint the WAL up to the durable
		// high-water so staging frames of finished txns do not accumulate.
		active := make(map[uint64]struct{}, len(s.txns))
		for id := range s.txns {
			active[id] = struct{}{}
		}
		err := s.checkpointWALLocked(s.man.LastFlushSeq, active)
		s.mu.Unlock()
		return err
	}
	id := s.nextTable
	s.nextTable++
	flushSeq := s.man.NextSeq - 1
	s.mem = memtable.New() // swap: existing iterators keep the old table alive
	// Durability ordering: make every frame that is about to be checkpointed
	// stable BEFORE any manifest can reference the new table, otherwise a
	// crash could leave a manifest pointing at data whose WAL was lost.
	if err := s.wal.Sync(); err != nil {
		s.mu.Unlock()
		return err
	}
	s.mu.Unlock()

	// Write the new table outside the main lock.
	fileName := tableFileName(id)
	path := filepath.Join(s.dir, fileName)
	w, err := sstable.NewWriter(path, id)
	if err != nil {
		return err
	}
	it := old.NewIterator()
	minSeq, maxSeq := ^uint64(0), uint64(0)
	for {
		k, v, ok := it.Next()
		if !ok {
			break
		}
		if err := w.Add(k, v); err != nil {
			return err
		}
		_, sq, _ := codes.DecodeInternalKey(k)
		if sq < minSeq {
			minSeq = sq
		}
		if sq > maxSeq {
			maxSeq = sq
		}
	}
	if err := w.Close(); err != nil {
		return err
	}
	if minSeq == ^uint64(0) {
		minSeq = 0
	}

	// Re-open under the shared cache and install it under the lock.
	rd, err := sstable.Open(path, id, s.cache)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.tables = append(s.tables, rd)
	sort.Slice(s.tables, func(i, j int) bool { return s.tables[i].ID() < s.tables[j].ID() })
	s.man.Tables = append(s.man.Tables, manifest.Table{ID: id, File: fileName, MinSeq: minSeq, MaxSeq: maxSeq})
	s.man.LastFlushSeq = flushSeq
	// Manifest first (so a crash still finds the table)...
	if err := s.man.Save(filepath.Join(s.dir, manifestName)); err != nil {
		s.mu.Unlock()
		return err
	}
	// ...then checkpoint the WAL. The threshold (not a frame snapshot taken
	// before the table was written) guarantees frames committed during the
	// unlocked table-writing phase are never dropped.
	active := make(map[uint64]struct{}, len(s.txns))
	for id := range s.txns {
		active[id] = struct{}{}
	}
	if err := s.checkpointWALLocked(flushSeq, active); err != nil {
		s.mu.Unlock()
		return err
	}
	s.mu.Unlock()
	return nil
}

// FlushAsync is used for threshold-triggered background flushes.
func (s *Store) FlushAsync() {
	if err := s.Flush(); err != nil && !errors.Is(err, ErrClosed) {
		_ = err
	}
}

// checkpointWALLocked rewrites the WAL. Frames at or below flushSeq are
// durable in the just-written SSTable (Put frames are dropped; commit markers
// are retained as sequence high-water records). Frames above flushSeq belong
// to commits that landed while the table was being written and are always
// kept, as are sequence-zero staging frames of still-active transactions.
func (s *Store) checkpointWALLocked(flushSeq uint64, activeTxns map[uint64]struct{}) error {
	rd, err := wal.NewReader(filepath.Join(s.dir, walName))
	if err != nil {
		return err
	}
	var keep []wal.Frame
	for {
		fr, err := rd.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if te, ok := wal.IsTorn(err); ok {
			// Checkpoint only runs on a healthy, synced WAL.
			_ = te
			break
		}
		if err != nil {
			rd.Close()
			return err
		}
		switch fr.Type {
		case wal.TypeBegin, wal.TypeAbort:
			// Informational only; recovery keys off Put + Commit frames.
			continue
		case wal.TypePut:
			if fr.Seq == 0 {
				// Staging frame: retain exactly while its transaction is still
				// in flight, regardless of the flush watermark.
				if _, alive := activeTxns[fr.TxnID]; !alive {
					continue
				}
				break
			}
			if fr.Seq <= flushSeq {
				continue // authoritative frame already durable in an SSTable
			}
		case wal.TypeCommit:
			// Always keep: commit markers anchor the recovered NextSeq.
		}
		keep = append(keep, *fr)
	}
	rd.Close()
	if err := wal.Rewrite(filepath.Join(s.dir, walName), keep); err != nil {
		return err
	}
	// Rewrite replaces the file via rename; the old writer still points at the
	// unlinked inode, so every later Append would be lost. Reopen it.
	if err := s.wal.Close(); err != nil {
		return err
	}
	nw, err := wal.Open(filepath.Join(s.dir, walName))
	if err != nil {
		return err
	}
	s.wal = nw
	return nil
}

// ---------- garbage collection ----------

// GCWatermark returns the oldest sequence any live reader or valid snapshot
// still needs. Versions strictly older than it have no referencing view.
func (s *Store) GCWatermark() uint64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.gcWatermarkLocked()
}

func (s *Store) gcWatermarkLocked() uint64 {
	wm := s.man.NextSeq - 1
	for _, sp := range s.man.Snapshots {
		if sp.InvalidAt == 0 && sp.Seq < wm {
			wm = sp.Seq
		}
	}
	for _, rs := range s.readers {
		if rs.seq < wm {
			wm = rs.seq
		}
	}
	return wm
}

// GCResult reports one garbage collection pass.
type GCResult struct {
	Watermark       uint64
	VersionsRemoved int64
	BytesReclaimed  int64
	TablesBefore    int
	TablesAfter     int
}

// CollectGarbage compacts all SSTables into one, dropping superseded versions
// while keeping the newest version of every entry (the value needed by every
// live reader once older views are gone). Long-open readers and valid
// snapshots pin the watermark above their own sequence.
func (s *Store) CollectGarbage() (GCResult, error) {
	s.flushMu.Lock()
	defer s.flushMu.Unlock()

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return GCResult{}, ErrClosed
	}
	if s.mem.Count() > 0 {
		s.mu.Unlock()
		if err := s.Flush(); err != nil {
			return GCResult{}, err
		}
		s.mu.Lock()
	}
	wm := s.gcWatermarkLocked()
	oldTables := append([]*sstable.Reader(nil), s.tables...)
	oldFiles := append([]manifest.Table(nil), s.man.Tables...)
	cache := s.cache
	now := s.opts.NowUnix
	s.mu.Unlock()

	if len(oldTables) == 0 {
		return GCResult{Watermark: wm}, nil
	}

	newID := s.allocTableID()
	outPath := filepath.Join(s.dir, tableFileName(newID))
	ow, err := sstable.NewWriter(outPath, newID)
	if err != nil {
		return GCResult{}, err
	}
	var iters []sourceIter
	for _, t := range oldTables {
		ti, err := t.Iterator()
		if err != nil {
			return GCResult{}, err
		}
		iters = append(iters, &tableSource{it: ti})
	}
	mi := newMergeIter(iters)
	var (
		removed  int64
		kept     int64
		lastUser []byte
		minSeq   = ^uint64(0)
		maxSeq   uint64
	)
	// Retention rule (merge visits newest versions first per key):
	//   - the newest version of every entry is always kept (the live value,
	//     including a live tombstone);
	//   - any older version with seq >= watermark is kept because a pinned
	//     reader may need exactly it;
	//   - the first sub-watermark version of a key is also kept: it is the
	//     newest record still visible to the oldest reader (preserving
	//     tombstones that revoke an entry for that reader);
	//   - every further sub-watermark version is unreferenced and reclaimed.
	subWatermarkKept := false
	for mi.next() {
		ik, val := mi.key, mi.value
		up := codes.UserPrefix(ik)
		_, seq, _ := codes.DecodeInternalKey(ik)
		same := lastUser != nil && string(up) == string(lastUser)
		if !same {
			subWatermarkKept = false
		}
		if same && seq < wm {
			if subWatermarkKept {
				removed++
				continue
			}
			subWatermarkKept = true
		}
		if err := ow.Add(ik, val); err != nil {
			return GCResult{}, err
		}
		kept++
		if !same {
			lastUser = append(lastUser[:0], up...)
		}
		if seq < minSeq {
			minSeq = seq
		}
		if seq > maxSeq {
			maxSeq = seq
		}
	}
	if mi.err != nil {
		return GCResult{}, mi.err
	}
	if kept == 0 {
		ow.Close()
		os.Remove(outPath)
		return GCResult{Watermark: wm, TablesBefore: len(oldTables)}, nil
	}
	if err := ow.Close(); err != nil {
		return GCResult{}, err
	}

	rd, err := sstable.Open(outPath, newID, cache)
	if err != nil {
		return GCResult{}, err
	}

	// Install the replacement atomically through the manifest.
	s.mu.Lock()
	for _, t := range oldTables {
		t.Close()
	}
	s.tables = []*sstable.Reader{rd}
	s.man.Tables = []manifest.Table{{ID: newID, File: tableFileName(newID), MinSeq: minSeq, MaxSeq: maxSeq}}
	ev := manifest.GCEvent{
		ID:              s.man.NextGC,
		AtUnix:          now(),
		Watermark:       wm,
		VersionsRemoved: removed,
	}
	s.man.NextGC++
	s.man.GCHistory = append(s.man.GCHistory, ev)
	if len(s.man.GCHistory) > maxGCHistory {
		s.man.GCHistory = s.man.GCHistory[len(s.man.GCHistory)-maxGCHistory:]
	}
	if err := s.wal.Append(wal.Frame{Type: wal.TypeGC, Seq: wm, Payload: encodeJSON(gcEventLog{Event: ev})}); err != nil {
		s.mu.Unlock()
		return GCResult{}, err
	}
	if err := s.man.Save(filepath.Join(s.dir, manifestName)); err != nil {
		s.mu.Unlock()
		return GCResult{}, err
	}
	s.mu.Unlock()

	var reclaimed int64
	for _, tf := range oldFiles {
		if info, err := os.Stat(filepath.Join(s.dir, tf.File)); err == nil {
			reclaimed += info.Size()
		}
		if err := os.Remove(filepath.Join(s.dir, tf.File)); err != nil && !os.IsNotExist(err) {
			return GCResult{}, err
		}
	}
	ev.BytesReclaimed = reclaimed
	return GCResult{
		Watermark:       wm,
		VersionsRemoved: removed,
		BytesReclaimed:  reclaimed,
		TablesBefore:    len(oldTables),
		TablesAfter:     1,
	}, nil
}

func (s *Store) allocTableID() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	id := s.nextTable
	s.nextTable++
	return id
}

// GCHistory returns the recorded garbage collection ledger.
func (s *Store) GCHistory() []manifest.GCEvent {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]manifest.GCEvent, len(s.man.GCHistory))
	copy(out, s.man.GCHistory)
	return out
}

// ---------- torn tail ----------

// TornTail reports the damaged WAL boundary discovered at Open, or nil.
func (s *Store) TornTail() *wal.TailError {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.lastTorn
}

// DiscardTornTail truncates the WAL at its last verified frame, keeping a
// .tail.bak copy of the removed bytes for forensics.
func (s *Store) DiscardTornTail() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.lastTorn == nil {
		return ErrNoTail
	}
	te := s.lastTorn
	walPath := filepath.Join(s.dir, walName)
	if err := s.wal.Close(); err != nil {
		return err
	}
	if te.GarbageBytes > 0 {
		garbage := make([]byte, te.GarbageBytes)
		f, err := os.Open(walPath)
		if err != nil {
			return err
		}
		_, err = f.ReadAt(garbage, te.BadOffset)
		f.Close()
		if err != nil {
			return err
		}
		if err := os.WriteFile(walPath+".tail.bak", garbage, filePerm); err != nil {
			return err
		}
	}
	if err := os.Truncate(walPath, te.LastGoodOffset); err != nil {
		return err
	}
	w, err := wal.Open(walPath)
	if err != nil {
		return err
	}
	s.wal = w
	s.lastTorn = nil
	return nil
}

// ---------- stats ----------

// Stats describes resource use for the resident-memory requirement.
type Stats struct {
	MemtableEntries int64
	MemtableBytes   int64
	Tables          int
	CacheHits       int64
	CacheMisses     int64
	CacheBytes      int64
	OpenReaders     int
	ActiveTxns      int
	NextSeq         uint64
}

// Stats returns a point-in-time resource snapshot.
func (s *Store) Stats() Stats {
	s.mu.RLock()
	defer s.mu.RUnlock()
	hits, misses, cb := s.cache.Stats()
	return Stats{
		MemtableEntries: s.mem.Count(),
		MemtableBytes:   s.mem.Bytes(),
		Tables:          len(s.tables),
		CacheHits:       hits,
		CacheMisses:     misses,
		CacheBytes:      cb,
		OpenReaders:     len(s.readers),
		ActiveTxns:      len(s.txns),
		NextSeq:         s.man.NextSeq,
	}
}

func tableFileName(id uint64) string { return fmt.Sprintf("%010d.sst", id) }
