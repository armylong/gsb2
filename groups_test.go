package milllog

import (
	"os"
	"testing"
)

// TestGroupSnapshotPreservesPending 验证班组事件流压缩成快照后，
// 连续水位和非连续 pending 缺口都不丢，重开能重建一致状态。
func TestGroupSnapshotPreservesPending(t *testing.T) {
	dir := t.TempDir()
	gs, err := openGroupStore(dir, 1000, true)
	if err != nil {
		t.Fatal(err)
	}
	if err := gs.appendEvent(kindRegister, "A", 0, nil); err != nil {
		t.Fatal(err)
	}
	// 确认 1、2（连续，水位到 2），再确认 5（4、3 缺着，进 pending）。
	for _, s := range []uint64{1, 2, 5} {
		if err := gs.appendEvent(kindConfirm, "A", s, nil); err != nil {
			t.Fatal(err)
		}
	}
	st := gs.groups["A"]
	if st.watermark != 2 || len(st.pending) != 1 || !st.pending[5] {
		t.Fatalf("pre-compact state wrong: wm=%d pending=%v", st.watermark, st.pending)
	}

	// 强制快照压缩。
	if err := gs.compact(); err != nil {
		t.Fatal(err)
	}
	if err := gs.close(); err != nil {
		t.Fatal(err)
	}

	// 重开：从快照 + 空事件日志重建，状态必须一致。
	gs2, err := openGroupStore(dir, 1000, true)
	if err != nil {
		t.Fatal(err)
	}
	defer gs2.close()
	st2 := gs2.groups["A"]
	if !st2.registered {
		t.Fatal("group registration lost")
	}
	if st2.watermark != 2 {
		t.Fatalf("watermark after snapshot = %d, want 2", st2.watermark)
	}
	if len(st2.pending) != 1 || !st2.pending[5] {
		t.Fatalf("pending lost after snapshot: %v", st2.pending)
	}

	// 补上缺口，水位应连续推进到 5。
	gs2.advance(st2, 3)
	gs2.advance(st2, 4)
	if st2.watermark != 5 || len(st2.pending) != 0 {
		t.Fatalf("gap fill after snapshot: wm=%d pending=%v", st2.watermark, st2.pending)
	}
}

// TestGroupDeletePersists 验证班组删除落盘后重开不会复活。
func TestGroupDeletePersists(t *testing.T) {
	dir := t.TempDir()
	gs, err := openGroupStore(dir, 1000, true)
	if err != nil {
		t.Fatal(err)
	}
	if err := gs.appendEvent(kindRegister, "temp", 0, nil); err != nil {
		t.Fatal(err)
	}
	if err := gs.appendEvent(kindConfirm, "temp", 1, nil); err != nil {
		t.Fatal(err)
	}
	if err := gs.appendEvent(kindDelete, "temp", 0, nil); err != nil {
		t.Fatal(err)
	}
	if err := gs.close(); err != nil {
		t.Fatal(err)
	}
	gs2, err := openGroupStore(dir, 1000, true)
	if err != nil {
		t.Fatal(err)
	}
	defer gs2.close()
	if _, ok := gs2.groups["temp"]; ok {
		t.Fatal("deleted group resurrected on reopen")
	}
}

// TestCorruptSnapshotKeepsPrefix 验证快照尾部损坏时，已成功解码的
// 班组前缀状态仍然保留，而不是整体丢失。
func TestCorruptSnapshotKeepsPrefix(t *testing.T) {
	dir := t.TempDir()
	gs, err := openGroupStore(dir, 1000, true)
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"A", "B"} {
		if err := gs.appendEvent(kindRegister, name, 0, nil); err != nil {
			t.Fatal(err)
		}
		if err := gs.appendEvent(kindConfirm, name, 1, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := gs.compact(); err != nil {
		t.Fatal(err)
	}
	if err := gs.close(); err != nil {
		t.Fatal(err)
	}

	// 在快照末尾追加垃圾字节，模拟尾部损坏（事件日志已被截断）。
	snapPath := dir + "/groups.snap"
	info, err := os.Stat(snapPath)
	if err != nil {
		t.Fatal(err)
	}
	f, err := os.OpenFile(snapPath, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte{0xde, 0xad, 0xbe, 0xef, 0x99}); err != nil {
		t.Fatal(err)
	}
	f.Close()

	gs2, err := openGroupStore(dir, 1000, true)
	if err != nil {
		t.Fatal(err)
	}
	defer gs2.close()
	if info.Size() <= 0 {
		t.Fatal("empty snapshot")
	}
	// 两个班组的前缀状态都应保留下来。
	for _, name := range []string{"A", "B"} {
		st, ok := gs2.groups[name]
		if !ok || !st.registered {
			t.Fatalf("group %s lost on corrupt snapshot", name)
		}
		if st.watermark != 1 {
			t.Fatalf("group %s watermark=%d, want 1", name, st.watermark)
		}
	}
}
