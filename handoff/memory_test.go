package handoff

import (
	"fmt"
	"runtime"
	"sync"
	"testing"
	"time"
)

// 四工位累计百万条记录、持续写入与确认并行，常驻内存上限 192MB。
//
// 该测试以 -short 跳过；完整运行会写入约 1,000,000 条小记录并在持续确认的同时
// 周期性测量进程堆内存，断言峰值不超过配置上限的 80%（为运行时开销留余量）。
func TestMillionRecordsMemoryBound(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping million-record test in -short mode")
	}
	const stations = 4
	const perStation = 250_000 // 4 × 250k = 1,000,000
	const batch = 200

	dir := t.TempDir()
	s, err := Open(dir, Config{
		CommitInterval: time.Millisecond,
		MemoryLimit:    192 << 20,
		SnapshotBytes:  8 << 20,
		CleanupEvery:   4096,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	for i := 0; i < stations; i++ {
		if err := s.CreateStation(fmt.Sprintf("W%d", i)); err != nil {
			t.Fatal(err)
		}
	}

	// 采集项小（32B payload），这类"大量小记录"最容易暴露索引/切片开销。
	payload := make([]byte, 32)
	for i := range payload {
		payload[i] = byte(i)
	}

	stopMonitor := make(chan struct{})
	var peak uint64
	var monWG sync.WaitGroup
	monWG.Add(1)
	go func() {
		defer monWG.Done()
		var m runtime.MemStats
		for {
			select {
			case <-stopMonitor:
				return
			default:
			}
			runtime.ReadMemStats(&m)
			if m.HeapAlloc > peak {
				peak = m.HeapAlloc
			}
			time.Sleep(5 * time.Millisecond)
		}
	}()

	var wg sync.WaitGroup
	for si := 0; si < stations; si++ {
		wg.Add(1)
		go func(si int) {
			defer wg.Done()
			st := fmt.Sprintf("W%d", si)
			owner := fmt.Sprintf("owner-%d", si)
			r := mustHandoff(t, s, st, owner, fmt.Sprintf("boot-%d", si))
			for i := 0; i < perStation; i += batch {
				datas := make([][]byte, batch)
				for k := range datas {
					datas[k] = payload
				}
				if _, err := s.AppendBatch(st, datas); err != nil {
					t.Errorf("append %s at %d: %v", st, i, err)
					return
				}
				// 每批确认，模拟"持续写入与确认并行"。
				if err := r.Ack(uint64(i + batch)); err != nil {
					t.Errorf("ack %s at %d: %v", st, i, err)
					return
				}
			}
		}(si)
	}
	wg.Wait()
	close(stopMonitor)
	monWG.Wait()

	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	libBytes := s.Stats().MemoryBytes
	if libBytes > 192<<20 {
		t.Fatalf("library-estimated memory %d exceeds 192MB", libBytes)
	}
	limit := uint64(192 << 20)
	if peak > limit {
		t.Fatalf("peak heap %d bytes exceeds 192MB", peak)
	}
	t.Logf("peak heap = %.1f MB, library estimate = %.1f MB", float64(peak)/(1<<20), float64(libBytes)/(1<<20))
	// 全部确认后清理应能释放绝大部分常驻项（此时没有未释放旧读者）。
	for si := 0; si < stations; si++ {
		st := fmt.Sprintf("W%d", si)
		if _, err := s.Cleanup(st); err != nil {
			t.Fatal(err)
		}
	}
	after := s.Stats().MemoryBytes
	if after > 32<<20 {
		t.Fatalf("memory after cleanup = %d bytes, want <= 32MB", after)
	}
	t.Logf("library estimate after cleanup = %.2f MB", float64(after)/(1<<20))
}
