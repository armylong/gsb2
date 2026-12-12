package milllog

import (
	"errors"
	"testing"
)

func appendN(t *testing.T, l *Log, n int) {
	t.Helper()
	for i := 0; i < n; i++ {
		if _, err := l.Append(sampleBatch("", 2)); err != nil {
			t.Fatalf("append %d: %v", i, err)
		}
	}
}

func TestConfirmContiguousWatermark(t *testing.T) {
	l, _ := newTestLog(t, Options{})
	defer l.Close()
	appendN(t, l, 10)

	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	// 顺序确认，水位连续推进。
	for s := uint64(1); s <= 10; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatalf("confirm %d: %v", s, err)
		}
		wm, _ := l.Watermark("A")
		if wm != s {
			t.Fatalf("after confirm %d, watermark=%d", s, wm)
		}
	}
	// 重复/回退确认幂等。
	if err := l.Confirm("A", 5); err != nil {
		t.Fatalf("idempotent confirm: %v", err)
	}
	// 未交付不能确认——确认号不允许跳格跨过没交付的记录。
	if err := l.Confirm("A", 11); !errors.Is(err, ErrNotDelivered) {
		t.Fatalf("confirm undelivered: %v", err)
	}
}

func TestConfirmOutOfOrderFillsGap(t *testing.T) {
	l, _ := newTestLog(t, Options{})
	defer l.Close()
	appendN(t, l, 8)
	if err := l.RegisterGroup("B"); err != nil {
		t.Fatal(err)
	}

	// 先确认 2、3（较晚的先到），水位必须停在 0。
	for _, s := range []uint64{2, 3} {
		if err := l.Confirm("B", s); err != nil {
			t.Fatal(err)
		}
	}
	if wm, _ := l.Watermark("B"); wm != 0 {
		t.Fatalf("watermark advanced across gap: %d", wm)
	}
	pending, _ := l.Pending("B")
	if len(pending) != 2 || pending[0] != 2 || pending[1] != 3 {
		t.Fatalf("pending = %v", pending)
	}

	// 补上 1，水位应连续跳到 3，缺口清空。
	if err := l.Confirm("B", 1); err != nil {
		t.Fatal(err)
	}
	if wm, _ := l.Watermark("B"); wm != 3 {
		t.Fatalf("watermark after gap fill = %d, want 3", wm)
	}
	if pending, _ := l.Pending("B"); len(pending) != 0 {
		t.Fatalf("pending not drained: %v", pending)
	}

	// 再确认 5，4 缺着，水位保持 3。
	if err := l.Confirm("B", 5); err != nil {
		t.Fatal(err)
	}
	if wm, _ := l.Watermark("B"); wm != 3 {
		t.Fatalf("watermark = %d, want 3", wm)
	}
	if err := l.Confirm("B", 4); err != nil {
		t.Fatal(err)
	}
	if wm, _ := l.Watermark("B"); wm != 5 {
		t.Fatalf("watermark = %d, want 5", wm)
	}
}

func TestConfirmGroupIsolationAndUnknown(t *testing.T) {
	l, _ := newTestLog(t, Options{})
	defer l.Close()
	appendN(t, l, 5)

	if err := l.Confirm("ghost", 1); !errors.Is(err, ErrEmptyGroup) {
		t.Fatalf("unknown group confirm: %v", err)
	}
	if err := l.RegisterGroup("X"); err != nil {
		t.Fatal(err)
	}
	if err := l.RegisterGroup("Y"); err != nil {
		t.Fatal(err)
	}
	_ = l.Confirm("X", 1)
	_ = l.Confirm("X", 2)
	_ = l.Confirm("Y", 1)

	if wm, _ := l.Watermark("X"); wm != 2 {
		t.Fatalf("X watermark = %d", wm)
	}
	if wm, _ := l.Watermark("Y"); wm != 1 {
		t.Fatalf("Y watermark = %d", wm)
	}
	groups, _ := l.Groups()
	if len(groups) != 2 {
		t.Fatalf("groups = %v", groups)
	}

	// 全局下界取最小水位：Y 只看到 1，压缩不能越过 1。
	if floor := l.groups.minWatermark(); floor != 1 {
		t.Fatalf("min watermark = %d, want 1", floor)
	}
}

func TestConfirmPersistenceAcrossReopen(t *testing.T) {
	l, dir := newTestLog(t, Options{})
	appendN(t, l, 6)
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	_ = l.Confirm("A", 1)
	_ = l.Confirm("A", 2)
	_ = l.Confirm("A", 4) // 3 缺着，水位停在 2
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	l2, err := Open(dir, Options{DisableSync: true})
	if err != nil {
		t.Fatal(err)
	}
	defer l2.Close()
	if wm, _ := l2.Watermark("A"); wm != 2 {
		t.Fatalf("watermark after reopen = %d, want 2", wm)
	}
	pending, _ := l2.Pending("A")
	if len(pending) != 1 || pending[0] != 4 {
		t.Fatalf("pending after reopen = %v", pending)
	}
	// 离线回来从水位续读。
	it, err := l2.ReadFrom(wm_(l2, "A") + 1)
	if err != nil {
		t.Fatal(err)
	}
	defer it.Close()
	b, ok := it.Next()
	if !ok || b.Seq != 3 {
		t.Fatalf("resume read = %+v ok=%v", b, ok)
	}
}

// TestConfirmPendingCap 验证非连续缺口达到上限时报错，且已有水位
// 与已收缺口不受影响。
func TestConfirmPendingCap(t *testing.T) {
	l, _ := newTestLog(t, Options{MaxPendingPerGroup: 3, DisableSync: true})
	defer l.Close()
	appendN(t, l, 10)
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	// 水位停在 0，依次确认 2、3、4，填满 3 个缺口。
	for _, s := range []uint64{2, 3, 4} {
		if err := l.Confirm("A", s); err != nil {
			t.Fatalf("confirm %d: %v", s, err)
		}
	}
	// 第 4 个缺口应被拒绝。
	if err := l.Confirm("A", 5); !errors.Is(err, ErrTooManyPending) {
		t.Fatalf("expected ErrTooManyPending, got %v", err)
	}
	if wm, _ := l.Watermark("A"); wm != 0 {
		t.Fatalf("watermark changed unexpectedly: %d", wm)
	}
	pending, _ := l.Pending("A")
	if len(pending) != 3 {
		t.Fatalf("pending = %v, want 3 entries", pending)
	}
	// 补上 1 后水位连续前进，缺口清空，又能继续确认。
	if err := l.Confirm("A", 1); err != nil {
		t.Fatalf("confirm gap fill: %v", err)
	}
	if wm, _ := l.Watermark("A"); wm != 4 {
		t.Fatalf("watermark = %d, want 4", wm)
	}
}

func wm_(l *Log, g string) uint64 {
	v, _ := l.Watermark(g)
	return v
}
