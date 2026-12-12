package coldstore

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func openTempStore(t *testing.T) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "cold.db")
	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s, path
}

func ci(station string, seq uint64, box, loc string, w int64) *Request {
	return &Request{
		StationID: station, StationNo: station, StationSeq: seq,
		Op: OpCheckIn, BoxID: box, Location: loc, WeightGrams: w,
	}
}

func mv(station string, seq uint64, items ...MoveItem) *Request {
	return &Request{
		StationID: station, StationNo: station, StationSeq: seq,
		Op: OpMove, Items: items,
	}
}

func st(station string, seq uint64, boxes ...string) *Request {
	items := make([]MoveItem, len(boxes))
	for i, b := range boxes {
		items[i] = MoveItem{BoxID: b}
	}
	return &Request{
		StationID: station, StationNo: station, StationSeq: seq,
		Op: OpSettle, Items: items,
	}
}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func mustApply(t *testing.T, s *Store, r *Request) *Receipt {
	t.Helper()
	rc, err := s.Apply(r)
	if err != nil {
		t.Fatalf("Apply %+v: %v", r, err)
	}
	return rc
}

// TestIdempotentResend 要求1/3：同称台重发只生效一次、可读回原回单、重量不多算。
func TestIdempotentResend(t *testing.T) {
	s, _ := openTempStore(t)
	r := ci("scale-A", 1, "box1", "L1", 100)
	rc1, err := s.Apply(r)
	if err != nil {
		t.Fatalf("Apply: %v", err)
	}
	if rc1.Seq != 1 || rc1.WeightGrams != 100 {
		t.Fatalf("回单内容异常: %+v", rc1)
	}

	// 信号断在回单前：重发同一请求。
	rc2, err := s.Apply(r)
	if err != nil {
		t.Fatalf("重发: %v", err)
	}
	if rc2.Seq != rc1.Seq || rc2.Fingerprint != rc1.Fingerprint {
		t.Fatalf("重发未返回原回单: %+v vs %+v", rc1, rc2)
	}
	h, _ := s.HeadSeq()
	if h != 1 {
		t.Fatalf("重发产生了新提交, head=%d", h)
	}

	snap, err := s.Head()
	if err != nil {
		t.Fatal(err)
	}
	defer snap.Close()
	got, err := snap.Receipt("scale-A", 1)
	if err != nil || got.Seq != 1 || got.BoxID != "box1" {
		t.Fatalf("读回签收失败: %+v err=%v", got, err)
	}
	if total, _ := snap.TotalWeightAt(0); total != 100 {
		t.Fatalf("重发后总重被多算: %d", total)
	}
}

// TestTwoScalesSameNumber 要求1：两个称台相同编号互不干扰；同称台不同流水各自独立。
func TestTwoScalesSameNumber(t *testing.T) {
	s, _ := openTempStore(t)
	r1 := ci("dev-1", 1, "b1", "L1", 10)
	r1.StationNo = "S1"
	r2 := ci("dev-2", 1, "b2", "L2", 20)
	r2.StationNo = "S1"
	rc1, err := s.Apply(r1)
	if err != nil {
		t.Fatal(err)
	}
	rc2, err := s.Apply(r2)
	if err != nil {
		t.Fatal(err)
	}
	if rc1.Seq == rc2.Seq {
		t.Fatal("两台称台的首笔被当成同一签收")
	}
	again1, _ := s.Apply(r1)
	again2, _ := s.Apply(r2)
	if again1.Seq != rc1.Seq || again2.Seq != rc2.Seq {
		t.Fatal("重发幂等键串台")
	}
	snap, _ := s.Head()
	defer snap.Close()
	if w, _ := snap.TotalWeightAt(0); w != 30 {
		t.Fatalf("总重应为 30, 实际 %d", w)
	}
}

// TestFingerprintMismatch 同幂等键但内容不同 => 拒绝。
func TestFingerprintMismatch(t *testing.T) {
	s, _ := openTempStore(t)
	mustApply(t, s, ci("a", 1, "b1", "L1", 100))
	_, err := s.Apply(ci("a", 1, "b1", "L1", 200)) // 重量改了
	if !errors.Is(err, ErrFingerprintMismatch) {
		t.Fatalf("期望指纹冲突, 实际 %v", err)
	}
}

