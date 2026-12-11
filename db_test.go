package transitstore_test

import (
	"errors"
	"path/filepath"
	"testing"

	ts "transitstore"
)

func openTempDB(t *testing.T) *ts.DB {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "db")
	db, err := ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func mustCommit(t *testing.T, ed *ts.Editor, cs *ts.ChangeSet) ts.Receipt {
	t.Helper()
	rc, err := ed.Commit(cs)
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	return rc
}

func TestPublishAndPointRead(t *testing.T) {
	db := openTempDB(t)

	ed := editHead(t, db)
	cs := ts.NewChangeSet()
	must(t, cs.UpsertStop(ts.Stop{ID: "s1", Name: "鼓楼"}))
	must(t, cs.UpsertStop(ts.Stop{ID: "s2", Name: "新街口"}))
	must(t, cs.UpsertRoute(ts.Route{ID: "r1", Name: "1路", StopIDs: []string{"s1", "s2"}}))
	must(t, cs.UpsertConnection(ts.Connection{ID: "c1", FromID: "s1", ToID: "s2"}))
	rc := mustCommit(t, ed, cs)
	if rc.Revision != 1 || rc.ChangeCount != 4 || rc.Fingerprint == "" {
		t.Fatalf("bad receipt: %+v", rc)
	}

	v, err := db.View(1)
	if err != nil {
		t.Fatal(err)
	}
	defer v.Close()
	if err := v.CheckIntegrity(); err != nil {
		t.Fatalf("integrity: %v", err)
	}
	s, ok, err := v.Stop("s1")
	if err != nil || !ok || s.Name != "鼓楼" {
		t.Fatalf("stop read: %+v ok=%v err=%v", s, ok, err)
	}
	r, ok, _ := v.Route("r1")
	if !ok || len(r.StopIDs) != 2 || r.StopIDs[1] != "s2" {
		t.Fatalf("route read: %+v", r)
	}
	c, ok, _ := v.Connection("c1")
	if !ok || c.FromID != "s1" || c.ToID != "s2" {
		t.Fatalf("connection read: %+v", c)
	}
}

func TestRenameAndTemporaryRemoval(t *testing.T) {
	db := openTempDB(t)
	seedStops(t, db, "s1", "s2")

	// 第二次发布：站点改名。
	ed := editHead(t, db)
	cs := ts.NewChangeSet()
	must(t, cs.UpsertStop(ts.Stop{ID: "s1", Name: "鼓楼（西）"}))
	rc := mustCommit(t, ed, cs)

	v2, _ := db.View(rc.Revision)
	s, ok, _ := v2.Stop("s1")
	v2.Close()
	if !ok || s.Name != "鼓楼（西）" {
		t.Fatalf("rename not visible: %+v", s)
	}

	// 旧版本仍能读到旧名字。
	v1, _ := db.View(1)
	old, ok, _ := v1.Stop("s1")
	v1.Close()
	if !ok || old.Name != "s1-name" {
		t.Fatalf("old version changed: %+v", old)
	}

	// 第三次发布：临时移走 s2，引用它的线路必须一起处理，否则拒绝发布。
	ed = editHead(t, db)
	cs = ts.NewChangeSet()
	must(t, cs.RemoveStop("s2"))
	if _, err := ed.Commit(cs); !errors.Is(err, ts.ErrReferentialIntegrity) {
		t.Fatalf("expected referential error, got %v", err)
	}

	// 合法做法：同时把线路改为只剩 s1，再移走 s2。
	cs = ts.NewChangeSet()
	must(t, cs.UpsertRoute(ts.Route{ID: "r1", Name: "1路", StopIDs: []string{"s1"}}))
	must(t, cs.RemoveStop("s2"))
	rc = mustCommit(t, ed, cs)
	v3, _ := db.View(rc.Revision)
	defer v3.Close()
	if _, ok, err := v3.Stop("s2"); err != nil || ok {
		t.Fatalf("removed stop still visible, ok=%v err=%v", ok, err)
	}
	if err := v3.CheckIntegrity(); err != nil {
		t.Fatalf("integrity after removal: %v", err)
	}
}

func TestReferentialIntegrityRejectsMissingStop(t *testing.T) {
	db := openTempDB(t)
	ed := editHead(t, db)
	cs := ts.NewChangeSet()
	must(t, cs.UpsertStop(ts.Stop{ID: "s1", Name: "a"}))
	must(t, cs.UpsertRoute(ts.Route{ID: "r1", Name: "r", StopIDs: []string{"s1", "ghost"}}))
	if _, err := ed.Commit(cs); !errors.Is(err, ts.ErrReferentialIntegrity) {
		t.Fatalf("got %v", err)
	}
	if db.Head() != 0 {
		t.Fatalf("failed commit must not create a revision, head=%d", db.Head())
	}
}

