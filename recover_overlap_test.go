package milllog

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// TestRecoverOverlappingMergedSegment 直接模拟压缩 rename 已完成、
// 清单尚未切换、旧受害段仍在磁盘上的崩溃现场：合并段与受害段序号
// 区间重叠。重开必须恢复出完整且无重叠的段集合，数据不缺不重。
func TestRecoverOverlappingMergedSegment(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "log")

	// 第一段正常写入 1..6，分两个段，制造可合并的受害段。
	l, err := Open(dir, Options{SegmentMaxBytes: 220, AutoCompact: false, DisableSync: true})
	if err != nil {
		t.Fatal(err)
	}
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		if _, err := l.Append(sampleBatch(fmt.Sprintf("k%d", i), 2)); err != nil {
			t.Fatal(err)
		}
	}
	for s := uint64(1); s <= 6; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatal(err)
		}
	}
	// 记住当前段文件，随后人为制造重叠现场。
	l.lock.RLock()
	var liveIDs []uint64
	for _, s := range l.segments {
		liveIDs = append(liveIDs, s.id)
	}
	l.lock.RUnlock()
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	// 用一个新日志对象执行一次真正的合并，但在它删除旧段前把进程内
	// 状态冻结：直接复制合并产物，再恢复旧段，制造"新旧并存"。
	// 简化做法：重新打开，跑 Compact（它会同步等读者，这里无读者，
	// 旧段会被真删）。为模拟崩溃，我们在 Compact 前先备份全部段文件。
	backup := filepath.Join(t.TempDir(), "bak")
	if err := os.MkdirAll(backup, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, id := range liveIDs {
		logP, idxP := segmentPaths(dir, id)
		if b, err := os.ReadFile(logP); err == nil {
			_ = os.WriteFile(filepath.Join(backup, filepath.Base(logP)), b, 0o644)
		}
		if b, err := os.ReadFile(idxP); err == nil {
			_ = os.WriteFile(filepath.Join(backup, filepath.Base(idxP)), b, 0o644)
		}
	}

	l2, err := Open(dir, Options{AutoCompact: false, DisableSync: true})
	if err != nil {
		t.Fatal(err)
	}
	did, err := l2.Compact()
	if err != nil || !did {
		t.Fatalf("compact did=%v err=%v", did, err)
	}
	if err := l2.Close(); err != nil {
		t.Fatal(err)
	}

	// 把备份的旧受害段文件拷回目录，与合并段形成序号重叠（崩溃现场）。
	entries, _ := os.ReadDir(backup)
	for _, e := range entries {
		data, _ := os.ReadFile(filepath.Join(backup, e.Name()))
		_ = os.WriteFile(filepath.Join(dir, e.Name()), data, 0o644)
	}

	// 重开恢复：必须剔除重叠、得到覆盖 1..6 的无缺号序列。
	l3, err := Open(dir, Options{AutoCompact: false, DisableSync: true})
	if err != nil {
		t.Fatalf("reopen after simulated crash: %v", err)
	}
	defer l3.Close()

	if high := l3.DurableHigh(); high != 6 {
		t.Fatalf("high=%d, want 6", high)
	}
	it, err := l3.ReadFrom(1)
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
			t.Fatalf("seq gap/dup: want %d got %d", want, b.Seq)
		}
		if len(b.Records) != 2 {
			t.Fatalf("torn batch at %d", b.Seq)
		}
		want++
	}
	if want-1 != 6 {
		t.Fatalf("recovered %d batches, want 6", want-1)
	}
	// 段之间不得再有序号重叠。
	var covered uint64
	for _, s := range l3.segments {
		mn, mx, size, _, _ := s.snapshotState()
		if size == 0 {
			continue
		}
		if mn <= covered {
			t.Fatalf("overlapping segment remains: min=%d covered=%d", mn, covered)
		}
		covered = mx
	}
}