// TestMoveGroupAtomic 要求1：一组换库位整体生效，任一箱号状态不符则整笔失败。
func TestMoveGroupAtomic(t *testing.T) {
	s, _ := openTempStore(t)
	mustApply(t, s, ci("a", 1, "b1", "L1", 100))
	mustApply(t, s, ci("a", 2, "b2", "L1", 200))
	mustApply(t, s, ci("a", 3, "b3", "L2", 300))

	// 故意把 b2 的源库位写错 => 整笔回滚，b1 也不能动。
	bad := mv("a", 4,
		MoveItem{BoxID: "b1", FromLocation: "L1", ToLocation: "L9"},
		MoveItem{BoxID: "b2", FromLocation: "L8", ToLocation: "L9"},
	)
	if _, err := s.Apply(bad); !errors.Is(err, ErrConflict) {
		t.Fatalf("期望冲突, 实际 %v", err)
	}
	snap, _ := s.Head()
	defer snap.Close()
	for _, b := range []string{"b1", "b2"} {
		box, err := snap.BoxAt(b, 0)
		if err != nil || box.Location != "L1" {
			t.Fatalf("回滚不彻底: %s -> %+v err=%v", b, box, err)
		}
	}

	// 正确的整组换库位：同一序列号一起生效。
	good := mv("a", 5,
		MoveItem{BoxID: "b1", FromLocation: "L1", ToLocation: "L9"},
		MoveItem{BoxID: "b2", FromLocation: "L1", ToLocation: "L9"},
	)
	rc, err := s.Apply(good)
	if err != nil {
		t.Fatal(err)
	}
	snap2, _ := s.Head()
	defer snap2.Close()
	b1, _ := snap2.BoxAt("b1", 0)
	b2, _ := snap2.BoxAt("b2", 0)
	if b1.Location != "L9" || b2.Location != "L9" || b1.SinceSeq != rc.Seq || b2.SinceSeq != rc.Seq {
		t.Fatalf("换库位未在同一序列号生效: %+v %+v", b1, b2)
	}
	if w, _ := snap2.TotalWeightAt(0); w != 600 {
		t.Fatalf("换库位后总重变化: %d", w)
	}
	if w, _ := snap2.LocationWeightAt("L1", 0); w != 0 {
		t.Fatalf("L1 的 b1/b2 移走后应为 0, 实际 %d", w)
	}
	if w, _ := snap2.LocationWeightAt("L9", 0); w != 300 {
		t.Fatalf("L9 应为 300, 实际 %d", w)
	}
	if w, _ := snap2.LocationWeightAt("L2", 0); w != 300 {
		t.Fatalf("L2 应为 300, 实际 %d", w)
	}
}

// TestSnapshotAtSignoffTime 要求2：按签收时点查库位和总重量，旧时点可核对。
func TestSnapshotAtSignoffTime(t *testing.T) {
	s, _ := openTempStore(t)
	mustApply(t, s, ci("a", 1, "b1", "L1", 100)) // seq1
	mustApply(t, s, ci("a", 2, "b2", "L2", 200)) // seq2
	mustApply(t, s, mv("a", 3, MoveItem{BoxID: "b1", FromLocation: "L1", ToLocation: "L2"}))
	mustApply(t, s, st("a", 4, "b2")) // seq4 结账 b2

	cases := []struct {
		seq     uint64
		total   int64
		l1, l2  int64
		b1Loc   string
		b1Alive bool
		b2Alive bool
	}{
		{1, 100, 100, 0, "L1", true, false},
		{2, 300, 100, 200, "L1", true, true},
		{3, 300, 0, 300, "L2", true, true},
		{4, 100, 0, 100, "L2", true, false},
	}
	for _, c := range cases {
		sn, err := s.ViewAt(c.seq)
		if err != nil {
			t.Fatalf("ViewAt(%d): %v", c.seq, err)
		}
		if w, _ := sn.TotalWeightAt(0); w != c.total {
			t.Errorf("seq=%d 总重=%d 期望 %d", c.seq, w, c.total)
		}
		if w, _ := sn.LocationWeightAt("L1", 0); w != c.l1 {
			t.Errorf("seq=%d L1=%d 期望 %d", c.seq, w, c.l1)
		}
		if w, _ := sn.LocationWeightAt("L2", 0); w != c.l2 {
			t.Errorf("seq=%d L2=%d 期望 %d", c.seq, w, c.l2)
		}
		b1, err := sn.BoxAt("b1", 0)
		if err != nil || b1.Location != c.b1Loc || b1.Alive != c.b1Alive {
			t.Errorf("seq=%d b1=%+v err=%v", c.seq, b1, err)
		}
		b2, err := sn.BoxAt("b2", 0)
		if c.b2Alive {
			if err != nil || !b2.Alive {
				t.Errorf("seq=%d b2 应在库: %+v %v", c.seq, b2, err)
			}
		} else if c.seq >= 2 {
			if err != nil || b2.Alive {
				t.Errorf("seq=%d b2 应已离库: %+v %v", c.seq, b2, err)
			}
		}
		sn.Close()
	}

	head, _ := s.Head()
	defer head.Close()
	sum, n, err := head.SumAliveWeights()
	if err != nil || sum != 100 || n != 1 {
		t.Fatalf("逐箱核对失败 sum=%d n=%d err=%v", sum, n, err)
	}
	tot, _ := head.TotalWeightAt(0)
	if sum != tot {
		t.Fatalf("逐箱和 %d != 总重索引 %d", sum, tot)
	}
}

