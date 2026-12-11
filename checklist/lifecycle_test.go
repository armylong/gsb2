package checklist

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func TestVersionEvictionAndReopen(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 3})

	a, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateVersion(); !errors.Is(err, ErrVersionLimit) {
		t.Fatalf("expected ErrVersionLimit with all active, got %v", err)
	}
	// Closing the oldest makes it evictable; the next create evicts it.
	if err := a.Close(); err != nil {
		t.Fatal(err)
	}
	d, err := s.CreateVersion()
	if err != nil {
		t.Fatalf("create after close: %v", err)
	}
	infos := s.ListVersions()
	state := map[string]VersionState{}
	for _, inf := range infos {
		state[inf.ID] = inf.State
	}
	if state[a.ID()] != VersionInvalid {
		t.Fatalf("oldest closed version not evicted: %+v", state)
	}
	if state[b.ID()] != VersionActive || state[c.ID()] != VersionActive || state[d.ID()] != VersionActive {
		t.Fatalf("other versions changed: %+v", state)
	}
	if _, err := s.Page(PageQuery{VersionID: a.ID(), Limit: 1}); !errors.Is(err, ErrVersionInvalid) {
		t.Fatalf("page evicted version: want ErrVersionInvalid, got %v", err)
	}
	if _, err := s.RestoreVersion(a.ID()); !errors.Is(err, ErrVersionInvalid) {
		t.Fatalf("restore evicted version: want ErrVersionInvalid, got %v", err)
	}
	if _, err := s.Page(PageQuery{VersionID: b.ID(), Limit: 1}); err != nil {
		t.Fatalf("active b page: %v", err)
	}

	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2 := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 3})
	infos2 := s2.ListVersions()
	byID := map[string]VersionInfo{}
	for _, inf := range infos2 {
		byID[inf.ID] = inf
	}
	if byID[a.ID()].State != VersionInvalid {
		t.Fatalf("eviction did not survive reopen: %+v", byID[a.ID()])
	}
	for _, id := range []string{b.ID(), c.ID(), d.ID()} {
		inf := byID[id]
		if inf.State != VersionClosed || !inf.Recovered {
			t.Fatalf("version %s after reopen: state=%s recovered=%v", id, inf.State, inf.Recovered)
		}
	}
	// A recovered closed version is directly addressable by its id/cursor.
	if _, err := s2.Page(PageQuery{VersionID: b.ID(), Limit: 1}); err != nil {
		t.Fatalf("page recovered version %s: %v", b.ID(), err)
	}
	vb, err := s2.RestoreVersion(b.ID())
	if err != nil {
		t.Fatalf("restore recovered: %v", err)
	}
	if vb.Info().State != VersionActive {
		t.Fatalf("restored state=%s", vb.Info().State)
	}
	_ = ctx
}

// TestCompactionPinsOldSnapshotAcrossReopen is the core GC/retention proof:
// ten corrections create long chains; compaction drops intermediate versions
// but keeps the cell visible at the old version anchor and at the head; the
// old snapshot still reads correctly after compaction AND reopen.
func TestCompactionPinsOldSnapshotAcrossReopen(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 20})
	seedRange(t, s, "ingest", "add-1", 1, 200, &Focus{Score: 1, State: FocusSharp})

	old, err := s.CreateVersion() // anchor seq 1
	if err != nil {
		t.Fatal(err)
	}
	checkFocus := func(store *Store, vid string, frame int64, want float64) {
		t.Helper()
		fr, err := store.Get(vid, FrameKey{Station: testStation, Date: testDate, Frame: frame})
		if err != nil {
			t.Fatalf("get frame %d at %s: %v", frame, vid, err)
		}
		if fr.Focus.Score != want {
			t.Fatalf("frame %d focus=%.2f want %.2f", frame, fr.Focus.Score, want)
		}
	}
	checkFocus(s, old.ID(), 50, 1)

	for i := 2; i <= 11; i++ {
		items := make([]FocusItem, 0, 200)
		for f := int64(1); f <= 200; f++ {
			items = append(items, FocusItem{
				Key:   FrameKey{Station: testStation, Date: testDate, Frame: f},
				Focus: Focus{Score: float64(i), State: FocusCorrected},
			})
		}
		if _, err := s.CorrectFocus(ctx, CorrectFocusRequest{
			Group: "corrector", RequestID: "corr-round-" + strconv.Itoa(i), Items: items,
		}); err != nil {
			t.Fatalf("correction round %d: %v", i, err)
		}
	}
	checkFocus(s, old.ID(), 50, 1)
	head, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	checkFocus(s, head.ID(), 50, 11)

	cs, err := s.Compact(ctx)
	if err != nil {
		t.Fatalf("compact: %v", err)
	}
	if cs.CellsDropped != 1800 || cs.CellsKept != 400 {
		t.Fatalf("GC counts kept=%d dropped=%d want kept=400 dropped=1800 (stats=%+v)", cs.CellsKept, cs.CellsDropped, cs)
	}
	checkFocus(s, old.ID(), 50, 1)
	checkFocus(s, head.ID(), 50, 11)
	oldAll := pageAll(t, old, PageQuery{Limit: 64})
	if len(oldAll) != 200 {
		t.Fatalf("old version after compact walked %d want 200", len(oldAll))
	}
	for _, it := range oldAll {
		if it.Focus.Score != 1 || it.FocusWinner.Group != "ingest" {
			t.Fatalf("old snapshot contaminated at frame %d: %+v", it.Key.Frame, it.Focus)
		}
	}
	if s.Stats().DataWALBytes != 0 {
		t.Fatalf("data wal not reclaimed: %d bytes", s.Stats().DataWALBytes)
	}

	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2 := openTestStore(t, dir, Options{DisableFsync: true, MaxVersions: 20})
	checkFocus(s2, old.ID(), 50, 1)
	checkFocus(s2, head.ID(), 50, 11)
	oldV2, err := s2.RestoreVersion(old.ID())
	if err != nil {
		t.Fatalf("restore old after reopen+compact: %v", err)
	}
	oldAll2 := pageAll(t, oldV2, PageQuery{Limit: 64})
	if len(oldAll2) != 200 {
		t.Fatalf("reopened old walked %d want 200", len(oldAll2))
	}
	for _, it := range oldAll2 {
		if it.Focus.Score != 1 {
			t.Fatalf("reopened old contaminated at %d score=%v", it.Key.Frame, it.Focus.Score)
		}
	}
}

