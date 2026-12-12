//go:build stress

// 大规模压力测试，默认不运行。手动执行：
//
//	go test -tags=stress -run TestLargeHistory2GB -v -timeout 2h .
//
// 验证需求第 5 条：历史达到 2GB、多班组固定工作量读写并错开确认、
// 进程经历中断后恢复的场景下，正常服务阶段无错误确认且额外内存有界。
package milllog

import (
	"errors"
	"fmt"
	"runtime"
	"sync/atomic"
	"testing"
)

func TestLargeHistory2GB(t *testing.T) {
	dir := t.TempDir()
	opt := Options{
		SegmentMaxBytes: 64 << 20,
		IndexInterval:   256 << 10,
		AutoCompact:     true,
		DisableSync:     true,
	}
	l, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	const groups = 4
	for i := 0; i < groups; i++ {
		if err := l.RegisterGroup(fmt.Sprintf("g%d", i)); err != nil {
			t.Fatal(err)
		}
	}

	// 每条记录 ~1KB，每批 8 条，约 8.6KB/批；足够多的批次累积到 2GB。
	rec := Record{Station: "press-section", Data: make([]byte, 1024), EventAt: 1}
	const targetBytes int64 = 2 << 30
	var written int64
	var batches uint64
	var confirmErr int64

	baseline := readHeap()

	for written < targetBytes {
		b := Batch{Records: make([]Record, 8)}
		for i := range b.Records {
			b.Records[i] = rec
		}
		res, err := l.Append(b)
		if err != nil {
			t.Fatalf("append: %v", err)
		}
		written += int64(8 * (1024 + recordFixedHeader))
		batches = res.Seq

		// 四个班组错开确认：g0 紧跟，g1 滞后 32，g2 滞后 256，g3 滞后 1024。
		lags := []uint64{0, 32, 256, 1024}
		for gi, lag := range lags {
			s := res.Seq - lag
			if s >= 1 && s <= l.DurableHigh() {
				if err := l.Confirm(fmt.Sprintf("g%d", gi), s); err != nil &&
					!errors.Is(err, ErrNotDelivered) {
					atomic.AddInt64(&confirmErr, 1)
				}
			}
		}
	}

	heapAfter := readHeap()
	extra := int64(heapAfter) - int64(baseline)
	if extra < 0 {
		extra = int64(heapAfter)
	}
	t.Logf("history=%dMiB batches=%d segments=%d extraHeap=%dKiB budget=%dKiB",
		written>>20, batches, len(l.segments), extra/1024, memBudget/1024)
	if uint64(extra) > memBudget {
		t.Fatalf("extra heap %d KiB > budget %d KiB", extra/1024, memBudget/1024)
	}
	if n := atomic.LoadInt64(&confirmErr); n != 0 {
		t.Fatalf("%d erroneous confirmations", n)
	}

	// 进程中断恢复：干净关闭再重开（撕裂半批由 crash_test 的 SIGKILL
	// 子进程专门覆盖），全量顺序校验无缺号、无半批。
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	l2, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	defer l2.Close()
	if l2.DurableHigh() != batches {
		t.Fatalf("high after reopen=%d want %d", l2.DurableHigh(), batches)
	}
	it, err := l2.ReadFrom(1)
	if err != nil {
		t.Fatal(err)
	}
	var want uint64 = 1
	for {
		b, ok := it.Next()
		if !ok {
			break
		}
		if b.Seq != want {
			t.Fatalf("gap: want %d got %d", want, b.Seq)
		}
		if len(b.Records) != 8 {
			t.Fatalf("torn batch at %d", b.Seq)
		}
		want++
	}
	it.Close()
	if want-1 != batches {
		t.Fatalf("verified %d batches, want %d", want-1, batches)
	}
}

func readHeap() uint64 {
	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return ms.HeapAlloc
}