// TestPaginationSameSnapshot 要求2：整理期间翻页，箱子与总重来自同一份数据。
func TestPaginationSameSnapshot(t *testing.T) {
	s, _ := openTempStore(t)
	const N = 55
	for i := 0; i < N; i++ {
		box := fmt.Sprintf("box%03d", i)
		mustApply(t, s, ci("a", uint64(i+1), box, "L1", int64(10+i)))
	}
	sn, err := s.ViewAt(N)
	if err != nil {
		t.Fatal(err)
	}
	defer sn.Close()
	mustApply(t, s, ci("a", N+1, "box-late", "L1", 999))

	var ids []string
	cursor := ""
	pages := 0
	for {
		page, err := sn.ListBoxes(cursor, 10)
		if err != nil {
			t.Fatal(err)
		}
		for _, b := range page.Boxes {
			ids = append(ids, b.ID)
		}
		pages++
		cursor = page.NextCursor
		if cursor == "" {
			break
		}
	}
	if len(ids) != N || pages != 6 {
		t.Fatalf("翻页数异常: ids=%d pages=%d", len(ids), pages)
	}
	if !sort.StringsAreSorted(ids) {
		t.Fatal("翻页结果无序")
	}
	for _, id := range ids {
		if id == "box-late" {
			t.Fatal("快照串入了打开之后的新数据")
		}
	}
	tot, _ := sn.TotalWeightAt(0)
	var pageSum int64
	for _, id := range ids {
		b, _ := sn.BoxAt(id, 0)
		pageSum += b.WeightGrams
	}
	if pageSum != tot {
		t.Fatalf("快照内翻页重量和 %d != 总重 %d", pageSum, tot)
	}
}

// TestSettleAndReuse 要求1/4：结账后箱号可被新批次沿用，历史仍可查。
func TestSettleAndReuse(t *testing.T) {
	s, _ := openTempStore(t)
	mustApply(t, s, ci("a", 1, "b1", "L1", 100))
	mustApply(t, s, st("a", 2, "b1"))

	old, err := s.ViewAt(1)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := old.BoxAt("b1", 0)
	if !b.Alive || b.WeightGrams != 100 {
		t.Fatalf("旧时点核对失败: %+v", b)
	}
	old.Close()

	mustApply(t, s, ci("a", 3, "b1", "L2", 250))
	head, _ := s.Head()
	defer head.Close()
	b, _ = head.BoxAt("b1", 0)
	if !b.Alive || b.Location != "L2" || b.WeightGrams != 250 || b.SinceSeq != 3 {
		t.Fatalf("沿用失败: %+v", b)
	}
	if w, _ := head.TotalWeightAt(0); w != 250 {
		t.Fatalf("总重应为新批次 250, 实际 %d", w)
	}
}

