package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

// snapshotsFile is the persisted snapshot lease registry. Snapshot ids and
// their pinned sequences survive process restart: an old inventory view held
// by a reader before a restart remains queryable afterwards and continues to
// pin version history during compaction.
const snapshotsFile = "snapshots.json"

type snapshotRegistry struct {
	NextID    uint64     `json:"next_id"`
	Snapshots []Snapshot `json:"snapshots"`
}

func (s *Store) loadSnapshots() error {
	raw, err := os.ReadFile(filepath.Join(s.cfg.Dir, snapshotsFile))
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	var reg snapshotRegistry
	if err := json.Unmarshal(raw, &reg); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// registry.NextID is the next id that will be allocated; track the
	// highest allocated id so OpenSnapshot's ++ yields exactly NextID.
	s.nextSnapID = reg.NextID - 1
	for _, sn := range reg.Snapshots {
		cp := sn
		s.snaps[sn.ID] = &cp
		if sn.ID > s.nextSnapID {
			s.nextSnapID = sn.ID
		}
	}
	if reg.NextID == 0 && len(reg.Snapshots) == 0 {
		s.nextSnapID = 0
	}
	return nil
}

// persistSnapshots atomically rewrites the registry. Callers must not hold
// s.mu (the method takes a read lock to copy the registry).
func (s *Store) persistSnapshots() error {
	s.mu.RLock()
	reg := snapshotRegistry{NextID: s.nextSnapID + 1}
	for _, sn := range s.snaps {
		reg.Snapshots = append(reg.Snapshots, *sn)
	}
	s.mu.RUnlock()
	// Stable order for reproducible files.
	sortSnapshots(reg.Snapshots)

	raw, err := json.MarshalIndent(reg, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(s.cfg.Dir, snapshotsFile+".tmp")
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	f, err := os.OpenFile(tmp, os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	final := filepath.Join(s.cfg.Dir, snapshotsFile)
	if err := os.Rename(tmp, final); err != nil {
		return err
	}
	return syncDir(s.cfg.Dir)
}

func sortSnapshots(xs []Snapshot) {
	for i := 1; i < len(xs); i++ {
		for j := i; j > 0 && xs[j-1].ID > xs[j].ID; j-- {
			xs[j-1], xs[j] = xs[j], xs[j-1]
		}
	}
}

// OpenSnapshot pins a view at the current committed sequence. The lease is
// persisted immediately so it survives a crash/restart.
func (s *Store) OpenSnapshot(label string) (*Snapshot, error) {
	if s.isClosed() {
		return nil, ErrClosed
	}
	seq := s.appliedSeq.Load()
	s.mu.Lock()
	s.nextSnapID++
	sn := &Snapshot{
		ID:       s.nextSnapID,
		Seq:      seq,
		Label:    label,
		OpenedAt: time.Now(),
	}
	s.snaps[sn.ID] = sn
	s.mu.Unlock()
	if err := s.persistSnapshots(); err != nil {
		// Persistence failure means the pin may not survive restart; drop it.
		s.mu.Lock()
		delete(s.snaps, sn.ID)
		s.mu.Unlock()
		return nil, err
	}
	cp := *sn
	return &cp, nil
}

// GetSnapshot returns a copy of the lease.
func (s *Store) GetSnapshot(id uint64) (*Snapshot, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	sn, ok := s.snaps[id]
	if !ok {
		return nil, ErrSnapshotNotFound
	}
	cp := *sn
	return &cp, nil
}

// CloseSnapshot releases a pinned view. Further compactions may garbage
// collect versions only visible to it.
func (s *Store) CloseSnapshot(id uint64) error {
	s.mu.Lock()
	if _, ok := s.snaps[id]; !ok {
		s.mu.Unlock()
		return ErrSnapshotNotFound
	}
	delete(s.snaps, id)
	s.mu.Unlock()
	return s.persistSnapshots()
}
