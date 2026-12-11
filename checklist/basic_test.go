package checklist

import (
	"context"
	"testing"
)

func openTestStore(t *testing.T, dir string, opts Options) *Store {
	t.Helper()
	if dir == "" {
		dir = t.TempDir()
	}
	s, err := Open(dir, opts)
	if err != nil {
		t.Fatalf("Open(%s): %v", dir, err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func pageAll(t *testing.T, v *Version, q PageQuery) []FrameView {
	t.Helper()
	var out []FrameView
	cursor := q.Cursor
	for {
		q.Cursor = cursor
		p, err := v.Page(q)
		if err != nil {
			t.Fatalf("page: %v", err)
		}
		out = append(out, p.Items...)
		if !p.HasMore {
			return out
		}
		cursor = p.NextCursor
	}
}

func TestSmokeStory(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 10})

	const st, date = "AST", "2026-12-11"
	var frames []FrameInput
	for f := int64(1); f <= 120; f++ {
		frames = append(frames, FrameInput{Key: FrameKey{Station: st, Date: date, Frame: f}, Focus: &Focus{Score: float64(f) / 10, State: FocusSharp}})
	}
	if _, err := s.AddFrames(ctx, AddRequest{Group: "ingest", RequestID: "add-1", Frames: frames}); err != nil {
		t.Fatalf("add: %v", err)
	}

	v1, err := s.CreateVersion()
	if err != nil {
		t.Fatalf("create v1: %v", err)
	}
	if v1.AnchorSeq() != 1 {
		t.Fatalf("v1 anchor=%d want 1", v1.AnchorSeq())
	}

	if _, err := s.VoidRange(ctx, VoidRangeRequest{
		Group: "night", RequestID: "void-night",
		Range:  FrameRange{Station: st, Date: date, From: 41, To: 80},
		Reason: "lens condensation",
	}); err != nil {
		t.Fatalf("void: %v", err)
	}

	// v1 keeps the pre-void snapshot: all 120 active, no dup/miss.
	scope := &KeyScope{Station: st, Date: date}
	all := pageAll(t, v1, PageQuery{Limit: 37, Scope: scope})
	if len(all) != 120 {
		t.Fatalf("v1 walked %d frames want 120", len(all))
	}
	seen := map[int64]bool{}
	for _, it := range all {
		if it.Status != StatusActive {
			t.Fatalf("v1 saw voided frame %d", it.Key.Frame)
		}
		if seen[it.Key.Frame] {
			t.Fatalf("v1 duplicate frame %d", it.Key.Frame)
		}
		seen[it.Key.Frame] = true
	}

	cur, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	active := pageAll(t, cur, PageQuery{Limit: 50, Scope: scope})
	if len(active) != 80 {
		t.Fatalf("current active=%d want 80", len(active))
	}
	for _, it := range active {
		if it.Key.Frame >= 41 && it.Key.Frame <= 80 {
			t.Fatalf("current page contains voided %d", it.Key.Frame)
		}
	}

	got, err := s.Get(cur.ID(), FrameKey{Station: st, Date: date, Frame: 50})
	if err != nil {
		t.Fatalf("get voided: %v", err)
	}
	if got.Status != StatusVoid || got.StatusWinner.Group != "night" {
		t.Fatalf("frame 50: status=%s winner=%+v", got.Status, got.StatusWinner)
	}

	so, err := s.SignOff(ctx, SignOffRequest{
		Reviewer: "bai", RequestID: "so-1", VersionID: v1.ID(),
		Start: &FrameKey{Station: st, Date: date, Frame: 1}, Limit: 20,
	})
	if err != nil {
		t.Fatalf("signoff: %v", err)
	}
	if so.ItemCount != 20 || so.ContentHash == "" {
		t.Fatalf("bad signoff: %+v", so)
	}
	if len(so.Groups) != 1 || so.Groups[0] != "ingest" {
		t.Fatalf("groups=%v want [ingest]", so.Groups)
	}
	ver, err := s.VerifySignOff(ctx, so.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("verify: %+v err=%v", ver, err)
	}

	// Capture a mid-stream cursor on v1 (page size 37 -> after frame 37).
	p1, err := v1.Page(PageQuery{Limit: 37, Scope: scope})
	if err != nil || len(p1.Items) != 37 || !p1.HasMore {
		t.Fatalf("p1: n=%d hasMore=%v err=%v", len(p1.Items), p1.HasMore, err)
	}
	midCursor := p1.NextCursor
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen the same directory: registry and receipt survive; the old cursor
	// continues the SAME v1 snapshot with no gap/dup.
	s2 := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 10})
	infos := s2.ListVersions()
	if len(infos) != 2 {
		t.Fatalf("after reopen versions=%d want 2: %+v", len(infos), infos)
	}
	var restored *VersionInfo
	for i := range infos {
		if infos[i].ID == v1.ID() {
			restored = &infos[i]
		}
	}
	if restored == nil {
		t.Fatalf("v1 %s missing after reopen: %+v", v1.ID(), infos)
	}
	if restored.State != VersionClosed || !restored.Recovered {
		t.Fatalf("recovered v1 state=%s recovered=%v", restored.State, restored.Recovered)
	}

	p2, err := s2.Page(PageQuery{Cursor: midCursor, Limit: 37})
	if err != nil {
		t.Fatalf("resume with old cursor after reopen: %v", err)
	}
	if len(p2.Items) != 37 {
		t.Fatalf("resume page n=%d want 37", len(p2.Items))
	}
	if p2.Items[0].Key.Frame != 38 {
		t.Fatalf("resume starts at frame %d want 38", p2.Items[0].Key.Frame)
	}
	if p2.Items[36].Key.Frame != 74 {
		t.Fatalf("resume page last frame %d want 74", p2.Items[36].Key.Frame)
	}
	// Full walk from the beginning on the restored version stays complete.
	full := pageAll(t, &Version{store: s2, info: *restored}, PageQuery{Limit: 37, Scope: scope})
	if len(full) != 120 {
		t.Fatalf("reopened v1 full walk=%d want 120", len(full))
	}
	for _, it := range full {
		if it.Status != StatusActive {
			t.Fatalf("reopened v1 mixed void state at %d", it.Key.Frame)
		}
	}

	// Sign-off is queryable after restart and verifies.
	metas := s2.ListSignOffs("bai", 0)
	if len(metas) != 1 || metas[0].ID != so.ID {
		t.Fatalf("signoffs after reopen=%+v", metas)
	}
	rec, err := s2.GetSignOff(so.ID)
	if err != nil || rec.ContentHash != so.ContentHash {
		t.Fatalf("get signoff after reopen: %v", err)
	}
	ver2, err := s2.VerifySignOff(ctx, so.ID)
	if err != nil || !ver2.Matches {
		t.Fatalf("verify after reopen: %+v err=%v", ver2, err)
	}
	if rep := s2.RecoveryReport(); len(rep.DataBoundaries) != 1 {
		t.Logf("recovery report: %+v", rep)
	}
}