// TestReclaimAnchorAndReceipt 要求4：回收受保留点保护，回单仍可读。
func TestReclaimAnchorAndReceipt(t *testing.T) {
	s, _ := openTempStore(t)
	mustApply(t, s, ci("a", 1, "b1", "L1", 100)) // seq1
	mustApply(t, s, ci("a", 2, "b2", "L1", 200)) // seq2
	mustApply(t, s, st("a", 3, "b1"))            // seq3 b1 离库
	mustApply(t, s, ci("a", 4, "b3", "L2", 300)) // seq4

	must(t, s.Protect("月末盘点", 2))

	wm, err := s.Reclaim(4)
	if err != nil {
		t.Fatalf("Reclaim: %v", err)
	}
	if wm != 1 {
		t.Fatalf("水位应被夹到 1, 实际 %d", wm)
	}
	view2, err := s.ViewAt(2)
	if err != nil {
		t.Fatalf("保留时点不可查: %v", err)
	}
	view2.Close()
	if view1, err := s.ViewAt(1); !errors.Is(err, ErrSnapshotReclaimed) {
		if view1 != nil {
			view1.Close()
		}
		t.Fatalf("seq1 应已回收: %v", err)
	}
	// 读事务必须先关闭：bbolt 写事务（回收）会等待所有旧读视图释放。
	rc, err := func() (*Receipt, error) {
		snap, err := s.Head()
		if err != nil {
			return nil, err
		}
		defer snap.Close()
		return snap.Receipt("a", 1)
	}()
	if err != nil {
		t.Fatalf("旧回单丢失: %v", err)
	}
	if !rc.Reclaimed || rc.BoxID != "b1" {
		t.Fatalf("回单状态错误: %+v", rc)
	}
	// 重发旧请求：读回墓碑回单，不会重新入库、不多算重量。
	again, err := s.Apply(ci("a", 1, "b1", "L1", 100))
	if err != nil || !again.Reclaimed || again.Seq != 1 {
		t.Fatalf("旧签收重发处理错误: %+v %v", again, err)
	}
	snap2, _ := s.Head()
	if w, _ := snap2.TotalWeightAt(0); w != 500 {
		t.Fatalf("重发后总重被改变: %d", w)
	}
	snap2.Close() // 关闭读视图，避免阻塞后续写事务。

	// 解除保留后继续回收，重量基线保持逐克一致。
	must(t, s.Unprotect("月末盘点"))
	wm2, err := s.Reclaim(4)
	if err != nil {
		t.Fatal(err)
	}
	if wm2 != 4 {
		t.Fatalf("水位应推进到 4, 实际 %d", wm2)
	}
	final, _ := s.Head()
	defer final.Close()
	if w, _ := final.LocationWeightAt("L2", 0); w != 300 {
		t.Fatalf("压缩后 L2 重量错误: %d", w)
	}
	if w, _ := final.TotalWeightAt(0); w != 500 {
		t.Fatalf("压缩后总重错误: %d", w)
	}
}

// TestReclaimResume 要求3：回收中途崩溃（模拟杀掉进程），重开后续跑且结果正确。
func TestReclaimResume(t *testing.T) {
	s, path := openTempStore(t)
	const N = 200
	for i := 0; i < N; i++ {
		box := fmt.Sprintf("box%04d", i)
		mustApply(t, s, ci("a", uint64(i+1), box, "L1", int64(i+1)))
	}
	for i := 0; i < N/2; i++ {
		box := fmt.Sprintf("box%04d", i)
		mustApply(t, s, st("b", uint64(N+i+1), box))
	}
	expectTotal := int64(0)
	for i := N / 2; i < N; i++ {
		expectTotal += int64(i + 1)
	}
	cutoff, _ := s.HeadSeq()
	s.Close()

	// 用极小批次反复“跑一点就重开”，覆盖每个阶段的中断恢复。
	for iter := 0; iter < 40; iter++ {
		db, err := Open(path)
		if err != nil {
			t.Fatalf("重开失败: %v", err)
		}
		if _, err := db.runGCPhase(1+iter%6, cutoff); err != nil {
			_ = db.Close()
			t.Fatalf("阶段执行失败 iter=%d: %v", iter, err)
		}
		db.Close()
	}
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	wm, err := db.Reclaim(cutoff)
	if err != nil {
		t.Fatalf("续跑回收失败: %v", err)
	}
	if wm != cutoff {
		t.Fatalf("水位 %d != %d", wm, cutoff)
	}
	snap, err := db.Head()
	if err != nil {
		t.Fatal(err)
	}
	defer snap.Close()
	sum, n, _ := snap.SumAliveWeights()
	tot, _ := snap.TotalWeightAt(0)
	if sum != tot || sum != expectTotal || n != N/2 {
		t.Fatalf("恢复后数据错误: sum=%d tot=%d n=%d expect=%d", sum, tot, n, expectTotal)
	}
}

