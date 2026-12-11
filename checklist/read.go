package checklist

import (
	"context"
	"errors"
	"fmt"
)

// DefaultPageLimit is the page size used when a query does not specify one.
const DefaultPageLimit = 1000

// MaxPageLimit caps an explicitly requested page.
const MaxPageLimit = 10000

// Page returns one keyset page from the version named in q. It is safe for
// concurrent use from many goroutines.
func (s *Store) Page(q PageQuery) (*Page, error) {
	return s.PageContext(context.Background(), q)
}

// PageContext is Page with context cancellation checked at entry.
func (s *Store) PageContext(ctx context.Context, q PageQuery) (*Page, error) {
	if err := s.checkOpen(); err != nil {
		return nil, err
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}

	vid := q.VersionID
	var afterKey, scopePrefix string
	var cp cursorPayload
	if q.Cursor != "" {
		decoded, err := decodeCursor(q.Cursor)
		if err != nil {
			return nil, err
		}
		cp = decoded
		if vid != "" && vid != cp.V {
			return nil, fmt.Errorf("%w: cursor belongs to %q but query names %q", ErrBadCursor, cp.V, vid)
		}
		vid = cp.V
		afterKey = cp.A
		scopePrefix = cp.Sc
	}
	if vid == "" {
		return nil, errors.New("checklist: Page requires VersionID or a Cursor")
	}
	info, err := s.versionInfoForRead(vid)
	if err != nil {
		return nil, err
	}
	anchor := info.AnchorSeq
	if q.Cursor != "" {
		// The token is bound to the version anchor; anchors are immutable, so a
		// mismatch means the token was tampered with or minted by another store.
		if cp.S != 0 && cp.S != anchor {
			return nil, fmt.Errorf("%w: cursor anchor %d does not match version %s anchor %d", ErrBadCursor, cp.S, vid, anchor)
		}
	}

	lower := ""
	upper := ""
	switch {
	case q.Scope != nil:
		if err := q.Scope.validate(); err != nil {
			return nil, err
		}
		prefix := q.Scope.prefix()
		if q.Cursor != "" {
			// A continuation token carries the scope it was minted under. It
			// must match the requested scope exactly; an unscoped token cannot
			// be narrowed into a scope (its boundary may sort outside it).
			if scopePrefix == "" {
				return nil, fmt.Errorf("%w: cursor is not bound to scope %q", ErrBadCursor, prefix)
			}
			if scopePrefix != prefix {
				return nil, fmt.Errorf("%w: cursor scope does not match query scope", ErrBadCursor)
			}
		}
		scopePrefix = prefix
		lower = prefix
		upper = q.Scope.upper()
	case scopePrefix != "":
		// Resuming a scoped cursor without re-passing the scope adopts the
		// scope embedded in the token (the cross-process pause/resume path).
		lower = scopePrefix
		upper = scopePrefix + "\xff"
	}
	if q.Start != nil && q.Cursor == "" {
		if err := q.Start.Validate(); err != nil {
			return nil, err
		}
		if k := q.Start.Canonical(); k > lower {
			lower = k
		}
	}
	if afterKey != "" {
		// Keyset continuation: seek at the previous page's last key and let
		// scanOptions.skipKey drop that boundary itself. This is what makes
		// resume miss-free and duplicate-free even though seeks are inclusive.
		// The cursor's scope upper bound still excludes any out-of-scope key.
		lower = afterKey
	}
	limit := q.Limit
	if limit <= 0 {
		limit = DefaultPageLimit
	}
	if limit > MaxPageLimit {
		limit = MaxPageLimit
	}

	rows, hasMore, err := s.runScan(info, scanOptions{
		anchorSeq:    anchor,
		lower:        lower,
		upper:        upper,
		skipKey:      afterKey,
		limit:        limit,
		includeVoid:  q.IncludeVoid,
		collectChain: q.WithEvidence,
	})
	if err != nil {
		return nil, err
	}

	page := &Page{
		VersionID: vid,
		AnchorSeq: anchor,
		Items:     make([]FrameView, 0, len(rows)),
		HasMore:   hasMore,
	}
	for _, r := range rows {
		page.Items = append(page.Items, cellToView(r.winner))
		if q.WithEvidence {
			page.Evidence = append(page.Evidence, evidenceFromRow(r, anchor))
		}
	}
	if hasMore {
		last := page.Items[len(page.Items)-1].Key.Canonical()
		page.NextCursor = encodeCursor(cursorPayload{
			V:  vid,
			A:  last,
			S:  anchor,
			Sc: scopePrefix,
		})
	}
	return page, nil
}

