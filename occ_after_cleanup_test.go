package transitstore_test

import (
	"errors"
	"path/filepath"
	"testing"

	ts "transitstore"
)

// TestOCCAfterCleanupAndReopen 验证：历史清理并跨进程重开后，
// 对“自基线起未再变化的老键”的并发冲突检测仍然正确。
//
// 被回收修订的 Commit 在重放时被跳过，其键不在 lastRev 索引中；
// 但 OCC 判据 lastRev>baseRev 仍须拦住两个同基线编辑器的并发写。
func TestOCCAfterCleanupAndReopen(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "db")
	db, err := ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatal(err)
	}
	seedStops(t, db, "s1", "s2", "s3")

	// 多做几次发布并滚动清理，把最早修订回收掉。
	for i := 0; i < 6; i++ {
		ed, err := db.EditHead()
		if err != nil {
			t.Fatal(err)
		}
		cs := ts.NewChangeSet()
		must(t, cs.UpsertStop(ts.Stop{ID: "s3", Name: "s3-v"}))
		if _, err := ed.Commit(cs); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Pin("anchor", db.Head()); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Cleanup(); err != nil {
		t.Fatal(err)
	}
	floor, head := db.RetainedRevisions()
	if floor <= 1 {
		t.Fatalf("cleanup did not advance floor: %d", floor)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	// 重开：老键 s1 来自被回收修订，lastRev 中可能没有它。
	db2, err := ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if db2.Head() != head {
		t.Fatalf("head changed: %d -> %d", head, db2.Head())
	}
	v, err := db2.View(head)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, _ := v.Stop("s1"); !ok {
		t.Fatal("old stop s1 lost after cleanup+reopen")
	}
	v.Close()

	// 两个同基线编辑器读取老键 s1 后并发改名，第二个必须冲突。
	edA, err := db2.EditHead()
	if err != nil {
		t.Fatal(err)
	}
	edB, err := db2.EditHead()
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, err := edA.ReadStop("s1"); err != nil || !ok {
		t.Fatalf("edA read s1: ok=%v err=%v", ok, err)
	}
	if _, ok, err := edB.ReadStop("s1"); err != nil || !ok {
		t.Fatalf("edB read s1: ok=%v err=%v", ok, err)
	}
	csA := ts.NewChangeSet()
	must(t, csA.UpsertStop(ts.Stop{ID: "s1", Name: "A"}))
	csB := ts.NewChangeSet()
	must(t, csB.UpsertStop(ts.Stop{ID: "s1", Name: "B"}))
	if _, err := edA.Commit(csA); err != nil {
		t.Fatalf("edA commit: %v", err)
	}
	if _, err := edB.Commit(csB); !errors.Is(err, ts.ErrConflict) {
		t.Fatalf("post-cleanup concurrent write must conflict, got %v", err)
	}
}
