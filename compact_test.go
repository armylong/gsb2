package milllog

import (
	"errors"
	"fmt"
	"sync"
	"testing"
)

// 制造跨多段的数据，返回写入的批次数。
func writeAcrossSegments(t *testing.T, l *Log, batches int, keyPrefix string) int {
	t.Helper()
	for i := 0; i < batches; i++ {
		key := ""
		if keyPrefix != "" {
			key = fmt.Sprintf("%s-%d", keyPrefix, i)
		}
		if _, err := l.Append(sampleBatch(key, 3)); err != nil {
			t.Fatalf("append %d: %v", i, err)
		}
	}
	return batches
}

func countSegmentFiles(t *testing.T, l *Log) int {
	t.Helper()
	l.lock.RLock()
	n := len(l.segments)
	l.lock.RUnlock()
	return n
}

func TestCompactRespectsGroupFloor(t *testing.T) {
	l, dir := newTestLog(t, Options{SegmentMaxBytes: 256, AutoCompact: false, DisableSync: true})
	defer l.Close()

	writeAcrossSegments(t, l, 12, "wo")
	if n := countSegmentFiles(t, l); n < 3 {
		t.Fatalf("expected >=3 segments, got %d", n)
	}

	// 两个班组：A 全部确认，B 只确认到第 4 条（离线班组）。
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	if err := l.RegisterGroup("B"); err != nil {
		t.Fatal(err)
	}
	high := l.DurableHigh()
	for s := uint64(1); s <= high; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatal(err)
		}
	}
	for s := uint64(1); s <= 4; s++ {
		if err := l.Confirm("B", s); err != nil {
			t.Fatal(err)
		}
	}

	did, err := l.Compact()
	if err != nil {
		t.Fatalf("compact: %v", err)
	}
	if !did {
		t.Fatalf("compact should have merged something")
	}

	// 压缩后任何已交付批次仍可完整读出，特别是 B 还需要的 1..4。
	for s := uint64(1); s <= high; s++ {
		b, err := l.Read(s)
		if err != nil {
			t.Fatalf("read %d after compact: %v", s, err)
		}
		if len(b.Records) != 3 {
			t.Fatalf("batch %d lost records: %d", s, len(b.Records))
		}
	}

	// B 的水位必须保持 4（它需要的段没被删）。
	if wm, _ := l.Watermark("B"); wm != 4 {
		t.Fatalf("B watermark = %d, want 4", wm)
	}

	// 落盘重开：状态与数据都还在。
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	l2, err := Open(dir, Options{AutoCompact: false, DisableSync: true})
	if err != nil {
		t.Fatal(err)
	}
	defer l2.Close()
	if wm, _ := l2.Watermark("B"); wm != 4 {
		t.Fatalf("B watermark after reopen = %d", wm)
	}
	for s := uint64(1); s <= high; s++ {
		if _, err := l2.Read(s); err != nil {
			t.Fatalf("read %d after reopen: %v", s, err)
		}
	}
}

func TestCompactNothingBelowFloor(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 256, AutoCompact: false, DisableSync: true})
	defer l.Close()
	writeAcrossSegments(t, l, 10, "wo")
	// 没有任何注册班组：最低水位为 0，没有段的 maxSeq <= 0，压缩无操作。
	did, err := l.Compact()
	if err != nil {
		t.Fatal(err)
	}
	if did {
		t.Fatalf("compact with no confirmations must be a no-op")
	}
}

func TestCompactIdempotentAndRepeated(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 200, AutoCompact: false, DisableSync: true})
	defer l.Close()
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	writeAcrossSegments(t, l, 15, "wo")
	high := l.DurableHigh()
	for s := uint64(1); s <= high; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatal(err)
		}
	}
	for round := 0; round < 3; round++ {
		if _, err := l.Compact(); err != nil {
			t.Fatalf("compact round %d: %v", round, err)
		}
	}
	for s := uint64(1); s <= high; s++ {
		if _, err := l.Read(s); err != nil {
			t.Fatalf("read %d: %v", s, err)
		}
	}
}

func TestCompactConcurrentReadWriteConfirm(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 512, AutoCompact: false, DisableSync: true})
	defer l.Close()
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	if err := l.RegisterGroup("B"); err != nil {
		t.Fatal(err)
	}

	// 预置一些历史并确认，制造可压缩段。
	writeAcrossSegments(t, l, 20, "pre")
	baseHigh := l.DurableHigh()
	for s := uint64(1); s <= baseHigh; s++ {
		_ = l.Confirm("A", s)
	}

	var wg sync.WaitGroup
	stop := make(chan struct{})
	var failures []error
	var failMu sync.Mutex
	recordErr := func(err error) {
		failMu.Lock()
		failures = append(failures, err)
		failMu.Unlock()
	}

	// 持续写入。
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			if _, err := l.Append(sampleBatch(fmt.Sprintf("live-%d", i), 2)); err != nil {
				recordErr(err)
				return
			}
		}
	}()

	// 持续顺序阅览（持有迭代器跨越压缩）。
	wg.Add(1)
	go func() {
		defer wg.Done()
		it, err := l.ReadFrom(1)
		if err != nil {
			recordErr(err)
			return
		}
		defer it.Close()
		seen := uint64(0)
		for {
			select {
			case <-stop:
				return
			default:
			}
			b, ok := it.Next()
			if ok {
				if b.Seq != seen+1 {
					recordErr(fmt.Errorf("read gap: got %d after %d", b.Seq, seen))
					return
				}
				if len(b.Records) != 2 && len(b.Records) != 3 {
					recordErr(fmt.Errorf("torn batch seq=%d records=%d", b.Seq, len(b.Records)))
					return
				}
				seen = b.Seq
			}
		}
	}()

	// 持续确认（B 跟随 A 的一部分）。
	wg.Add(1)
	go func() {
		defer wg.Done()
		next := uint64(1)
		for {
			select {
			case <-stop:
				return
			default:
			}
			if next <= l.DurableHigh() {
				if err := l.Confirm("B", next); err != nil && !errors.Is(err, ErrNotDelivered) {
					recordErr(err)
					return
				}
				next++
			}
		}
	}()

	// 多轮压缩。
	for round := 0; round < 5; round++ {
		// 先让 A 追上，给压缩制造下界。
		high := l.DurableHigh()
		wm, _ := l.Watermark("A")
		for s := wm + 1; s <= high; s++ {
			_ = l.Confirm("A", s)
		}
		if _, err := l.Compact(); err != nil {
			recordErr(err)
		}
	}

	close(stop)
	wg.Wait()
	for _, err := range failures {
		t.Errorf("concurrent failure: %v", err)
	}

	// 最终所有批次仍可顺序读出、无缺号。
	it, err := l.ReadFrom(1)
	if err != nil {
		t.Fatal(err)
	}
	defer it.Close()
	want := uint64(1)
	for {
		b, ok := it.Next()
		if !ok {
			break
		}
		if b.Seq != want {
			t.Fatalf("final sequence gap: want %d got %d", want, b.Seq)
		}
		want++
	}
	if want-1 != l.DurableHigh() {
		t.Fatalf("final read count %d != high %d", want-1, l.DurableHigh())
	}
}
