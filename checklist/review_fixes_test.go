package checklist

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// TestCursorScopeBindingAndExactBoundary locks the cursor contract:
// an unscoped token cannot be reused under a narrower scope, a tampered anchor
// is rejected, and a page whose row count is an exact multiple of the limit
// reports has_more=false (no dead trailing cursor / empty page).
func TestCursorScopeBindingAndExactBoundary(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, "", Options{DisableFsync: true, MaxVersions: 10})

	// Two stations so scope mixing is observable.
	for _, st := range []string{"AST", "ZZZ"} {
		r := FrameRange{Station: st, Date: testDate, From: 1, To: 30}
		if _, err := s.AddFrames(ctx, AddRequest{Group: "g", RequestID: "bind-" + st, Range: &r}); err != nil {
			t.Fatal(err)
		}
	}
	v, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}

	// Unscoped first page mints a token with empty scope.
	first, err := s.Page(PageQuery{VersionID: v.ID(), Limit: 10})
	if err != nil || len(first.Items) != 10 {
		t.Fatalf("unscoped first page: n=%d err=%v", len(first.Items), err)
	}
	if first.NextCursor == "" || first.HasMore != true {
		t.Fatalf("expected a cursor and has_more, got hasMore=%v cursor=%q", first.HasMore, first.NextCursor)
	}
	zzz := &KeyScope{Station: "ZZZ", Date: testDate}
	if _, err := s.Page(PageQuery{Cursor: first.NextCursor, Limit: 100, Scope: zzz}); !errors.Is(err, ErrBadCursor) {
		t.Fatalf("unscoped cursor + scope: want ErrBadCursor, got %v", err)
	}

	// Tampered anchor in an otherwise valid token.
	bad := encodeCursor(cursorPayload{V: v.ID(), A: first.Items[9].Key.Canonical(), S: 999999, Sc: ""})
	if _, err := s.Page(PageQuery{Cursor: bad, Limit: 10}); !errors.Is(err, ErrBadCursor) {
		t.Fatalf("tampered cursor anchor: want ErrBadCursor, got %v", err)
	}

	// Exact-multiple scoped walk over AST frames 1..100 (add 100 more to AST).
	r100 := FrameRange{Station: "AST", Date: testDate, From: 31, To: 100}
	if _, err := s.AddFrames(ctx, AddRequest{Group: "g", RequestID: "bind-ast-31-100", Range: &r100}); err != nil {
		t.Fatal(err)
	}
	v2, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	scopeAST := &KeyScope{Station: "AST", Date: testDate}
	var cursor string
	pages := 0
	total := 0
	for {
		p, err := s.Page(PageQuery{VersionID: v2.ID(), Limit: 25, Scope: scopeAST, Cursor: cursor})
		if err != nil {
			t.Fatal(err)
		}
		pages++
		total += len(p.Items)
		if len(p.Items) != 25 {
			t.Fatalf("page %d has %d items want 25", pages, len(p.Items))
		}
		if !p.HasMore {
			if pages != 4 {
				t.Fatalf("exact-boundary walk used %d pages want 4", pages)
			}
			if p.NextCursor != "" {
				t.Fatalf("final exact page must not mint a cursor, got %q", p.NextCursor)
			}
			break
		}
		if p.NextCursor == "" {
			t.Fatalf("page %d has_more but no cursor", pages)
		}
		cursor = p.NextCursor
	}
	if total != 100 {
		t.Fatalf("scoped exact walk counted %d want 100", total)
	}

	// A scoped cursor resumed without re-passing the scope still stays in scope.
	p1, err := s.Page(PageQuery{VersionID: v2.ID(), Limit: 25, Scope: scopeAST})
	if err != nil {
		t.Fatal(err)
	}
	resumed, err := s.Page(PageQuery{Cursor: p1.NextCursor, Limit: 25})
	if err != nil {
		t.Fatal(err)
	}
	for _, it := range resumed.Items {
		if it.Key.Station != "AST" {
			t.Fatalf("scope adoption leaked station %s", it.Key.Station)
		}
	}
	if resumed.Items[0].Key.Frame != 26 {
		t.Fatalf("resume first frame=%d want 26", resumed.Items[0].Key.Frame)
	}
}

