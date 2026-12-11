package rigging

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// 要求5: 清理历史后, 打开着的旧查阅版本内容不变, 旧回执(含已撤销的)仍可查。
func TestCleanupKeepsSnapshotAndReceipts(t *testing.T) {
	s := openTemp(t, nil)
	for i := 0; i < 100; i++ {
		id := fmt.Sprintf("seed-%d", i)
		if _, err := s.Apply(id, []Position{pos("A", fmt.Sprintf("p%d", i), 0, 10)}); err != nil {
			t.Fatal(err)
		}
	}
	sn := s.Snapshot() // 上一班的查阅版本
	defer sn.Close()

	// 现班继续: 撤一半, 新占一批, 然后清理历史。
	for i := 0; i < 50; i++ {
		if _, err := s.Cancel(fmt.Sprintf("seed-%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 30; i++ {
		if _, err := s.Apply(fmt.Sprintf("new-%d", i),
			[]Position{pos("B", fmt.Sprintf("p%d", i), 0, 10)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Cleanup(); err != nil {
		t.Fatalf("cleanup: %v", err)
	}

	// 旧版本翻页: 还是上一班的 100 张单, 一张不多一张不少。
	var got int
	cursor := ""
	for {
		page, next, err := sn.ListBookings("A", cursor, 7)
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range page {
			if len(b.ReqID) < 5 || b.ReqID[:5] != "seed-" {
				t.Fatalf("stale snapshot leaked non-seed booking: %+v", b)
			}
		}
		got += len(page)
		if next == "" {
			break
		}
		cursor = next
	}
	if got != 100 {
		t.Fatalf("stale snapshot after cleanup: got %d bookings, want 100", got)
	}
	// 旧版本里 seed-0 仍是 confirmed; 现查是 cancelled; 两种回执都落盘可查。
	if r, _ := sn.Query("seed-0"); r == nil || r.Status != StatusConfirmed {
		t.Fatalf("stale receipt after cleanup: %+v", r)
	}
	if r, _ := s.Query("seed-0"); r == nil || r.Status != StatusCancelled {
		t.Fatalf("cancelled receipt after cleanup: %+v", r)
	}
	if r, _ := s.Query("new-5"); r == nil || r.Status != StatusConfirmed {
		t.Fatalf("new receipt after cleanup: %+v", r)
	}
	// 清理后库继续可用。
	if r, _ := s.Apply("post", []Position{pos("A", "p0", 0, 10)}); r.Status != StatusConfirmed {
		t.Fatalf("cancelled point should be free after cleanup")
	}
}

func dirSize(t *testing.T, dir string) int64 {
	t.Helper()
	var total int64
	err := filepath.Walk(dir, func(_ string, info os.FileInfo, err error) error {
		if err == nil && !info.IsDir() {
			total += info.Size()
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	return total
}

func heapAlloc() uint64 {
	runtime.GC()
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return m.HeapAlloc
}

// 要求5: 占用历史超过 1GB 时, 运行中的额外内存不超过 96MB,
// 且已打开的旧单(快照)仍可翻阅。
func TestMemoryBoundWithHugeHistory(t *testing.T) {
	if testing.Short() {
		t.Skip("1GB history test skipped in -short mode")
	}
	dir := t.TempDir()
	// NoSync 仅用于批量造数; 持久性路径由其他测试覆盖。
	s, err := Open(dir, &Options{NoSync: true})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// 上一班: 先占 500 个吊点, 留下一个打开着的查阅版本。
	for i := 0; i < 500; i++ {
		if _, err := s.Apply(fmt.Sprintf("seed-%d", i),
			[]Position{pos("A", fmt.Sprintf("p%d", i), 0, 10)}); err != nil {
			t.Fatal(err)
		}
	}
	sn0 := s.Snapshot()
	defer sn0.Close()

	baseHeap := heapAlloc()
	t.Logf("baseline heap: %.1f MB", float64(baseHeap)/float64(1<<20))

	// 持续申请+撤销, 造出超过 1GB 的占用历史。
	// 每轮 200 个吊点: 先同一时段一起占, 再一起撤, 窗口循环复用。
	const points = 200
	var maxHeap uint64
	window := int64(0)
	for {
		window++
		start := window * 2
		for p := 0; p < points; p++ {
			id := fmt.Sprintf("w%d-p%d", window, p)
			if _, err := s.Apply(id, []Position{
				pos("B", fmt.Sprintf("p%d", p), start, start+1),
				pos("C", fmt.Sprintf("p%d", p), start, start+1),
			}); err != nil {
				t.Fatal(err)
			}
		}
		for p := 0; p < points; p++ {
			if _, err := s.Cancel(fmt.Sprintf("w%d-p%d", window, p)); err != nil {
				t.Fatal(err)
			}
		}
		if window%200 == 0 {
			if h := heapAlloc(); h > maxHeap {
				maxHeap = h
			}
			if dirSize(t, dir) > 1<<30 {
				break
			}
		}
	}
	sizeBefore := dirSize(t, dir)
	t.Logf("history size before cleanup: %.2f GB (%d windows)", float64(sizeBefore)/float64(1<<30), window)

	// 清理历史(合并回执段、检查点、截断 WAL), 旧快照保持打开。
	if err := s.Cleanup(); err != nil {
		t.Fatal(err)
	}
	finalHeap := heapAlloc()
	if finalHeap > maxHeap {
		maxHeap = finalHeap
	}
	extra := int64(maxHeap) - int64(baseHeap)
	t.Logf("peak extra heap: %.1f MB", float64(extra)/float64(1<<20))
	if extra > 96<<20 {
		t.Fatalf("extra memory %.1f MB exceeds 96 MB budget", float64(extra)/float64(1<<20))
	}

	// 旧查阅版本仍然能翻到上一班的 500 张单。
	var got int
	cursor := ""
	for {
		page, next, err := sn0.ListBookings("A", cursor, 64)
		if err != nil {
			t.Fatal(err)
		}
		got += len(page)
		if next == "" {
			break
		}
		cursor = next
	}
	if got != 500 {
		t.Fatalf("old snapshot after 1GB history + cleanup: got %d bookings, want 500", got)
	}
	// 历史第一张单、中间某张已撤的单, 回执都还能查。
	if r, _ := s.Query("w1-p0"); r == nil || r.Status != StatusCancelled {
		t.Fatalf("oldest receipt lost: %+v", r)
	}
	mid := fmt.Sprintf("w%d-p0", window/2)
	if r, _ := s.Query(mid); r == nil || r.Status != StatusCancelled {
		t.Fatalf("mid-history receipt lost: %+v", r)
	}
	if r, _ := s.Query("seed-1"); r == nil || r.Status != StatusConfirmed {
		t.Fatalf("seed receipt lost: %+v", r)
	}
	// 库还能继续正常工作。
	if r, _ := s.Apply("after-all", []Position{pos("B", "p0", 2, 3)}); r.Status != StatusConfirmed {
		t.Fatalf("store not usable after cleanup: %+v", r)
	}
}