// ---- 真实独立进程（os/exec 自调用）----

func init() {
	if os.Getenv("COLDSTORE_CHILD") == "1" {
		// 子进程入口：不经过 testing 框架，直接执行角色后退出。
		childMain()
		os.Exit(childExitCode)
	}
}

var childExitCode int

func runChild(t *testing.T, path, role string) string {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run", "TestProcessHarness")
	cmd.Env = append(os.Environ(),
		"COLDSTORE_CHILD=1",
		"COLDSTORE_PATH="+path,
		"COLDSTORE_ROLE="+role,
	)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("子进程 %s 失败: %v\n%s", role, err, out)
	}
	return string(out)
}

// TestProcessHarness 只是为了让测试二进制包含一个可被 -test.run 选中的测试；
// 真正的子进程逻辑在 init() 里通过环境变量分流，不会跑到这里。
func TestProcessHarness(t *testing.T) {}

// childMain 在独立 OS 进程中执行一个角色，通过 stdout/退出码汇报。
func childMain() {
	path := os.Getenv("COLDSTORE_PATH")
	role := os.Getenv("COLDSTORE_ROLE")
	db, err := Open(path)
	if err != nil {
		fmt.Printf("ERR open: %v\n", err)
		childExitCode = 1
		return
	}
	defer db.Close()
	fail := func(format string, args ...any) {
		fmt.Printf("ERR %s: %s\n", role, fmt.Sprintf(format, args...))
		childExitCode = 1
	}
	switch role {
	case "bootstrap":
		if _, err := db.Apply(ci("a", 1, "b1", "L1", 100)); err != nil {
			fail("bootstrap: %v", err)
			return
		}
	case "writerA":
		rc, err := db.Apply(ci("a", 1, "b1", "L1", 100))
		if err != nil || rc.Seq != 1 {
			fail("resend: %+v %v", rc, err)
			return
		}
		if _, err := db.Apply(ci("a", 2, "b2", "L2", 200)); err != nil {
			fail("checkin: %v", err)
			return
		}
		if _, err := db.Apply(st("a", 3, "b1")); err != nil {
			fail("settle: %v", err)
			return
		}
	case "reclaimer":
		if _, err := db.Reclaim(3); err != nil {
			fail("reclaim: %v", err)
			return
		}
	case "lockholder":
		if _, err := db.Apply(ci("h", 1, "hb", "L1", 7)); err != nil {
			fail("holder write: %v", err)
			return
		}
		// 自己持锁期间在后台启动 waiter；waiter 会阻塞在文件锁上。
		waiter := exec.Command(os.Args[0], "-test.run", "TestProcessHarness")
		waiter.Env = append(os.Environ(),
			"COLDSTORE_CHILD=1", "COLDSTORE_PATH="+path, "COLDSTORE_ROLE=lockwaiter")
		if err := waiter.Start(); err != nil {
			fail("waiter start: %v", err)
			return
		}
		// 持锁足够久，确保 waiter 已经进入锁等待，再退出释放锁。
		time.Sleep(500 * time.Millisecond)
		if err := db.Close(); err != nil {
			fail("holder close: %v", err)
			return
		}
		if err := waiter.Wait(); err != nil {
			fail("waiter: %v", err)
			return
		}
	case "lockwaiter":
		// Open 时 holder 仍持锁；锁等待在其退出后成功，随后完成写入。
		if _, err := db.Apply(ci("w", 1, "wb", "L1", 9)); err != nil {
			fail("waiter write: %v", err)
			return
		}
	}
	fmt.Println("OK")
}

// tempDBPath 返回一个尚不存在的库文件路径，供独立进程自行创建/打开。
func tempDBPath(t *testing.T) string {
	t.Helper()
	return filepath.Join(t.TempDir(), "cold.db")
}