// TestSignOffVerifyStableAfterCompaction is the regression for the audit-hash
// coupling to GC'd TouchChain cells: after compaction drops intermediate
// versions, VerifySignOff must still match because the digest covers the
// resolved snapshot page, while the receipt keeps the full chain as evidence.
func TestSignOffVerifyStableAfterCompaction(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 20})
	seedRange(t, s, "ingest", "rc-seed-120", 1, 120, &Focus{Score: 1, State: FocusSharp})
	v1, _ := s.CreateVersion() // anchor 1
	if _, err := s.VoidRange(ctx, VoidRangeRequest{
		Group: "day-A", RequestID: "rc-void",
		Range: FrameRange{Station: testStation, Date: testDate, From: 100, To: 110}, Reason: "x",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CorrectFocus(ctx, CorrectFocusRequest{
		Group: "day-B", RequestID: "rc-corr",
		Range:      &FrameRange{Station: testStation, Date: testDate, From: 105, To: 120},
		RangeFocus: &Focus{Score: 2, State: FocusCorrected},
	}); err != nil {
		t.Fatal(err)
	}
	v2, _ := s.CreateVersion() // anchor 3
	so, err := s.SignOff(ctx, SignOffRequest{
		Reviewer: "bai", RequestID: "rc-so", VersionID: v2.ID(),
		Start: &FrameKey{Station: testStation, Date: testDate, Frame: 100},
		Limit: 21, IncludeVoid: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	if e := evidenceMap(so)[105]; len(e.TouchChain) != 3 {
		t.Fatalf("stored receipt should carry 3 touches for frame 105, got %d", len(e.TouchChain))
	}
	ver, err := s.VerifySignOff(ctx, so.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("verify before compact: %+v err=%v", ver, err)
	}
	if _, err := s.Compact(ctx); err != nil {
		t.Fatal(err)
	}
	ver, err = s.VerifySignOff(ctx, so.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("verify after compact: %+v err=%v", ver, err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2 := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 20})
	ver, err = s2.VerifySignOff(ctx, so.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("verify after compact+reopen: %+v err=%v", ver, err)
	}
	// The old pinned v1 snapshot is still intact after GC.
	fr, err := s2.Get(v1.ID(), FrameKey{Station: testStation, Date: testDate, Frame: 105})
	if err != nil || fr.Status != StatusActive || fr.Focus.Score != 1 {
		t.Fatalf("v1 pin lost after compact+reopen: %+v err=%v", fr, err)
	}
}

// TestRestoreThenCrashNormalizesVersion checks that a version left Active in a
// dead process (last ledger event = restore) reopens as closed+recovered, so
// it remains addressable and evictable under the retention limit.
func TestRestoreThenCrashNormalizesVersion(t *testing.T) {
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 10})
	seedRange(t, s, "ingest", "rc-seed-20", 1, 20, nil)
	v, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	if err := v.Close(); err != nil {
		t.Fatal(err)
	}
	vr, err := s.RestoreVersion(v.ID())
	if err != nil {
		t.Fatal(err)
	}
	if vr.Info().State != VersionActive {
		t.Fatalf("restored state=%s want active", vr.Info().State)
	}
	s.SimulateCrash()

	s2, err := Open(dir, Options{DisableFsync: true, MaxVersions: 10})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s2.Close() }()
	var info VersionInfo
	for _, inf := range s2.ListVersions() {
		if inf.ID == v.ID() {
			info = inf
		}
	}
	if info.State != VersionClosed || !info.Recovered {
		t.Fatalf("after crash reopen state=%s recovered=%v want closed+recovered", info.State, info.Recovered)
	}
	if _, err := s2.Page(PageQuery{VersionID: v.ID(), Limit: 1}); err != nil {
		t.Fatalf("normalized recovered version still readable: %v", err)
	}
}

// TestCloseConcurrentWithReadsRace hammers Stats/GetSignOff/Verify while Close
// runs; under -race the gate must serialize WAL handle teardown.
func TestCloseConcurrentWithReadsRace(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, "", Options{DisableFsync: true})
	seedRange(t, s, "ingest", "rc-seed-100", 1, 100, &Focus{Score: 1, State: FocusSharp})
	v, _ := s.CreateVersion()
	so, err := s.SignOff(ctx, SignOffRequest{Reviewer: "r", RequestID: "race-so", VersionID: v.ID(), Limit: 50, IncludeVoid: true})
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	stop := make(chan struct{})
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				_ = s.Stats()
				_, _ = s.GetSignOff(so.ID)
				_, _ = s.VerifySignOff(ctx, so.ID)
			}
		}()
	}
	time.Sleep(80 * time.Millisecond)
	_ = s.Close()
	close(stop)
	wg.Wait()
}
