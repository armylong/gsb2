package transitstore_test

import (
	"fmt"
	"math/rand"
	"path/filepath"
	"runtime"
	"testing"

	ts "transitstore"
	"transitstore/internal/workorder"
)

// TestReplay800k 是要求 5 的端到端验证：
//   - 生成 80 万条站序变更的可重放工单；
//   - 两个绘图班在各自独立的库上重放，结果版本与报表必须一致；
//   - 重放过程中持续保留+清理，外部报表始终落在保留版本上；
//   - 打开任意保留版本的额外堆内存增量不超过 128MiB。
func TestReplay800k(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping 800k replay in short mode")
	}
	const changes = 800_000
	ticketPath := filepath.Join(t.TempDir(), "ticket.tswo")
	generateTicket(t, ticketPath, changes, 64, 4096)

	cacheBytes := 32 * 1024 * 1024
	reportA := runCrew(t, "crewA", ticketPath, cacheBytes)
	reportB := runCrew(t, "crewB", ticketPath, cacheBytes)

	if reportA.Operations != changes || reportB.Operations != changes {
		t.Fatalf("op count A=%d B=%d want %d", reportA.Operations, reportB.Operations, changes)
	}
	if reportA.EndRev != reportB.EndRev || reportA.Publishes != reportB.Publishes {
		t.Fatalf("crews diverged: A=%+v B=%+v", reportA, reportB)
	}
	if reportA.FinalFloor != reportB.FinalFloor {
		t.Fatalf("floor differs: %d vs %d", reportA.FinalFloor, reportB.FinalFloor)
	}
	t.Logf("replay: ops=%d publishes=%d revs=[%d..%d] floor=%d",
		reportA.Operations, reportA.Publishes, reportA.StartRev, reportA.EndRev, reportA.FinalFloor)
}

// runCrew 在独立目录建库、播种、重放，并返回汇总报表。
func runCrew(t *testing.T, name, ticket string, cacheBytes int) ts.ReplayReport {
	t.Helper()
	dir := filepath.Join(t.TempDir(), name)
	db, err := ts.Open(dir, ts.Options{CacheBytes: cacheBytes})
	if err != nil {
		t.Fatal(err)
	}
	seedBaseline(t, db)

	// 记录每次发布回执，重放后逐条核对，证明报表与发布严格同版。
	var receipts []ts.Receipt
	report, err := db.ReplayWorkOrder(ticket, ts.ReplayOptions{
		BatchSize: 2048,
		PinEvery:  16,
		OnPublish: func(rc ts.Receipt) { receipts = append(receipts, rc) },
	})
	if err != nil {
		t.Fatalf("%s replay: %v", name, err)
	}

	// 内存约束：打开一个仍保留版本（非 head）的视图，强制多块读取后
	// 测量堆增量；块缓存 32MiB + 视图工作集，必须低于 128MiB。
	floor, _ := db.RetainedRevisions()
	runtime.GC()
	var before runtime.MemStats
	runtime.ReadMemStats(&before)

	v, err := db.View(floor)
	if err != nil {
		t.Fatalf("%s view floor: %v", name, err)
	}
	pageTotal := 0
	cursor := ""
	for {
		page, err := v.List("route", 256, cursor)
		if err != nil {
			t.Fatalf("%s paging: %v", name, err)
		}
		pageTotal += len(page.Routes)
		if page.Next == "" {
			break
		}
		cursor = page.Next
	}
	runtime.GC()
	var after runtime.MemStats
	runtime.ReadMemStats(&after)
	v.Close()

	delta := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	const limit = 128 * 1024 * 1024
	if delta > limit {
		t.Fatalf("%s retained-view heap delta %d exceeds 128MiB", name, delta)
	}
	t.Logf("%s: retained-view routes=%d heap delta=%dMiB pins=%d",
		name, pageTotal, delta/(1024*1024), len(db.Pins()))

	// 报表核对：每个回执在当前库仍可验证；未保留版本必须明确报错。
	for _, rc := range receipts {
		if rc.Revision >= floor {
			if err := db.VerifyReceipt(rc); err != nil {
				t.Fatalf("%s verify rev %d: %v", name, rc.Revision, err)
			}
		}
	}
	if report.StartRev > 0 {
		if _, err := db.View(report.StartRev); err == nil {
			t.Fatalf("%s: dropped start rev still readable", name)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	return report
}

// generateTicket 用确定性随机源生成工单，站点池大小可配置。
func generateTicket(t *testing.T, path string, n, routes int, stopPool int) {
	t.Helper()
	w, err := workorder.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	rng := rand.New(rand.NewSource(20261212))
	for i := 0; i < n; i++ {
		op := workorder.Op(1 + rng.Intn(int(workorder.OpSwapStops)))
		c := workorder.Change{
			Op:      op,
			RouteID: fmt.Sprintf("route-%04d", rng.Intn(routes)),
		}
		switch op {
		case workorder.OpInsertStop, workorder.OpRemoveStop, workorder.OpMoveStop:
			c.StopID = fmt.Sprintf("stop-%05d", rng.Intn(stopPool))
			c.Position = int32(rng.Intn(70))
		case workorder.OpSwapStops:
			c.StopID = fmt.Sprintf("stop-%05d", rng.Intn(stopPool))
			c.StopID2 = fmt.Sprintf("stop-%05d", rng.Intn(stopPool))
		}
		if err := w.Append(c); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
}

// seedBaseline 发布站点池与初始线路。
func seedBaseline(t *testing.T, db *ts.DB) {
	t.Helper()
	const routes, stopsPerRoute, stopPool = 64, 64, 4096
	ed, err := db.EditHead()
	if err != nil {
		t.Fatal(err)
	}
	cs := ts.NewChangeSet()
	for s := 0; s < stopPool; s++ {
		id := fmt.Sprintf("stop-%05d", s)
		if err := cs.UpsertStop(ts.Stop{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	for r := 0; r < routes; r++ {
		rid := fmt.Sprintf("route-%04d", r)
		ids := make([]string, stopsPerRoute)
		for k := range ids {
			ids[k] = fmt.Sprintf("stop-%05d", (r*7+k*13)%stopPool)
		}
		// UpsertRoute 拒绝站序内重复，去重后补足。
		ids = uniqueStops(ids, stopPool)
		if err := cs.UpsertRoute(ts.Route{ID: rid, Name: rid, StopIDs: ids}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := ed.Commit(cs); err != nil {
		t.Fatal(err)
	}
}

func uniqueStops(ids []string, pool int) []string {
	seen := make(map[string]bool, len(ids))
	out := ids[:0]
	n := 0
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	for len(out) < len(ids) {
		id := fmt.Sprintf("stop-%05d", n%pool)
		n++
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}
