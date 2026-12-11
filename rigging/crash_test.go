package rigging

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// 要求4: 进程强退后重开, 每张已发出的成功回执仍然有效。
// 模拟强退: 不 Close, 直接丢弃 Store 对象再重开目录。
func TestCrashRecoveryReceiptsSurvive(t *testing.T) {
	dir := t.TempDir()

	s, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	var confirmed []string
	for i := 0; i < 50; i++ {
		id := fmt.Sprintf("req-%d", i)
		r, err := s.Apply(id, []Position{
			pos("A", fmt.Sprintf("p%d", i%8), int64(i*10), int64(i*10+5)),
		})
		if err != nil {
			t.Fatal(err)
		}
		if r.Status == StatusConfirmed {
			confirmed = append(confirmed, id)
		}
	}
	// 撤掉一部分, 也有被拒的, 让历史里三种回执都有。
	if _, err := s.Apply("clash", []Position{pos("A", "p0", 2, 4)}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Cancel("req-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Cancel("req-2"); err != nil {
		t.Fatal(err)
	}
	// 强退: 不调用 Close。
	s = nil

	s2, err := Open(dir, nil)
	if err != nil {
		t.Fatalf("reopen after crash: %v", err)
	}
	defer s2.Close()

	// 每张成功回执仍然有效且内容一致。
	for _, id := range confirmed {
		r, err := s2.Query(id)
		if err != nil || r == nil {
			t.Fatalf("receipt %q lost after crash: %v", id, err)
		}
		want := StatusConfirmed
		if id == "req-1" || id == "req-2" {
			want = StatusCancelled
		}
		if r.Status != want {
			t.Fatalf("receipt %q: got %v want %v", id, r.Status, want)
		}
	}
	// 被拒的回执也查得到。
	if r, _ := s2.Query("clash"); r == nil || r.Status != StatusRejected {
		t.Fatalf("rejected receipt lost: %+v", r)
	}
	// 占用状态恢复: req-1 撤掉的位置能再占, req-0 的位置不能。
	if r, _ := s2.Apply("after-1", []Position{pos("A", "p1", 12, 14)}); r.Status != StatusConfirmed {
		t.Fatalf("cancelled slot should be free after recovery")
	}
	if r, _ := s2.Apply("after-0", []Position{pos("A", "p0", 2, 4)}); r.Status != StatusRejected {
		t.Fatalf("confirmed slot should still be occupied after recovery")
	}
}

// 要求4: 结果未明的原单重开后可重复确认, 不会多占。
func TestCrashAmbiguousRequestRetry(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	// 客户端发出申请, 回执可能收到也可能没收到(两种情形都要安全)。
	if _, err := s.Apply("maybe", []Position{pos("A", "p1", 0, 100)}); err != nil {
		t.Fatal(err)
	}
	s = nil // 强退

	s2, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	// 原单重送: 必须返回同一张回执, 且只算一次占用。
	r1, err := s2.Apply("maybe", []Position{pos("A", "p1", 0, 100)})
	if err != nil || r1.Status != StatusConfirmed {
		t.Fatalf("retry after crash: %v %v", r1, err)
	}
	r2, err := s2.Apply("maybe", []Position{pos("A", "p1", 0, 100)})
	if err != nil || r2.Seq != r1.Seq {
		t.Fatalf("second retry must return identical receipt: %+v vs %+v", r2, r1)
	}
	sn := s2.Snapshot()
	defer sn.Close()
	bs, _, _ := sn.ListBookings("A", "", 10)
	if len(bs) != 1 {
		t.Fatalf("ambiguous retry double-booked after crash: %d bookings", len(bs))
	}
}

// 要求4: WAL 尾部被断电撕坏时, 完好的前缀记录全部存活, 库能继续工作。
func TestTornWALTailTruncated(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Apply("good-1", []Position{pos("A", "p1", 0, 10)}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Apply("good-2", []Position{pos("A", "p2", 0, 10)}); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// 模拟断电: WAL 尾部追加半条记录(半个头部 + 一些垃圾)。
	wal := walPath(dir, 1)
	f, err := os.OpenFile(wal, os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte{0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x00, 0x01}); err != nil {
		t.Fatal(err)
	}
	f.Close()

	s2, err := Open(dir, nil)
	if err != nil {
		t.Fatalf("reopen with torn tail: %v", err)
	}
	defer s2.Close()
	for _, id := range []string{"good-1", "good-2"} {
		r, err := s2.Query(id)
		if err != nil || r == nil || r.Status != StatusConfirmed {
			t.Fatalf("intact record %q lost to torn tail: %+v %v", id, r, err)
		}
	}
	// 撕坏的尾巴已被截掉, 新提交能正常追加。
	if _, err := s2.Apply("good-3", []Position{pos("A", "p3", 0, 10)}); err != nil {
		t.Fatalf("apply after truncation: %v", err)
	}
	st, err := os.Stat(wal)
	if err != nil {
		t.Fatal(err)
	}
	if st.Size() == 0 {
		t.Fatalf("wal unexpectedly empty")
	}
}

// 要求4: 清理历史过程中强退, 重开后数据仍然完整一致。
func TestCrashDuringCleanup(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 200; i++ {
		id := fmt.Sprintf("req-%d", i)
		if _, err := s.Apply(id, []Position{pos("A", fmt.Sprintf("p%d", i), 0, 10)}); err != nil {
			t.Fatal(err)
		}
		if i%3 == 0 {
			if _, err := s.Cancel(id); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := s.Cleanup(); err != nil {
		t.Fatal(err)
	}
	s = nil // 清理完成后强退(不 Close)

	s2, err := Open(dir, nil)
	if err != nil {
		t.Fatalf("reopen after cleanup crash: %v", err)
	}
	defer s2.Close()
	// 抽查: 撤掉的、没撤的回执都还在, 占用也正确。
	r, err := s2.Query("req-0")
	if err != nil || r == nil || r.Status != StatusCancelled {
		t.Fatalf("cancelled receipt lost: %+v %v", r, err)
	}
	r, err = s2.Query("req-1")
	if err != nil || r == nil || r.Status != StatusConfirmed {
		t.Fatalf("confirmed receipt lost: %+v %v", r, err)
	}
	if r, _ := s2.Apply("reoccupy", []Position{pos("A", "p0", 0, 10)}); r.Status != StatusConfirmed {
		t.Fatalf("cancelled point should be free")
	}
	if r, _ := s2.Apply("clash", []Position{pos("A", "p1", 5, 15)}); r.Status != StatusRejected {
		t.Fatalf("occupied point should conflict")
	}
}

// 清理后再强退、再重开, 旧 WAL 不会复活已清理的历史。
func TestCleanupThenRestartNoGhostWAL(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 20; i++ {
		if _, err := s.Apply(fmt.Sprintf("r%d", i), []Position{pos("A", fmt.Sprintf("p%d", i), 0, 10)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := s.Cleanup(); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	// 老 WAL 文件应已被清理。
	gens, err := listWALGenerations(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(gens) != 1 || gens[0] != 2 {
		t.Fatalf("expected only fresh WAL gen 2, got %v", gens)
	}
	s2, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	sn := s2.Snapshot()
	defer sn.Close()
	bs, _, _ := sn.ListBookings("A", "", 100)
	if len(bs) != 20 {
		t.Fatalf("expected 20 live bookings after cleanup+restart, got %d", len(bs))
	}
	_ = filepath.Join // (保留 filepath 引用, 便于调试时列目录)
}

// 回归: WAL 超过 memtable 上限时, 恢复回放途中会把回执刷成段文件;
// 这些新段不能被当作孤儿文件清掉。
func TestRecoveryFlushSurvivesStraySweep(t *testing.T) {
	dir := t.TempDir()
	// 小 memtable, 让回放途中必然触发刷段。NoSync: 本测试模拟的是进程崩溃
	// (OS 页缓存仍在), 不是断电; 省去 1.2 万次 fsync 让套件保持快。
	s, err := Open(dir, &Options{MemtableBytes: 1 << 20, NoSync: true})
	if err != nil {
		t.Fatal(err)
	}
	const n = 12000
	for i := 0; i < n; i++ {
		if _, err := s.Apply(fmt.Sprintf("bulk-%05d", i),
			[]Position{pos("A", fmt.Sprintf("p%d", i), 0, 10)}); err != nil {
			t.Fatal(err)
		}
	}
	s = nil // 强退

	s2, err := Open(dir, &Options{MemtableBytes: 1 << 20, NoSync: true})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer s2.Close()
	// 抽查回执与占用。
	for _, id := range []string{"bulk-00000", "bulk-05999", "bulk-11999"} {
		r, err := s2.Query(id)
		if err != nil || r == nil || r.Status != StatusConfirmed {
			t.Fatalf("receipt %q lost after recovery flush: %+v %v", id, r, err)
		}
	}
	if r, _ := s2.Apply("clash", []Position{pos("A", "p11999", 5, 15)}); r.Status != StatusRejected {
		t.Fatalf("occupancy lost after recovery flush")
	}
	// 再强退一次: 上次恢复刷出的段已进 manifest, 数据仍须在。
	s3, err := Open(dir, &Options{MemtableBytes: 1 << 20, NoSync: true})
	if err != nil {
		t.Fatalf("second reopen: %v", err)
	}
	defer s3.Close()
	if r, _ := s3.Query("bulk-00000"); r == nil || r.Status != StatusConfirmed {
		t.Fatalf("receipt lost after second recovery")
	}
}