// TestCompactionRemovesOldSegmentFiles verifies physical space reclamation and
// that deleting a version releases its exclusive retention horizon.
func TestCompactionRemovesOldSegmentFiles(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true, MemFlushCells: 50})
	seedRange(t, s, "ingest", "add-1", 1, 300, &Focus{Score: 1, State: FocusSharp})
	vOld, _ := s.CreateVersion()
	for i := 1; i <= 3; i++ {
		r := FrameRange{Station: testStation, Date: testDate, From: 1, To: 300}
		_, err := s.CorrectFocus(ctx, CorrectFocusRequest{
			Group: "g", RequestID: "c-" + strconv.Itoa(i), Range: &r,
			RangeFocus: &Focus{Score: float64(i + 1), State: FocusCorrected},
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	if n := len(segmentFiles(t, dir)); n < 4 {
		t.Fatalf("expected >=4 segment files after flushes, got %d", n)
	}
	cs, err := s.Compact(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cs.SegmentsBefore < 4 || cs.SegmentsAfter != 1 {
		t.Fatalf("compact segment counts %d -> %d (stats %+v)", cs.SegmentsBefore, cs.SegmentsAfter, cs)
	}
	if n := len(segmentFiles(t, dir)); n != 1 {
		t.Fatalf("segment files on disk=%d want 1", n)
	}
	if cs.BytesReclaimed <= 0 {
		t.Fatalf("expected positive bytes reclaimed, got %d", cs.BytesReclaimed)
	}
	fr, err := s.Get(vOld.ID(), FrameKey{Station: testStation, Date: testDate, Frame: 10})
	if err != nil || fr.Focus.Score != 1 {
		t.Fatalf("old pin lost after compact: %+v err=%v", fr, err)
	}
	if err := s.DeleteVersion(vOld.ID(), "test done"); err != nil {
		t.Fatal(err)
	}
	cs2, err := s.Compact(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if cs2.CellsDropped == 0 {
		t.Fatalf("after deleting pin, expected obsolete cells dropped, got %+v", cs2)
	}
	cur, _ := s.CreateVersion()
	fr, err = s.Get(cur.ID(), FrameKey{Station: testStation, Date: testDate, Frame: 10})
	if err != nil || fr.Focus.Score != 4 {
		t.Fatalf("head focus wrong after second compact: %+v err=%v", fr, err)
	}
}

func TestReadingPositionPersists(t *testing.T) {
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true})
	seedRange(t, s, "g", "add", 1, 100, nil)
	v, _ := s.CreateVersion()
	if err := s.SaveReadingPosition("bai", v.ID(), "cursor-token-xyz"); err != nil {
		t.Fatal(err)
	}
	cur, ok, err := s.GetReadingPosition("bai", v.ID())
	if err != nil || !ok || cur != "cursor-token-xyz" {
		t.Fatalf("position read: cur=%q ok=%v err=%v", cur, ok, err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2 := openTestStore(t, dir, Options{DisableFsync: true})
	cur2, ok, err := s2.GetReadingPosition("bai", v.ID())
	if err != nil || !ok || cur2 != "cursor-token-xyz" {
		t.Fatalf("position after reopen: cur=%q ok=%v err=%v", cur2, ok, err)
	}
}

func segmentFiles(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		name := e.Name()
		if len(name) > 7 && name[:4] == "seg-" && filepath.Ext(name) == ".dat" {
			out = append(out, name)
		}
	}
	return out
}
