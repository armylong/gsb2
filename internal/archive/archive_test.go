package archive

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func mkItems(base int64, n int, group string) []Excerpt {
	items := make([]Excerpt, n)
	for i := 0; i < n; i++ {
		items[i] = Excerpt{
			ID: base + int64(i), IntervieweeID: 10 + int64(i%7),
			IntervieweeName: "讲述者", Group: group,
			Text: "摘录正文",
		}
	}
	return items
}

func openTest(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	s, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { s.Close() })
	return s, dir
}

func TestPublishGetPageView(t *testing.T) {
	s, _ := openTest(t)
	p1, _ := s.Publish("b1", mkItems(1, 30, "第一组"))
	if p1.Version != 1 {
		t.Fatalf("version %d", p1.Version)
	}
	p2, _ := s.Publish("b2", mkItems(31, 25, "第二组"))
	if p2.Version != 2 {
		t.Fatalf("version %d", p2.Version)
	}
	e, err := s.Get(2, 5)
	if err != nil || e.Group != "第一组" {
		t.Fatalf("get: %v %+v", err, e)
	}
	// Version 1 must not contain item 33.
	if _, err := s.Get(1, 33); !errors.Is(err, ErrNotFound) {
		t.Fatalf("version isolation: %v", err)
	}
	v := s.ListVersions()[0]
	if len(v.Groups) != 2 || v.Total != 55 {
		t.Fatalf("view: %+v", v)
	}
}

func TestRetractionAcrossVersionsAndIdentity(t *testing.T) {
	s, _ := openTest(t)
	items := []Excerpt{
		{ID: 1, IntervieweeID: 7, IntervieweeName: "张三", Group: "A", Text: "相同正文"},
		{ID: 2, IntervieweeID: 8, IntervieweeName: "张三", Group: "A", Text: "相同正文"},
		{ID: 3, IntervieweeID: 9, IntervieweeName: "李四", Group: "B", Text: "其他正文"},
	}
	if _, err := s.Publish("pub-1", items); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Publish("pub-2", mkItems(100, 5, "C")); err != nil {
		t.Fatal(err)
	}
	res, err := s.Retract("withdraw-7", []int64{7})
	if err != nil {
		t.Fatal(err)
	}
	if res.NewlyHidden != 1 {
		t.Fatalf("hidden %d", res.NewlyHidden)
	}
	// Both versions hide 7 only; excerpt 2 (same name/text, other interviewee) stays.
	for v := uint64(1); v <= 2; v++ {
		if _, err := s.Get(v, 1); !errors.Is(err, ErrNotFound) {
			t.Fatalf("v%d hidden 1: %v", v, err)
		}
		if _, err := s.Get(v, 2); err != nil {
			t.Fatalf("v%d visible 2: %v", v, err)
		}
		if _, err := s.Get(v, 3); err != nil {
			t.Fatalf("v%d visible 3: %v", v, err)
		}
	}
	// Idempotent repeat.
	res2, err := s.Retract("withdraw-7", []int64{7})
	if err != nil || !res2.Idempotent || res2.NewlyHidden != 1 {
		t.Fatalf("idem: %v %+v", err, res2)
	}
	// Conflict on same business id with different payload.
	if _, err := s.Retract("withdraw-7", []int64{8}); !errors.Is(err, ErrConflict) {
		t.Fatalf("conflict: %v", err)
	}
	vv := s.ListVersions()[0]
	if vv.Total != 7 {
		t.Fatalf("total after retract %d", vv.Total)
	}
}

func TestPublishIdempotent(t *testing.T) {
	s, _ := openTest(t)
	items := mkItems(1, 10, "A")
	p1, err := s.Publish("batch-1", items)
	if err != nil {
		t.Fatal(err)
	}
	p2, err := s.Publish("batch-1", items)
	if err != nil || !p2.Idempotent || p2.Version != p1.Version {
		t.Fatalf("repeat: %v %+v", err, p2)
	}
	p3, err := s.Publish("batch-1", mkItems(1, 11, "A"))
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("conflict: %v", err)
	}
	if p3.Version != 0 {
		t.Fatalf("unexpected result %+v", p3)
	}
}

