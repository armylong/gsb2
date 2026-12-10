package store

import (
	"os"
	"path/filepath"
)

// loadCheckpoint reads and validates checkpoint.bin. A missing file is not an
// error (fresh store).
func loadCheckpoint(dir string) (*CheckpointData, int64, error) {
	raw, err := os.ReadFile(filepath.Join(dir, "checkpoint.bin"))
	if os.IsNotExist(err) {
		return nil, 0, nil
	}
	if err != nil {
		return nil, 0, err
	}
	cp, err := decodeCheckpoint(raw)
	if err != nil {
		return nil, 0, err
	}
	return cp, int64(len(raw)), nil
}

// compactLoop services coalesced compaction requests from the commit loop.
func (s *Store) compactLoop() {
	defer s.wg.Done()
	for {
		select {
		case <-s.closeCh:
			return
		case <-s.compactCh:
			s.compactOnce()
		}
	}
}

// CompactNow runs one compaction synchronously. Tests and the admin HTTP
// endpoint use it to make "background 整理" deterministic.
func (s *Store) CompactNow() error {
	return s.compactOnce()
}

// compactOnce builds a snapshot-aware checkpoint at the current sequence and
// reclaims WAL segments fully covered by it.
//
// Garbage collection rule with oldest pinned snapshot at H (the minimum
// sequence among active leases): for each location keep the newest version
// with seq <= H (the base that reproduces the oldest view) plus every version
// with seq > H. Versions older than that base are unreachable from any active
// snapshot. With no active snapshot H = C and only the latest balance per
// location is retained.
func (s *Store) compactOnce() error {
	s.compactMu.Lock()
	defer s.compactMu.Unlock()

	C := s.appliedSeq.Load()
	if C == 0 {
		return nil
	}

	s.mu.RLock()
	H := C
	haveSnap := false
	for _, sn := range s.snaps {
		if !haveSnap || sn.Seq < H {
			H = sn.Seq
			haveSnap = true
		}
	}
	cp := &CheckpointData{Seq: C, Horizon: H, Locs: make([]CheckpointLoc, 0, len(s.locs))}
	ids := make([]string, 0, len(s.locs))
	for id := range s.locs {
		ids = append(ids, id)
	}
	sortStrings(ids)
	for _, id := range ids {
		vs := s.locs[id].versions
		end := upperBoundSeq(vs, C) // consistent prefix at C even if writes advanced
		prefix := vs[:end]
		base := upperBoundSeq(prefix, H) - 1
		var retained []Version
		if base < 0 {
			retained = append([]Version(nil), prefix...)
		} else {
			retained = append([]Version(nil), prefix[base:]...)
		}
		cp.Locs = append(cp.Locs, CheckpointLoc{ID: id, Versions: retained})
	}
	// Complete committed index in sequence order. Records are immutable once
	// inserted, so copying the pointers under RLock is safe.
	cp.Txns = make([]*Record, 0, len(s.committed))
	for _, rec := range s.committed {
		if rec.Seq <= C {
			cp.Txns = append(cp.Txns, rec)
		}
	}
	sortRecordsBySeq(cp.Txns)
	s.mu.RUnlock()

	raw := encodeCheckpoint(cp)
	final := filepath.Join(s.cfg.Dir, "checkpoint.bin")
	tmp := filepath.Join(s.cfg.Dir, "checkpoint.bin.tmp")
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		s.log.Printf("compaction: write checkpoint: %v", err)
		return err
	}
	f, err := os.OpenFile(tmp, os.O_WRONLY, 0o644)
	if err != nil {
		s.log.Printf("compaction: open checkpoint tmp: %v", err)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		s.log.Printf("compaction: sync checkpoint: %v", err)
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, final); err != nil {
		s.log.Printf("compaction: rename checkpoint: %v", err)
		return err
	}
	if err := syncDir(s.cfg.Dir); err != nil {
		s.log.Printf("compaction: sync dir: %v", err)
		return err
	}
	s.checkpointBytes.Store(int64(len(raw)))
	s.lastCheckpoint.Store(C)
	n := s.compactions.Add(1)

	// Rotate the WAL so segments covering only sequences <= C become closed
	// and reclaimable. Records newer than C remain in the spanning segment
	// and are replayed after the checkpoint on recovery.
	if err := s.wal.Rotate(); err != nil {
		s.log.Printf("compaction: rotate WAL: %v", err)
		return err
	}
	removed, reclaimed, err := s.wal.ReclaimBefore(C)
	if err != nil {
		s.log.Printf("compaction: reclaim WAL: %v", err)
		return err
	}
	s.lastCompactCnt.Store(s.committedCount.Load())
	s.log.Printf("compaction #%d at seq=%d horizon=%d: checkpoint=%d bytes, wal segments removed=%v reclaimed=%d bytes, segments left=%d",
		n, C, H, len(raw), removed, reclaimed, s.wal.SegmentCount())
	return nil
}

func sortStrings(xs []string) {
	for i := 1; i < len(xs); i++ {
		for j := i; j > 0 && xs[j-1] > xs[j]; j-- {
			xs[j-1], xs[j] = xs[j], xs[j-1]
		}
	}
}

func sortRecordsBySeq(xs []*Record) {
	for i := 1; i < len(xs); i++ {
		for j := i; j > 0 && xs[j-1].Seq > xs[j].Seq; j-- {
			xs[j-1], xs[j] = xs[j], xs[j-1]
		}
	}
}