func TestConcurrentEditorsDisjointSucceed(t *testing.T) {
	db := openTempDB(t)
	seedStops(t, db, "s1", "s2", "s3", "s4")

	edA := editHead(t, db)
	edB := editHead(t, db)
	csA := ts.NewChangeSet()
	must(t, csA.UpsertRoute(ts.Route{ID: "rA", Name: "A", StopIDs: []string{"s1", "s2"}}))
	csB := ts.NewChangeSet()
	must(t, csB.UpsertRoute(ts.Route{ID: "rB", Name: "B", StopIDs: []string{"s3", "s4"}}))

	rcA := mustCommit(t, edA, csA)
	rcB := mustCommit(t, edB, csB) // 键集合不相交，顺序提交都应成功
	if rcA.Revision+1 != rcB.Revision {
		t.Fatalf("revisions not consecutive: %d %d", rcA.Revision, rcB.Revision)
	}
	v, _ := db.View(db.Head())
	defer v.Close()
	if _, ok, _ := v.Route("rA"); !ok {
		t.Fatal("rA missing")
	}
	if _, ok, _ := v.Route("rB"); !ok {
		t.Fatal("rB missing")
	}
}

func TestConcurrentEditorsConflictRejected(t *testing.T) {
	db := openTempDB(t)
	seedStops(t, db, "s1")

	edA := editHead(t, db)
	edB := editHead(t, db)
	csA := ts.NewChangeSet()
	must(t, csA.UpsertStop(ts.Stop{ID: "s1", Name: "A 改名"}))
	csB := ts.NewChangeSet()
	must(t, csB.UpsertStop(ts.Stop{ID: "s1", Name: "B 改名"}))

	mustCommit(t, edA, csA)
	if _, err := edB.Commit(csB); !errors.Is(err, ts.ErrConflict) {
		t.Fatalf("expected conflict, got %v", err)
	}

	// B 重新基于最新版本编辑即可成功。
	edB2 := editHead(t, db)
	csB2 := ts.NewChangeSet()
	must(t, csB2.UpsertStop(ts.Stop{ID: "s1", Name: "B 再改名"}))
	rc := mustCommit(t, edB2, csB2)
	v, _ := db.View(rc.Revision)
	s, ok, _ := v.Stop("s1")
	v.Close()
	if !ok || s.Name != "B 再改名" {
		t.Fatalf("rebased edit lost: %+v", s)
	}
}

func TestBlindConcurrentWriteToSameKeyConflicts(t *testing.T) {
	db := openTempDB(t)
	seedStops(t, db, "s1", "s2")

	// 两个编辑器都不读取任何对象，直接写同一个全新键（盲写）。
	edA := editHead(t, db)
	edB := editHead(t, db)
	csA := ts.NewChangeSet()
	must(t, csA.UpsertStop(ts.Stop{ID: "new", Name: "A 版"}))
	csB := ts.NewChangeSet()
	must(t, csB.UpsertStop(ts.Stop{ID: "new", Name: "B 版"}))

	mustCommit(t, edA, csA)
	if _, err := edB.Commit(csB); !errors.Is(err, ts.ErrConflict) {
		t.Fatalf("blind write must conflict, got %v", err)
	}
	v, _ := db.View(db.Head())
	s, ok, _ := v.Stop("new")
	v.Close()
	if !ok || s.Name != "A 版" {
		t.Fatalf("confirmed publish overwritten: %+v", s)
	}
}

func TestCrossLineQueriesShareOneRevision(t *testing.T) {
	db := openTempDB(t)
	seedStops(t, db, "s1", "s2")
	ed := editHead(t, db)
	cs := ts.NewChangeSet()
	must(t, cs.UpsertRoute(ts.Route{ID: "r1", Name: "1", StopIDs: []string{"s1"}}))
	must(t, cs.UpsertRoute(ts.Route{ID: "r2", Name: "2", StopIDs: []string{"s2"}}))
	rc := mustCommit(t, ed, cs)

	v, _ := db.View(rc.Revision)
	defer v.Close()
	page, err := v.List("route", 10, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Routes) != 2 || page.Routes[0].ID != "r1" || page.Routes[1].ID != "r2" {
		t.Fatalf("cross-line page wrong: %+v", page.Routes)
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func editHead(t *testing.T, db *ts.DB) *ts.Editor {
	t.Helper()
	ed, err := db.EditHead()
	if err != nil {
		t.Fatalf("EditHead: %v", err)
	}
	return ed
}

// seedStops 发布一个含给定站点与引用前两站的线路 r1 的基线版本。
func seedStops(t *testing.T, db *ts.DB, ids ...string) {
	t.Helper()
	ed := editHead(t, db)
	cs := ts.NewChangeSet()
	for _, id := range ids {
		must(t, cs.UpsertStop(ts.Stop{ID: id, Name: id + "-name"}))
	}
	if len(ids) >= 2 {
		must(t, cs.UpsertRoute(ts.Route{ID: "r1", Name: "1路", StopIDs: ids[:2]}))
	}
	mustCommit(t, ed, cs)
}
