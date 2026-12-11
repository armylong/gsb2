package checklist

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

// SignOff materializes the exact page a reviewer read from a held version and
// stores a durable receipt with per-key provenance: for every signed frame it
// records the resolved status/focus winners (group + request + seq) and the
// full touch chain, so an overlap between two submitting groups is auditable.
func (s *Store) SignOff(ctx context.Context, req SignOffRequest) (*SignOffRecord, error) {
	if err := s.checkOpen(); err != nil {
		return nil, err
	}
	if strings.TrimSpace(req.Reviewer) == "" {
		return nil, fmt.Errorf("checklist: SignOffRequest.Reviewer is required")
	}
	if req.RequestID == "" {
		req.RequestID = fmt.Sprintf("so-auto-%d-%d", time.Now().UnixNano(), s.autoReq.Add(1))
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	s.regMu.RLock()
	existingID, dup := s.signoffReq[req.RequestID]
	s.regMu.RUnlock()
	if dup {
		return s.getSignOffLocked(existingID)
	}

	page, err := s.PageContext(ctx, PageQuery{
		VersionID:    req.VersionID,
		Cursor:       req.Cursor,
		Start:        req.Start,
		Scope:        req.Scope,
		Limit:        req.Limit,
		IncludeVoid:  req.IncludeVoid,
		WithEvidence: true,
	})
	if err != nil {
		return nil, err
	}
	if len(page.Evidence) != len(page.Items) {
		return nil, fmt.Errorf("checklist: internal error: evidence/items mismatch")
	}

	s.signoffCounter++
	id := fmt.Sprintf("SO-%06d", s.signoffCounter)
	now := time.Now()
	rec := &SignOffRecord{
		ID:          id,
		RequestID:   req.RequestID,
		Reviewer:    req.Reviewer,
		VersionID:   page.VersionID,
		AnchorSeq:   page.AnchorSeq,
		CommittedAt: now,
		PageNo:      req.PageNo,
		Note:        req.Note,
		Limit:       req.Limit,
		Cursor:      req.Cursor,
		Start:       req.Start,
		Scope:       req.Scope,
		ItemCount:   len(page.Evidence),
		IncludeVoid: req.IncludeVoid,
		Items:       page.Evidence,
		Groups:      collectGroups(page.Evidence),
	}
	rec.ContentHash = HashEvidence(page.Evidence)

	payload := marshalJSON(rec)
	frame := encodeFrame(frameKindSignOff, 0, payload)
	off := s.ledgerWal.offset
	if err := s.ledgerWal.appendFrame(frame, !s.opts.DisableFsync); err != nil {
		return nil, err
	}
	meta := SignOffMeta{
		ID: rec.ID, RequestID: rec.RequestID, Reviewer: rec.Reviewer,
		VersionID: rec.VersionID, AnchorSeq: rec.AnchorSeq, ItemCount: rec.ItemCount,
		ContentHash: rec.ContentHash, CommittedAt: rec.CommittedAt, PageNo: rec.PageNo,
		Note: rec.Note, ledgerOffset: off,
	}
	s.regMu.Lock()
	s.signoffMeta[rec.ID] = meta
	s.signoffReq[rec.RequestID] = rec.ID
	s.regMu.Unlock()
	return rec, nil
}

// ListSignOffs returns sign-off metadata, oldest first, optionally filtered by
// reviewer. A non-positive limit returns all.
func (s *Store) ListSignOffs(reviewer string, limit int) []SignOffMeta {
	s.regMu.RLock()
	metas := make([]SignOffMeta, 0, len(s.signoffMeta))
	for _, m := range s.signoffMeta {
		if reviewer != "" && m.Reviewer != reviewer {
			continue
		}
		metas = append(metas, m)
	}
	s.regMu.RUnlock()
	sort.Slice(metas, func(i, j int) bool { return metas[i].ID < metas[j].ID })
	if limit > 0 && len(metas) > limit {
		metas = metas[:limit]
	}
	return metas
}

// GetSignOff loads the full receipt from the ledger.
func (s *Store) GetSignOff(id string) (*SignOffRecord, error) {
	if err := s.checkOpen(); err != nil {
		return nil, err
	}
	// Gate the ledger file read against Close, which closes and nils the WAL
	// handles under the same gate write lock.
	s.gate.RLock()
	defer s.gate.RUnlock()
	if s.closed.Load() {
		return nil, ErrClosed
	}
	s.regMu.RLock()
	meta, ok := s.signoffMeta[id]
	s.regMu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("checklist: sign-off %q not found", id)
	}
	return s.readSignOffAt(meta.ledgerOffset)
}

