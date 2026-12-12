package milllog

import (
	"errors"
	"fmt"
	"runtime"
	"sync"
	"sync/atomic"
	"testing"
)

// TestCompactIDReservationNoCollision 确定性验证 P0 修复的核心不变量：
// 段 ID 只增不复用、任意两个活动段/合并段 ID 互不相同。通过真实滚动
// 与真实压缩交错进行，断言全程没有 ID 碰撞，且数据完整。
func TestCompactIDReservationNoCollision(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 128, AutoCompact: false, DisableSync: true})
	defer l.Close()
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 12; i++ {
		if _, err := l.Append(sampleBatch(fmt.Sprintf("k%d", i), 2)); err != nil {
			t.Fatal(err)
		}
	}
	high := l.DurableHigh()
	for s := uint64(1); s <= high; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatal(err)
		}
	}

	// 第一轮真实压缩（验证压缩与滚动共用单调 ID 而不复用）。
	did, err := l.Compact()
	if err != nil || !did {
		t.Fatalf("first compact did=%v err=%v", did, err)
	}

	// 继续写入触发多次滚动，再做后续压缩。所有新 ID 都必须互不相同，
	// 且段集合内部无重复 ID。
	for round := 0; round < 3; round++ {
		for i := 0; i < 24; i++ {
			if _, err := l.Append(sampleBatch(fmt.Sprintf("r%d-%d", round, i), 2)); err != nil {
				t.Fatal(err)
			}
		}
		h := l.DurableHigh()
		wm, _ := l.Watermark("A")
		for s := wm + 1; s <= h; s++ {
			if err := l.Confirm("A", s); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := l.Compact(); err != nil {
			t.Fatalf("compact round %d: %v", round, err)
		}
		l.lock.RLock()
		seen := map[uint64]bool{}
		for _, s := range l.segments {
			if seen[s.id] {
				t.Fatalf("duplicate segment ID %d", s.id)
			}
			seen[s.id] = true
		}
		l.lock.RUnlock()
	}

	// 第一轮合并段若仍存在，其 ID 必须与所有后续段共存而无碰撞。
	// 原始序号 1..high 全部仍可读。
	for s := uint64(1); s <= high; s++ {
		if _, err := l.Read(s); err != nil {
			t.Fatalf("seq %d unreadable after interleaved compact/roll: %v", s, err)
		}
	}

	// nextID 严格大于所有在用 ID，无复用。
	l.lock.RLock()
	maxUsed := uint64(0)
	for _, s := range l.segments {
		if s.id > maxUsed {
			maxUsed = s.id
		}
	}
	nextID := l.nextID
	l.lock.RUnlock()
	if nextID <= maxUsed {
		t.Fatalf("ID accounting broken: nextID=%d maxUsed=%d", nextID, maxUsed)
	}
}