// TestTwoProcesses 要求4：独立进程交错确认与回收，读进程全程可查。
func TestTwoProcesses(t *testing.T) {
	path := tempDBPath(t)
	if out := runChild(t, path, "bootstrap"); !strings.Contains(out, "OK") {
		t.Fatalf("bootstrap 异常: %s", out)
	}

	// 测试进程以只读方式长期打开，模拟持续查询的读进程（不阻塞子进程写）。
	reader, err := OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reader.Close() })
	rsnap, err := reader.Head()
	if err != nil {
		t.Fatal(err)
	}
	if w, _ := rsnap.TotalWeightAt(0); w != 100 {
		rsnap.Close()
		t.Fatalf("只读进程初始总重错误: %d", w)
	}
	rsnap.Close() // 读事务必须及时关闭，否则会阻塞 reader.Close()。

	if out := runChild(t, path, "writerA"); !strings.Contains(out, "OK") {
		t.Fatalf("writerA 异常: %s", out)
	}
	if out := runChild(t, path, "reclaimer"); !strings.Contains(out, "OK") {
		t.Fatalf("reclaimer 异常: %s", out)
	}

	snap, err := reader.Head()
	if err != nil {
		t.Fatal(err)
	}
	defer snap.Close()
	rc, err := snap.Receipt("a", 1)
	if err != nil || rc.Seq != 1 || !rc.Reclaimed {
		t.Fatalf("跨进程旧回单错误: %+v %v", rc, err)
	}
	if w, _ := snap.TotalWeightAt(0); w != 200 {
		t.Fatalf("回收后总重应为 b2 的 200, 实际 %d", w)
	}
}

// TestWriteLockSerializes 写/写进程通过文件锁串行：后到者等待，先到者释放后成功，不丢单。
func TestWriteLockSerializes(t *testing.T) {
	path := tempDBPath(t)
	if out := runChild(t, path, "bootstrap"); !strings.Contains(out, "OK") {
		t.Fatalf("bootstrap 异常: %s", out)
	}
	if out := runChild(t, path, "lockholder"); !strings.Contains(out, "OK") {
		t.Fatalf("lockholder 异常: %s", out)
	}
	ro, err := OpenReadOnly(path)
	if err != nil {
		t.Fatal(err)
	}
	defer ro.Close()
	snap, _ := ro.Head()
	defer snap.Close()
	rc, err := snap.Receipt("w", 1)
	if err != nil || rc.Seq == 0 {
		t.Fatalf("等待锁的写入丢失: %+v %v", rc, err)
	}
	rcH, err := snap.Receipt("h", 1)
	if err != nil || rcH.Seq == 0 {
		t.Fatalf("持锁方写入丢失: %+v %v", rcH, err)
	}
}

// TestReopenAfterCrash 要求3：写完未回单时进程消失，重开重发不多算。
func TestReopenAfterCrash(t *testing.T) {
	// 独立路径，不复用 openTempStore 的常驻句柄，确保句柄关闭后锁真正释放。
	path := filepath.Join(t.TempDir(), "cold.db")
	func() {
		db, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.Apply(ci("a", 1, "b1", "L1", 100)); err != nil {
			_ = db.Close()
			t.Fatal(err)
		}
		// 显式关闭、释放锁，模拟进程带着已提交但未送达的回单退出。
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
	}()
	db, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	rc, err := db.Apply(ci("a", 1, "b1", "L1", 100))
	if err != nil {
		t.Fatal(err)
	}
	if rc.Seq != 1 {
		t.Fatalf("重开后重发产生新序列号: %d", rc.Seq)
	}
	h, _ := db.HeadSeq()
	if h != 1 {
		t.Fatalf("head=%d, 重量被多算", h)
	}
}

// TestInvalidRequests 入口校验。
func TestInvalidRequests(t *testing.T) {
	s, _ := openTempStore(t)
	if _, err := s.Apply(ci("", 1, "b", "L", 1)); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("空称台ID: %v", err)
	}
	if _, err := s.Apply(ci("a", 0, "b", "L", 1)); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("流水号0: %v", err)
	}
	if _, err := s.Apply(ci("a", 1, "b", "L", -1)); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("负重量: %v", err)
	}
	if _, err := s.Apply(mv("a", 1)); !errors.Is(err, ErrInvalidRequest) {
		t.Fatalf("空换库位组: %v", err)
	}
}
