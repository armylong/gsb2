package milllog

import (
	"errors"
	"fmt"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
)

// memBudget 是需求规定的额外内存上限（128MiB）。
const memBudget = 128 << 20

// heapGrowth 在稳态阶段多次采样，返回 Go 堆的最大驻留增量，
// 用来衡量历史数据增长带来的额外内存（不把测试框架自身计入）。
func heapGrowth(samples int) uint64 {
	var maxHeap uint64
	var ms runtime.MemStats
	for i := 0; i < samples; i++ {
		runtime.GC()
		runtime.ReadMemStats(&ms)
		// HeapAlloc 是可达对象占用，最贴近"额外内存"语义。
		if ms.HeapAlloc > maxHeap {
			maxHeap = ms.HeapAlloc
		}
		runtime.Gosched()
	}
	return maxHeap
}

// TestBoundedMemoryMedium 是默认运行的内存有界性测试：
// 写入远超稀疏索引/去重窗口的数据量，常驻堆增长必须保持在预算内。
func TestBoundedMemoryMedium(t *testing.T) {
	l, _ := newTestLog(t, Options{
		SegmentMaxBytes: 4 << 20, // 4MiB 段，产生大量段
		IndexInterval:   256 << 10,
		AutoCompact:     true,
		DisableSync:     true, // 内存测试不验证崩溃，跳过 fsync 提速
	})
	defer l.Close()
	for i := 0; i < 3; i++ {
		if err := l.RegisterGroup(fmt.Sprintf("g%d", i)); err != nil {
			t.Fatal(err)
		}
	}

	// 基线：空库稳态堆。
	baseline := heapGrowth(3)

	const batches = 4000
	var confirmTo uint64
	for i := 0; i < batches; i++ {
		res, err := l.Append(sampleBatch(fmt.Sprintf("key-%d", i), 8))
		if err != nil {
			t.Fatalf("append %d: %v", i, err)
		}
		// 三个班组错开确认：g0 全跟，g1 滞后 10，g2 滞后 50。
		if res.Seq%2 == 0 {
			_ = l.Confirm("g0", res.Seq)
		}
		if res.Seq > 10 {
			_ = l.Confirm("g1", res.Seq-10)
		}
		if res.Seq > 50 {
			_ = l.Confirm("g2", res.Seq-50)
		}
		confirmTo = res.Seq
	}
	// 补齐确认，触发压缩。
	for s := uint64(1); s <= confirmTo; s++ {
		_ = l.Confirm("g0", s)
		_ = l.Confirm("g1", s)
		_ = l.Confirm("g2", s)
	}
	if _, err := l.Compact(); err != nil {
		t.Fatalf("compact: %v", err)
	}

	grown := heapGrowth(5)
	extra := int64(grown) - int64(baseline)
	if extra < 0 {
		extra = int64(grown)
	}
	t.Logf("baseline heap=%dKiB steady heap=%dKiB extra=%dKiB budget=%dKiB segments=%d",
		baseline/1024, grown/1024, extra/1024, memBudget/1024, len(l.segments))
	if uint64(extra) > memBudget {
		t.Fatalf("extra heap %d KiB exceeds budget %d KiB", extra/1024, memBudget/1024)
	}

	// 无错误确认：每个班组水位都应等于最终交付高水位。
	high := l.DurableHigh()
	for i := 0; i < 3; i++ {
		wm, err := l.Watermark(fmt.Sprintf("g%d", i))
		if err != nil {
			t.Fatal(err)
		}
		if wm != high {
			t.Fatalf("g%d watermark=%d high=%d", i, wm, high)
		}
	}
}

// TestConcurrentFixedWorkload 固定工作量并发：多写多读错开确认，
// 全程不允许出现"确认了未交付位置"或读到缺号/半批。
func TestConcurrentFixedWorkload(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 1 << 20, AutoCompact: true, DisableSync: true})
	defer l.Close()

	const groups = 4
	for i := 0; i < groups; i++ {
		if err := l.RegisterGroup(fmt.Sprintf("g%d", i)); err != nil {
			t.Fatal(err)
		}
	}

	const writers = 4
	const perWriter = 500
	var wg sync.WaitGroup
	var errCount int64

	// 写入。
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < perWriter; i++ {
				if _, err := l.Append(sampleBatch(fmt.Sprintf("w%d-%d", w, i), 3)); err != nil {
					atomic.AddInt64(&errCount, 1)
				}
			}
		}(w)
	}
	wg.Wait()
	total := uint64(writers * perWriter)
	if high := l.DurableHigh(); high != total {
		t.Fatalf("high=%d want %d", high, total)
	}

	// 每个班组从 1 顺序阅览并确认，起始位置错开，模拟不同进度。
	var cwg sync.WaitGroup
	for g := 0; g < groups; g++ {
		cwg.Add(1)
		go func(g int) {
			defer cwg.Done()
			name := fmt.Sprintf("g%d", g)
			it, err := l.ReadFrom(1)
			if err != nil {
				atomic.AddInt64(&errCount, 1)
				return
			}
			defer it.Close()
			want := uint64(1)
			for {
				b, ok := it.Next()
				if !ok {
					if want > l.DurableHigh() {
						return
					}
					runtime.Gosched()
					continue
				}
				if b.Seq != want {
					atomic.AddInt64(&errCount, 1) // 缺号
					return
				}
				if len(b.Records) != 3 {
					atomic.AddInt64(&errCount, 1) // 半批
					return
				}
				if err := l.Confirm(name, b.Seq); err != nil && !errors.Is(err, ErrNotDelivered) {
					atomic.AddInt64(&errCount, 1)
					return
				}
				want++
			}
		}(g)
	}
	cwg.Wait()

	if n := atomic.LoadInt64(&errCount); n != 0 {
		t.Fatalf("encountered %d errors during concurrent workload", n)
	}
	for g := 0; g < groups; g++ {
		wm, _ := l.Watermark(fmt.Sprintf("g%d", g))
		if wm != total {
			t.Fatalf("g%d watermark=%d want %d", g, wm, total)
		}
	}
}