func (s *Store) getSignOffLocked(id string) (*SignOffRecord, error) {
	s.regMu.RLock()
	meta, ok := s.signoffMeta[id]
	s.regMu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("checklist: sign-off %q not found", id)
	}
	return s.readSignOffAt(meta.ledgerOffset)
}

func (s *Store) readSignOffAt(off int64) (*SignOffRecord, error) {
	fr, err := readFrameAt(s.ledgerWal.f, off)
	if err != nil {
		return nil, fmt.Errorf("read sign-off %w", err)
	}
	if fr.kind != frameKindSignOff {
		return nil, fmt.Errorf("checklist: ledger frame at %d is not a sign-off", off)
	}
	var rec SignOffRecord
	if err := json.Unmarshal(fr.payload, &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}

// VerifySignOff re-materializes the signed query at the receipt's version and
// compares the content hash, proving the receipt still matches the retained
// snapshot.
func (s *Store) VerifySignOff(ctx context.Context, id string) (*SignOffVerification, error) {
	rec, err := s.GetSignOff(id)
	if err != nil {
		return nil, err
	}
	v := &SignOffVerification{ID: id, StoredHash: rec.ContentHash}
	page, err := s.PageContext(ctx, PageQuery{
		VersionID:    rec.VersionID,
		Cursor:       rec.Cursor,
		Start:        rec.Start,
		Scope:        rec.Scope,
		Limit:        rec.Limit,
		IncludeVoid:  rec.IncludeVoid,
		WithEvidence: true,
	})
	if err != nil {
		v.Matches = false
		v.Reason = err.Error()
		return v, nil
	}
	recomputed := HashEvidence(page.Evidence)
	v.RecomputedHash = recomputed
	v.Matches = recomputed == rec.ContentHash && len(page.Evidence) == rec.ItemCount
	if !v.Matches && v.Reason == "" {
		v.Reason = "page content or length differs"
	}
	return v, nil
}

// HashEvidence returns the stable SHA-256 digest of the resolved snapshot
// page: each key's effective status/reason/focus and its per-field winning
// references. The embedded TouchChain is point-in-time audit evidence stored
// verbatim in the durable receipt, but it is deliberately excluded from the
// reproducible digest: compaction may reclaim chain cells that no registered
// snapshot anchor needs, while the anchor-visible winning cells are always
// retained. VerifySignOff therefore stays stable across compaction/reopen.
func HashEvidence(ev []KeyEvidence) string {
	h := sha256.New()
	for _, e := range ev {
		fmt.Fprintf(h, "%s|%d|%s|%d|%.17g|%s|%d|%s|%s|%d|%s|%s\n",
			e.Key.Canonical(), e.Status, e.VoidReason,
			e.Focus.State, e.Focus.Score, e.Focus.Note,
			e.StatusWinner.Seq, e.StatusWinner.Group, e.StatusWinner.RequestID,
			e.FocusWinner.Seq, e.FocusWinner.Group, e.FocusWinner.RequestID)
	}
	return hex.EncodeToString(h.Sum(nil))
}

func collectGroups(ev []KeyEvidence) []string {
	seen := make(map[string]bool)
	var groups []string
	add := func(g string) {
		if g == "" || seen[g] {
			return
		}
		seen[g] = true
		groups = append(groups, g)
	}
	for _, e := range ev {
		add(e.StatusWinner.Group)
		add(e.FocusWinner.Group)
		for _, t := range e.TouchChain {
			add(t.Group)
		}
	}
	sort.Strings(groups)
	return groups
}