func TestPageCursorNoSkipNoRepeatAfterRetract(t *testing.T) {
	s, _ := openTest(t)
	var all []Excerpt
	for i := 0; i < 200; i++ {
		all = append(all, Excerpt{ID: int64(i + 1), IntervieweeID: int64(i%20) + 1, Group: "G", Text: "t"})
	}
	if _, err := s.Publish("p", all); err != nil {
		t.Fatal(err)
	}
	// The first page is delivered before the withdrawal is confirmed.
	seen := map[int64]int{}
	deliveredBefore := map[int64]bool{}
	cursor := ""
	pages := 0
	for {
		pg, err := s.Page(1, cursor, 17)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range pg.Items {
			seen[e.ID]++
			if pages == 0 {
				deliveredBefore[e.ID] = true
			}
		}
		if pages == 0 {
			// Confirm the withdrawal after page 1 was delivered; every later
			// request must exclude withdrawn rows.
			if _, err := s.Retract("w", []int64{3, 5}); err != nil {
				t.Fatal(err)
			}
		}
		pages++
		if !pg.HasMore {
			break
		}
		cursor = pg.NextCursor
		if pages > 100 {
			t.Fatal("too many pages")
		}
	}
	if pages < 3 {
		t.Fatalf("expected several pages, got %d", pages)
	}
	for id := int64(1); id <= 200; id++ {
		ivc := (id-1)%20 + 1
		if ivc == 3 || ivc == 5 {
			if seen[id] > 0 && !deliveredBefore[id] {
				t.Fatalf("withdrawn id %d delivered after confirmation", id)
			}
			continue
		}
		if seen[id] != 1 {
			t.Fatalf("visible id %d seen %d times", id, seen[id])
		}
	}
	// A fresh cursor opened after confirmation never shows withdrawn rows.
	fresh := ""
	for {
		pg, err := s.Page(1, fresh, 17)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range pg.Items {
			if e.IntervieweeID == 3 || e.IntervieweeID == 5 {
				t.Fatalf("fresh cursor leaked %+v", e)
			}
		}
		if !pg.HasMore {
			break
		}
		fresh = pg.NextCursor
	}
}