// Get fetches one frame as visible through versionID. Voided frames are
// returned too (with StatusVoid); a missing key returns ErrNotFound.
func (s *Store) Get(versionID string, key FrameKey) (*FrameView, error) {
	if err := key.Validate(); err != nil {
		return nil, err
	}
	info, err := s.versionInfoForRead(versionID)
	if err != nil {
		return nil, err
	}
	canon := key.Canonical()
	rows, _, err := s.runScan(info, scanOptions{
		anchorSeq:   info.AnchorSeq,
		lower:       canon,
		limit:       1,
		includeVoid: true,
	})
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 || rows[0].key != canon {
		return nil, fmt.Errorf("%w: %s/%s/%d at version %s", ErrNotFound, key.Station, key.Date, key.Frame, versionID)
	}
	v := cellToView(rows[0].winner)
	return &v, nil
}

// runScan builds the source set under the view read lock and runs the merge.
// The view RLock is held for the whole scan so compaction cannot unlink the
// segment files or swap the memtable the iterators read. The second return is
// the precise has-more signal from the limit+1 probe.
func (s *Store) runScan(info *VersionInfo, o scanOptions) ([]scannedRow, bool, error) {
	if err := s.checkOpen(); err != nil {
		return nil, false, err
	}
	s.gate.RLock()
	defer s.gate.RUnlock()
	if s.closed.Load() {
		return nil, false, ErrClosed
	}
	s.viewMu.RLock()
	defer s.viewMu.RUnlock()
	if s.closed.Load() {
		return nil, false, ErrClosed
	}
	srcs := s.buildSourcesLocked()
	rows, exhausted, err := scanRows(srcs, o)
	return rows, !exhausted, err
}

func (s *Store) versionInfoForRead(id string) (*VersionInfo, error) {
	s.regMu.RLock()
	defer s.regMu.RUnlock()
	v, ok := s.versions[id]
	if !ok {
		return nil, fmt.Errorf("%w: unknown version %q", ErrVersionInvalid, id)
	}
	if v.State == VersionInvalid {
		return nil, fmt.Errorf("%w: %s: %s", ErrVersionInvalid, id, v.Reason)
	}
	info := *v
	return &info, nil
}

func evidenceFromRow(r scannedRow, anchor uint64) KeyEvidence {
	v := cellToView(r.winner)
	ev := KeyEvidence{
		Key:          v.Key,
		Status:       v.Status,
		VoidReason:   v.VoidReason,
		Focus:        v.Focus,
		StatusWinner: v.StatusWinner,
		FocusWinner:  v.FocusWinner,
		TouchChain:   make([]Touch, 0, len(r.chain)),
	}
	// Only versions at or below the signed snapshot anchor belong to the
	// proof; later commits must not appear in a fixed-version receipt.
	chain := make([]Cell, 0, len(r.chain))
	for _, c := range r.chain {
		if c.Seq <= anchor {
			chain = append(chain, c)
		}
	}
	sortCellsBySeq(chain)
	for _, c := range chain {
		t := Touch{
			Seq:       c.Seq,
			Op:        opName(c.Op),
			Group:     c.StatusGrp, // refined below
			RequestID: c.StatusReq,
			Status:    StatusActive,
			Focus:     Focus{Score: c.Focus, State: FocusState(c.FState), Note: c.FNote},
		}
		if c.isVoid() {
			t.Status = StatusVoid
		}
		// The cell's producing group is the reference of the field its op
		// changed; for add/void it is the status reference, for correct the
		// focus reference.
		switch c.Op {
		case 'c':
			t.Group = c.FocusGrp
			t.RequestID = c.FocusReq
		default:
			t.Group = c.StatusGrp
			t.RequestID = c.StatusReq
		}
		ev.TouchChain = append(ev.TouchChain, t)
	}
	return ev
}

func sortCellsBySeq(cs []Cell) {
	for i := 1; i < len(cs); i++ {
		for j := i; j > 0 && cs[j-1].Seq > cs[j].Seq; j-- {
			cs[j-1], cs[j] = cs[j], cs[j-1]
		}
	}
}
