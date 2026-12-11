package checklist

import (
	"fmt"
	"time"
)

// CreateVersion creates a durable read-only version pinned at the current
// committed data watermark. The returned handle stays valid until Close; the
// registry entry remains restorable afterwards unless evicted or deleted.
func (s *Store) CreateVersion() (*Version, error) {
	if err := s.checkOpen(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	s.regMu.Lock()
	if s.opts.MaxVersions > 0 {
		nonInvalid := 0
		for _, id := range s.versionOrder {
			if v := s.versions[id]; v != nil && v.State != VersionInvalid {
				nonInvalid++
			}
		}
		if nonInvalid >= s.opts.MaxVersions {
			if !s.evictOldestClosedLocked() {
				s.regMu.Unlock()
				return nil, fmt.Errorf("%w: %d versions retained", ErrVersionLimit, s.opts.MaxVersions)
			}
		}
	}
	s.versionCounter++
	id := fmt.Sprintf("V-%06d", s.versionCounter)
	now := time.Now()
	info := &VersionInfo{
		ID:        id,
		AnchorSeq: s.lastDataSeq.Load(),
		State:     VersionActive,
		CreatedAt: now,
		UpdatedAt: now,
	}
	s.versions[id] = info
	s.versionOrder = append(s.versionOrder, id)
	ev := versionEvent{Type: "open", ID: id, AnchorSeq: info.AnchorSeq, State: int(VersionActive), At: now}
	if err := s.appendLedgerEventLocked(ev); err != nil {
		s.regMu.Unlock()
		return nil, err
	}
	s.regMu.Unlock()

	if s.opts.CrashHook != nil {
		_ = s.opts.CrashHook(StageLedger)
	}
	return &Version{store: s, info: *info}, nil
}

// evictOldestClosedLocked marks the oldest closed version invalid under the
// retention limit. It returns false when no closed version can be evicted.
// Caller holds s.mu and s.regMu.Lock.
func (s *Store) evictOldestClosedLocked() bool {
	for _, id := range s.versionOrder {
		v := s.versions[id]
		if v == nil || v.State != VersionClosed {
			continue
		}
		reason := fmt.Sprintf("evicted by MaxVersions=%d retention limit", s.opts.MaxVersions)
		v.State = VersionInvalid
		v.Reason = reason
		v.UpdatedAt = time.Now()
		ev := versionEvent{Type: "invalidate", ID: id, AnchorSeq: v.AnchorSeq, State: int(VersionInvalid), Reason: reason, At: v.UpdatedAt}
		_ = s.appendLedgerEventLocked(ev)
		return true
	}
	return false
}

// RestoreVersion reopens a registered version after its handle was closed or
// after process restart. Invalid versions return ErrVersionInvalid with the
// explicit reason (eviction or recovery gap).
func (s *Store) RestoreVersion(id string) (*Version, error) {
	if err := s.checkOpen(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	s.regMu.Lock()
	v, ok := s.versions[id]
	if !ok {
		s.regMu.Unlock()
		return nil, fmt.Errorf("%w: unknown version %q", ErrVersionInvalid, id)
	}
	if v.State == VersionInvalid {
		reason := v.Reason
		s.regMu.Unlock()
		return nil, fmt.Errorf("%w: %s: %s", ErrVersionInvalid, id, reason)
	}
	now := time.Now()
	v.State = VersionActive
	v.Recovered = false
	v.UpdatedAt = now
	ev := versionEvent{Type: "restore", ID: id, AnchorSeq: v.AnchorSeq, State: int(VersionActive), At: now}
	if err := s.appendLedgerEventLocked(ev); err != nil {
		s.regMu.Unlock()
		return nil, err
	}
	info := *v
	s.regMu.Unlock()
	return &Version{store: s, info: info}, nil
}

// CloseVersion releases a version handle. The durable entry and its snapshot
// history remain available for RestoreVersion and cursor use.
func (s *Store) CloseVersion(id string) error {
	if err := s.checkOpen(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	s.regMu.Lock()
	v, ok := s.versions[id]
	if !ok {
		s.regMu.Unlock()
		return fmt.Errorf("%w: unknown version %q", ErrVersionInvalid, id)
	}
	if v.State == VersionInvalid {
		reason := v.Reason
		s.regMu.Unlock()
		return fmt.Errorf("%w: %s: %s", ErrVersionInvalid, id, reason)
	}
	if v.State == VersionClosed {
		s.regMu.Unlock()
		return nil
	}
	now := time.Now()
	v.State = VersionClosed
	v.UpdatedAt = now
	ev := versionEvent{Type: "close", ID: id, AnchorSeq: v.AnchorSeq, State: int(VersionClosed), At: now}
	if err := s.appendLedgerEventLocked(ev); err != nil {
		s.regMu.Unlock()
		return err
	}
	info := *v
	s.regMu.Unlock()
	_ = info
	return nil
}

// DeleteVersion explicitly invalidates a version and releases its retention
// anchor; its exclusive history becomes reclaimable at the next Compact.
func (s *Store) DeleteVersion(id, reason string) error {
	if err := s.checkOpen(); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	s.regMu.Lock()
	v, ok := s.versions[id]
	if !ok {
		s.regMu.Unlock()
		return fmt.Errorf("%w: unknown version %q", ErrVersionInvalid, id)
	}
	if reason == "" {
		reason = "deleted by caller"
	}
	now := time.Now()
	v.State = VersionInvalid
	v.Reason = reason
	v.UpdatedAt = now
	ev := versionEvent{Type: "invalidate", ID: id, AnchorSeq: v.AnchorSeq, State: int(VersionInvalid), Reason: reason, At: now}
	if err := s.appendLedgerEventLocked(ev); err != nil {
		s.regMu.Unlock()
		return err
	}
	s.regMu.Unlock()
	return nil
}

// ListVersions returns all registered versions in creation order.
func (s *Store) ListVersions() []VersionInfo {
	s.regMu.RLock()
	defer s.regMu.RUnlock()
	out := make([]VersionInfo, 0, len(s.versionOrder))
	for _, id := range s.versionOrder {
		if v := s.versions[id]; v != nil {
			out = append(out, *v)
		}
	}
	return out
}

// appendLedgerEventLocked appends a JSON ledger record frame. Caller holds s.mu.
func (s *Store) appendLedgerEventLocked(ev versionEvent) error {
	frame := encodeFrame(frameKindVersion, 0, marshalJSON(ev))
	if err := s.ledgerWal.appendFrame(frame, !s.opts.DisableFsync); err != nil {
		return err
	}
	if s.opts.CrashHook != nil {
		_ = s.opts.CrashHook(StageLedger)
	}
	return nil
}

// SaveReadingPosition durably remembers the cursor a reviewer is paused at
// for a version, so a later process can resume with GetReadingPosition.
func (s *Store) SaveReadingPosition(reviewer, versionID, cursor string) error {
	if reviewer == "" || versionID == "" || cursor == "" {
		return fmt.Errorf("checklist: reviewer, version and cursor are required")
	}
	if _, err := s.versionInfoForRead(versionID); err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	rec := positionRecord{Reviewer: reviewer, VersionID: versionID, Cursor: cursor, At: time.Now()}
	frame := encodeFrame(frameKindPosition, 0, marshalJSON(rec))
	if err := s.ledgerWal.appendFrame(frame, !s.opts.DisableFsync); err != nil {
		return err
	}
	s.regMu.Lock()
	s.positions[positionKey{reviewer: reviewer, versionID: versionID}] = cursor
	s.regMu.Unlock()
	return nil
}

// GetReadingPosition returns the last saved cursor for a reviewer/version.
func (s *Store) GetReadingPosition(reviewer, versionID string) (string, bool, error) {
	if err := s.checkOpen(); err != nil {
		return "", false, err
	}
	s.regMu.RLock()
	defer s.regMu.RUnlock()
	cursor, ok := s.positions[positionKey{reviewer: reviewer, versionID: versionID}]
	return cursor, ok, nil
}
