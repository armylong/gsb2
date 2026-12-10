package store

import "fmt"

// LatestSeq returns the highest fully applied commit sequence.
func (s *Store) LatestSeq() uint64 { return s.appliedSeq.Load() }

// BalanceAt returns the balance of loc as of sequence seq. A sequence of 0
// means "before any transaction" and yields 0 for every location.
func (s *Store) BalanceAt(seq uint64, loc string) (int64, error) {
	if seq > s.appliedSeq.Load() {
		return 0, fmt.Errorf("%w: requested %d, latest %d", ErrSequenceOutOfRange, seq, s.appliedSeq.Load())
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	ls := s.locs[loc]
	if ls == nil {
		return 0, nil
	}
	return balanceAtChain(ls.versions, seq), nil
}

// ExportAt returns the full inventory at sequence seq: one balance per
// location that had a visible version at or before seq.
func (s *Store) ExportAt(seq uint64) (map[string]int64, error) {
	if seq > s.appliedSeq.Load() {
		return nil, fmt.Errorf("%w: requested %d, latest %d", ErrSequenceOutOfRange, seq, s.appliedSeq.Load())
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]int64, len(s.locs))
	for id, ls := range s.locs {
		if bal, ok := balanceAtChainOK(ls.versions, seq); ok {
			out[id] = bal
		}
	}
	return out, nil
}

// ExportSnapshot returns the full inventory of a pinned snapshot view.
func (s *Store) ExportSnapshot(snapshotID uint64) (map[string]int64, *Snapshot, error) {
	sn, err := s.GetSnapshot(snapshotID)
	if err != nil {
		return nil, nil, err
	}
	bal, err := s.ExportAt(sn.Seq)
	if err != nil {
		return nil, sn, err
	}
	return bal, sn, nil
}

// BalanceSnapshot returns one location's balance inside a pinned snapshot
// view. Because both this and ExportSnapshot resolve the same pinned sequence
// and the same version chains, full-table and point queries always agree.
func (s *Store) BalanceSnapshot(snapshotID uint64, loc string) (int64, *Snapshot, error) {
	sn, err := s.GetSnapshot(snapshotID)
	if err != nil {
		return 0, nil, err
	}
	bal, err := s.BalanceAt(sn.Seq, loc)
	if err != nil {
		return 0, sn, err
	}
	return bal, sn, nil
}

// GetTxn returns the committed record for a business id. It is used by
// clients and acceptance tooling to confirm exactly-once application.
func (s *Store) GetTxn(businessID string) (*Record, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rec, ok := s.committed[businessID]
	return rec, ok
}

// CommittedCount returns the number of distinct committed business
// transactions (including recovered ones).
func (s *Store) CommittedCount() uint64 { return s.committedCount.Load() }

// Stats returns a snapshot of engine statistics.
func (s *Store) Stats() Stats {
	s.mu.RLock()
	locs := len(s.locs)
	snaps := len(s.snaps)
	s.mu.RUnlock()
	return Stats{
		CommittedTxns:     s.committedCount.Load(),
		AppliedSeq:        s.appliedSeq.Load(),
		Locations:         locs,
		ActiveSnapshots:   snaps,
		Compactions:       s.compactions.Load(),
		LastCheckpointSeq: s.lastCheckpoint.Load(),
		WALBytes:          s.wal.WALBytes(),
		CheckpointBytes:   s.checkpointBytes.Load(),
		Fatal:             s.fatal.Load(),
	}
}

// balanceAtChain returns the balance at seq; a chain with no version <= seq
// yields 0.
func balanceAtChain(vs []Version, seq uint64) int64 {
	b, _ := balanceAtChainOK(vs, seq)
	return b
}

// balanceAtChainOK locates the last version with Seq <= seq.
func balanceAtChainOK(vs []Version, seq uint64) (int64, bool) {
	lo, hi := 0, len(vs)
	for lo < hi {
		mid := (lo + hi) / 2
		if vs[mid].Seq <= seq {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if lo == 0 {
		return 0, false
	}
	return vs[lo-1].Bal, true
}

// upperBoundSeq returns the number of leading versions with Seq <= seq.
func upperBoundSeq(vs []Version, seq uint64) int {
	lo, hi := 0, len(vs)
	for lo < hi {
		mid := (lo + hi) / 2
		if vs[mid].Seq <= seq {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	return lo
}