// TestConcurrentCompactAndRollNoLoss 高并发复现原 P0 的真实时序：
// 大量小段下持续写入（频繁滚动）与持续压缩并发，结束并重开后，
// 1..high 的每个序号都必须完整可读、不缺不重。
func TestConcurrentCompactAndRollNoLoss(t *testing.T) {
	l, dir := newTestLog(t, Options{SegmentMaxBytes: 256, AutoCompact: false, DisableSync: true})
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}

	const writers = 3
	const perWriter = 120
	var wg sync.WaitGroup
	var failCount int64

	// 持续压缩 goroutine。
	stopCompact := make(chan struct{})
	var cwg sync.WaitGroup
	cwg.Add(1)
	go func() {
		defer cwg.Done()
		for {
			select {
			case <-stopCompact:
				return
			default:
			}
			// 让 A 尽量追上，给压缩提供下界。
			h := l.DurableHigh()
			wm, _ := l.Watermark("A")
			for s := wm + 1; s <= h; s++ {
				_ = l.Confirm("A", s)
			}
			_, _ = l.Compact()
			runtime.Gosched() // 避免无压缩可做时忙等空转
		}
	}()

	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < perWriter; i++ {
				if _, err := l.Append(sampleBatch(fmt.Sprintf("w%d-%d", w, i), 2)); err != nil {
					atomic.AddInt64(&failCount, 1)
				}
			}
		}(w)
	}
	wg.Wait()
	close(stopCompact)
	cwg.Wait()

	if n := atomic.LoadInt64(&failCount); n != 0 {
		t.Fatalf("%d append failures", n)
	}
	total := uint64(writers * perWriter)
	if l.DurableHigh() != total {
		t.Fatalf("high=%d want %d", l.DurableHigh(), total)
	}

	// 进程内全量校验。
	verifySequence := func(t *testing.T, log *Log) {
		t.Helper()
		it, err := log.ReadFrom(1)
		if err != nil {
			t.Fatal(err)
		}
		defer it.Close()
		want := uint64(1)
		seen := make(map[uint64]bool)
		for {
			b, ok := it.Next()
			if !ok {
				break
			}
			if b.Seq != want {
				t.Fatalf("sequence gap/dup: want %d got %d", want, b.Seq)
			}
			if len(b.Records) != 2 {
				t.Fatalf("torn batch at %d", b.Seq)
			}
			seen[b.Seq] = true
			want++
		}
		if want-1 != total {
			t.Fatalf("verified %d batches, want %d", want-1, total)
		}
	}
	verifySequence(t, l)

	// 重开：这是原 P0 暴露数据丢失的关键步骤（内存 fd 失效后读磁盘）。
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}
	l2, err := Open(dir, Options{AutoCompact: false, DisableSync: true})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer l2.Close()
	if l2.DurableHigh() != total {
		t.Fatalf("high after reopen=%d want %d", l2.DurableHigh(), total)
	}
	verifySequence(t, l2)

	// 每个序号单独点查，确保没有隐藏在迭代器之外的空洞。
	for s := uint64(1); s <= total; s++ {
		if _, err := l2.Read(s); err != nil {
			if errors.Is(err, ErrNotDelivered) {
				t.Fatalf("DATA LOSS: seq %d missing after reopen", s)
			}
			t.Fatalf("read %d: %v", s, err)
		}
	}
}

// TestCompactReservationAdvancesNextID 用白盒方式确定性验证 P0 修复的
// 关键机制：Compact 选完受害段后，必须在持锁阶段就把 nextID 推进到
// 预留 ID 之后。这样压缩在锁外做 I/O 期间，任何并发滚动通过
// rollIfNeededLocked 拿到的 ID 都严格大于预留 ID，从机制上杜绝 rename
// 撞名覆盖活动段。
func TestCompactReservationAdvancesNextID(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 128, AutoCompact: false, DisableSync: true})
	defer l.Close()
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 12; i++ {
		if _, err := l.Append(sampleBatch(fmt.Sprintf("k%d", i), 2)); err != nil {
			t.Fatal(err)
		}
	}
	high := l.DurableHigh()
	for s := uint64(1); s <= high; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatal(err)
		}
	}

	l.lock.RLock()
	nextBefore := l.nextID
	// 找出将被压缩的受害段，预期合并段 ID 就是当前 nextID。
	expectedMergedID := l.nextID
	l.lock.RUnlock()

	if _, err := l.Compact(); err != nil {
		t.Fatalf("compact: %v", err)
	}

	// 压缩后 nextID 必须已经越过合并段 ID。
	l.lock.RLock()
	nextAfter := l.nextID
	mergedPresent := false
	for _, s := range l.segments {
		if s.id == expectedMergedID {
			mergedPresent = true
		}
	}
	l.lock.RUnlock()

	if !mergedPresent {
		t.Fatalf("merged segment with reserved ID %d not found", expectedMergedID)
	}
	if nextAfter != expectedMergedID+1 {
		t.Fatalf("nextID after compact=%d, want %d (reservation must advance under lock)",
			nextAfter, expectedMergedID+1)
	}
	if nextAfter <= nextBefore {
		t.Fatalf("nextID did not advance: before=%d after=%d", nextBefore, nextAfter)
	}

	// 现在触发滚动：新段 ID 必须严格大于已用的合并段 ID。
	for i := 0; i < 5000; i++ {
		if _, err := l.Append(sampleBatch(fmt.Sprintf("f%d", i), 2)); err != nil {
			t.Fatal(err)
		}
		l.lock.RLock()
		cur := l.active.id
		l.lock.RUnlock()
		if cur > expectedMergedID {
			return // 成功观察到滚动 ID 越过预留 ID
		}
	}
	t.Fatal("roll never produced an ID beyond the reserved compact ID")
}