func TestPageSeesRetractionConfirmedBeforeRequest(t *testing.T) {
	s, _ := openTest(t)
	if _, err := s.Publish("p", mkItems(1, 50, "G")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Retract("w", []int64{10, 11}); err != nil {
		t.Fatal(err)
	}
	// Delivered before the retraction: page 1 (ids 1..10) contains id 10.
	pg, err := s.Page(1, "", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(pg.Items) == 0 {
		t.Fatal("page empty")
	}
	for _, e := range pg.Items {
		if e.IntervieweeID == 10 || e.IntervieweeID == 11 {
			t.Fatalf("retracted leak in first page: %+v", e)
		}
	}
	cursor := pg.NextCursor
	pg2, err := s.Page(1, cursor, 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range pg2.Items {
		if e.IntervieweeID == 10 || e.IntervieweeID == 11 {
			t.Fatalf("retracted leak %+v", e)
		}
	}
}

func TestExportMatchesView(t *testing.T) {
	s, _ := openTest(t)
	if _, err := s.Publish("a", mkItems(1, 40, "A")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Publish("b", mkItems(41, 40, "B")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Retract("w", []int64{12, 14}); err != nil {
		t.Fatal(err)
	}
	view := s.ListVersions()[0]
	var n int64
	groups := map[string]int64{}
	ids := map[int64]bool{}
	if _, err := s.ExportAll(2, func(e *Excerpt, group string) error {
		n++
		groups[group]++
		if ids[e.ID] {
			t.Fatalf("duplicate export id %d", e.ID)
		}
		ids[e.ID] = true
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if n != view.Total {
		t.Fatalf("export %d view %d", n, view.Total)
	}
	for _, g := range view.Groups {
		if groups[g.Group] != g.Count {
			t.Fatalf("group %s export %d view %d", g.Group, groups[g.Group], g.Count)
		}
	}
	// mkItems(1,80) cycles interviewees 10..16; withdrawing 12 and 14
	// hides every record whose interviewee id is 12 or 14, in both groups.
	var expect int64
	for i := 0; i < 40; i++ {
		if ivc := 10 + int64(i%7); ivc != 12 && ivc != 14 {
			expect++
		}
	}
	expect *= 2
	if n != expect {
		t.Fatalf("hidden not applied: %d want %d", n, expect)
	}
}

func TestReopenKeepsConfirmedAndDropsUnconfirmed(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Publish("p1", mkItems(1, 20, "A")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Retract("w1", []int64{14}); err != nil {
		t.Fatal(err)
	}
	// Simulate an unconfirmed publish: write a segment and never commit it.
	stage := filepath.Join(dir, "staging")
	_ = os.MkdirAll(stage, 0o755)
	w, err := newSegWriter(stage, 900)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		_ = w.add(1000+int64(i), &Excerpt{ID: 500 + int64(i), IntervieweeID: 3, Group: "X", Text: "unconfirmed"})
	}
	_, _ = w.close(99, "unconfirmed")
	_ = os.Rename(segPath(stage, 900), segPath(dir, 900))
	s.Close()

	s2, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	if _, err := s2.Get(1, 500); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unconfirmed visible: %v", err)
	}
	if _, err := s2.Get(1, 1); err != nil {
		t.Fatalf("confirmed lost: %v", err)
	}
	if _, err := s2.Get(1, 5); !errors.Is(err, ErrNotFound) {
		t.Fatalf("retraction lost: %v", err)
	}
	if _, err := s2.Retract("w1", []int64{14}); err != nil {
		t.Fatalf("dedup lost: %v", err)
	}
	if _, err := os.Stat(segPath(dir, 900)); !os.IsNotExist(err) {
		t.Fatalf("orphan not removed")
	}
}

func TestCompactionPreservesViewsAndRetractions(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Options{RetainVersions: 2})
	if err != nil {
		t.Fatal(err)
	}
	// Batches use disjoint id ranges so each version adds new records.
	for i := 0; i < 6; i++ {
		if _, err := s.Publish("p"+string(rune('a'+i)), mkItems(int64(i*20+1), 10, "G"+string(rune('0'+i)))); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Retract("w", []int64{10, 11}); err != nil {
		t.Fatal(err)
	}
	latest := s.ListVersions()[0]
	if err := s.MergeNow(); err != nil {
		t.Fatal(err)
	}
	after := s.ListVersions()[0]
	if after.Total != latest.Total {
		t.Fatalf("total changed by merge %d -> %d", latest.Total, after.Total)
	}
	var n int64
	if _, err := s.ExportAll(6, func(e *Excerpt, g string) error {
		n++
		if e.IntervieweeID == 10 || e.IntervieweeID == 11 {
			t.Fatalf("retracted after merge: %+v", e)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if n != after.Total {
		t.Fatalf("export %d total %d", n, after.Total)
	}
	// Retained version 5 is served by the merged base plus version 6.
	if _, err := s.Get(5, 3); err != nil {
		t.Fatalf("retained version get: %v", err)
	}
	if _, err := s.Get(5, 101); !errors.Is(err, ErrNotFound) {
		t.Fatalf("version 5 saw version 6 record: %v", err)
	}
	s.Close()
	s2, err := Open(dir, Options{RetainVersions: 2})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	if _, err := s2.Get(6, 4); err != nil {
		t.Fatalf("reopen get: %v", err)
	}
	if _, err := s2.Get(6, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("reopen retraction: %v", err)
	}
}

func TestExpiredVersion(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Options{RetainVersions: 3})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for i := 0; i < 5; i++ {
		if _, err := s.Publish("p"+string(rune('a'+i)), mkItems(int64(i+1), 3, "G")); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Get(1, 1); !errors.Is(err, ErrVersionExpired) {
		t.Fatalf("expired: %v", err)
	}
	if _, err := s.Get(3, 1); err != nil {
		t.Fatalf("retained: %v", err)
	}
}
