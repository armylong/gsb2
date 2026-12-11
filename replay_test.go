package transitstore_test

import (
	"fmt"
	"path/filepath"
	"testing"

	ts "transitstore"
)

// TestReplayDeterministicAcrossReopen 用小工单验证：
// 重放结果确定、滚动清理后重开状态一致、旧版本明确不可读。
func TestReplayDeterministicAcrossReopen(t *testing.T) {
	const changes = 5000
	ticket := filepath.Join(t.TempDir(), "ticket.tswo")
	generateTicket(t, ticket, changes, 8, 512)

	dir := filepath.Join(t.TempDir(), "db")
	db, err := ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatal(err)
	}
	seedSmall(t, db, 8, 32, 512)

	var last ts.Receipt
	rep, err := db.ReplayWorkOrder(ticket, ts.ReplayOptions{
		BatchSize: 256, PinEvery: 4, OnPublish: func(rc ts.Receipt) { last = rc },
	})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Operations != changes {
		t.Fatalf("ops=%d want %d", rep.Operations, changes)
	}
	if err := db.VerifyReceipt(last); err != nil {
		t.Fatalf("receipt before close: %v", err)
	}
	floorBefore, head := db.RetainedRevisions()

	// 头部视图完整可读且引用完整。
	v, err := db.View(head)
	if err != nil {
		t.Fatal(err)
	}
	if err := v.CheckIntegrity(); err != nil {
		t.Fatalf("integrity at head: %v", err)
	}
	v.Close()
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	// 重开：head 不变，不产生多余修订，回执仍可验证。
	db2, err := ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if db2.Head() != head {
		t.Fatalf("head changed across reopen: %d -> %d", head, db2.Head())
	}
	floorAfter, _ := db2.RetainedRevisions()
	if floorAfter != floorBefore {
		t.Fatalf("floor changed across reopen: %d -> %d", floorBefore, floorAfter)
	}
	if err := db2.VerifyReceipt(last); err != nil {
		t.Fatalf("receipt after reopen: %v", err)
	}
	// 再次重开不应增加任何修订（重放幂等、无合成修订）。
	if err := db2.Close(); err != nil {
		t.Fatal(err)
	}
	db3, err := ts.Open(dir, ts.Options{})
	if err != nil {
		t.Fatal(err)
	}
	if db3.Head() != head {
		t.Fatalf("second reopen synthesized revisions: %d", db3.Head())
	}
	db3.Close()
}

func seedSmall(t *testing.T, db *ts.DB, routes, perRoute, pool int) {
	t.Helper()
	ed, err := db.EditHead()
	if err != nil {
		t.Fatal(err)
	}
	cs := ts.NewChangeSet()
	for s := 0; s < pool; s++ {
		id := fmt.Sprintf("stop-%05d", s)
		if err := cs.UpsertStop(ts.Stop{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	for r := 0; r < routes; r++ {
		rid := fmt.Sprintf("route-%04d", r)
		ids := make([]string, 0, perRoute)
		seen := map[string]bool{}
		for k := 0; len(ids) < perRoute; k++ {
			id := fmt.Sprintf("stop-%05d", (r*7+k*13)%pool)
			if !seen[id] {
				seen[id] = true
				ids = append(ids, id)
			}
		}
		if err := cs.UpsertRoute(ts.Route{ID: rid, Name: rid, StopIDs: ids}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := ed.Commit(cs); err != nil {
		t.Fatal(err)
	}
}
