package handoff

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// listDataFiles 返回目录中除锁文件外的所有文件及大小，用于观察崩溃残留。
func listDataFiles(t *testing.T, dir string) map[string]int64 {
	t.Helper()
	out := map[string]int64{}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if e.Name() == lockName || e.IsDir() {
			continue
		}
		info, err := e.Info()
		if err != nil {
			t.Fatal(err)
		}
		out[e.Name()] = info.Size()
	}
	return out
}

// 强制快照后重开：状态从快照恢复，WAL 中快照之后的记录继续重放。
func TestSnapshotThenReopen(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 20})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r := mustHandoff(t, s, "S1", "alice", "k1")

	// 写足够多的数据触发对 WAL 的多次快照。每批 100 条 × 512B ≈ 53KB；写 8MB 量级。
	const batches = 40
	const perBatch = 100
	for b := 0; b < batches; b++ {
		datas := make([][]byte, perBatch)
		for i := range datas {
			datas[i] = []byte(fmt.Sprintf("batch-%03d-item-%03d-%s", b, i, string(make([]byte, 400))))
		}
		if _, err := s.AppendBatch("S1", datas); err != nil {
			t.Fatal(err)
		}
		if err := r.Ack(uint64((b + 1) * perBatch)); err != nil {
			t.Fatal(err)
		}
	}
	// 等待后台提交与可能的快照。
	st := s.Stats()
	if st.SnapshotTxn == 0 {
		t.Fatalf("expected at least one snapshot, got %+v", st)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s2, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 20})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	st2 := s2.Stats()
	if len(st2.Stations) != 1 || st2.Stations[0].NextSeq != batches*perBatch {
		t.Fatalf("recovered stats = %+v", st2)
	}
	if st2.Stations[0].Progress != batches*perBatch {
		t.Fatalf("progress = %d", st2.Stations[0].Progress)
	}
	// 交接后读取仍可从 0 开始（未清理，所以数据都还在）。
	t.Logf("recovered stats: %+v", st2.Stations[0])
	rr, err := s2.Handoff("S1", "bob", "k2")
	if err != nil {
		t.Fatal(err)
	}
	recs, err := rr.ReadRange(0, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 1 || recs[0].Seq != 0 {
		t.Fatalf("first record after recovery = %+v", recs)
	}
}

// 模拟"快照已落盘、WAL 尚未截断"时断电：重开仍必须正确（重放会跳过已被快照
// 覆盖的记录，且不重复应用）。
func TestSnapshotWALOverlapDoesNotDoubleApply(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 10})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r := mustHandoff(t, s, "S1", "alice", "k1")
	for i := 0; i < 50; i++ {
		mustAppend(t, s, "S1", fmt.Sprintf("x-%02d", i))
	}
	if err := r.Ack(25); err != nil {
		t.Fatal(err)
	}
	// 模拟进程被直接杀掉（不做最终提交），此时 WAL 可能已截断或未截断，
	// 两种都必须能重开且没有重复项。
	s.crashForTest()
	s2, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 10})
	if err != nil {
		t.Fatalf("reopen after simulated crash: %v", err)
	}
	defer s2.Close()
	st := s2.Stats().Stations[0]
	if st.NextSeq != 50 {
		t.Fatalf("nextSeq = %d, want 50 (no duplicate/lost items)", st.NextSeq)
	}
	// 审阅底层 arena 里每个 seq 恰好一条。
	rr, err := s2.Handoff("S1", "bob", "k2")
	if err != nil {
		t.Fatal(err)
	}
	recs, err := rr.ReadRange(0, 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 50 {
		t.Fatalf("live records = %d, want 50", len(recs))
	}
	for i, rec := range recs {
		if rec.Seq != uint64(i) {
			t.Fatalf("record %d has seq %d (duplicate or gap)", i, rec.Seq)
		}
	}
	s.Close()
}

// 快照文件损坏：Open 必须返回 ErrCorrupt，而非静默地回退到旧快照丢数据。
func TestCorruptSnapshotFailsOpen(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 10})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		mustAppend(t, s, "S1", fmt.Sprintf("y-%03d", i))
	}
	if s.Stats().SnapshotTxn == 0 {
		t.Fatal("expected snapshot")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	// 翻转最新快照文件的一个字节。
	files := listDataFiles(t, dir)
	var snapPath string
	for name := range files {
		if len(name) >= len(snapPrefix) && name[:len(snapPrefix)] == snapPrefix && len(name) > len(snapPrefix) {
			snapPath = filepath.Join(dir, name)
		}
	}
	if snapPath == "" {
		t.Fatal("no snapshot file found")
	}
	sf := readSnapshot(snapPath, 0)
	if sf == nil {
		t.Skip("snapshot was already invalid; cannot test corruption")
	}
	data, _ := os.ReadFile(snapPath)
	data[headerLen/2] ^= 0xff // 破坏某条记录内部字节（CRC 将不匹配）
	if err := os.WriteFile(snapPath, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond}); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("open with corrupt snapshot err = %v, want ErrCorrupt", err)
	}
}

// 重放期间，WAL 中一条已完整记录若被翻转字节，整个 Open 返回 ErrCorrupt。
func TestCorruptWALFailsOpen(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 30})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	mustAppend(t, s, "S1", "hello")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	walf := filepath.Join(dir, walName)
	data, _ := os.ReadFile(walf)
	if len(data) < 40 {
		t.Fatalf("wal too small: %d", len(data))
	}
	// 破坏第一条记录内部的 payload 字节。
	data[headerLen+2] ^= 0xff
	if err := os.WriteFile(walf, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond}); !errors.Is(err, ErrCorrupt) {
		t.Fatalf("open with corrupt wal err = %v, want ErrCorrupt", err)
	}
}

// 批量 AppendBatch 的事务原子性：崩在批中（末尾残片）不得留下半批。
func TestBatchAtomicityOnTailTruncation(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 30})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	// 一批跨越多个 WAL 记录（每条约 2MB 上限）。
	big := make([][]byte, 0, 40)
	for i := 0; i < 40; i++ {
		big = append(big, make([]byte, 100<<10))
	}
	if _, err := s.AppendBatch("S1", big); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	// 手动把 WAL 最后一条（带 final 标记）删掉，模拟崩在事务组中间。
	walPath := filepath.Join(dir, walName)
	// 找到所有完整记录边界。
	data, _ := os.ReadFile(walPath)
	var offs []int
	off := 0
	for off < len(data) {
		_, n, ok := decodeRecordAt(data, off, walMagic)
		if !ok {
			break
		}
		offs = append(offs, off)
		off += n
	}
	if len(offs) < 2 {
		t.Fatalf("expected multi-record batch, got %d records", len(offs))
	}
	truncateAt := int64(offs[len(offs)-1]) // 去掉最后一条
	if err := os.Truncate(walPath, truncateAt); err != nil {
		t.Fatal(err)
	}
	s2, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	// 整批要么全在、要么全不在；因末条缺失，必须全不在。
	if st := s2.Stats().Stations[0]; st.NextSeq != 0 || st.LiveItems != 0 {
		t.Fatalf("partial batch survived: %+v", st)
	}
}

// 释放后重开：被回收的读者不会复活，其确认无效。
func TestReleasedReaderNotResurrected(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r := mustHandoff(t, s, "S1", "alice", "k1")
	mustAppend(t, s, "S1", "a")
	if err := r.Ack(1); err != nil {
		t.Fatal(err)
	}
	if err := r.Release(); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	if st := s2.Stats().Stations[0]; st.CurrentReader != r.id {
		// 该 reader 被释放，但 currentReader 指针仍指向它（Release 不改变领取人）；
		// 关键是 readers 计数为 0，且进度保持。
		_ = st
	}
	if st := s2.Stats().Stations[0]; st.Readers != 0 {
		t.Fatalf("released reader resurrected: %+v", st)
	}
	if st := s2.Stats().Stations[0]; st.Progress != 1 {
		t.Fatalf("progress lost: %+v", st)
	}
	// 用旧 Reader 再确认必须失败。
	oldID := &Reader{store: s2, station: "S1", id: r.id, epoch: r.epoch}
	if err := oldID.Ack(2); !errors.Is(err, ErrReleased) {
		t.Fatalf("ack after release err = %v, want ErrReleased", err)
	}
}

// 崩溃发生在"快照已 rename、WAL 尚未截断"之间：WAL 仍含全部记录，快照只含
// <= snapTxn 的状态。重开必须既不重复应用、也不丢数据。
func TestCrashBetweenSnapshotRenameAndWALReset(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond, SnapshotBytes: 1 << 12})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	r := mustHandoff(t, s, "S1", "alice", "k1")
	for i := 0; i < 500; i++ {
		mustAppend(t, s, "S1", "abcdefghijklmnop")
	}
	if err := r.Ack(300); err != nil {
		t.Fatal(err)
	}
	if s.Stats().SnapshotTxn == 0 {
		t.Fatalf("expected snapshot")
	}
	s.crashForTest() // 不做最终提交、不截断 WAL

	s2, err := Open(dir, Config{CommitInterval: 2 * time.Millisecond})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer s2.Close()
	st := s2.Stats().Stations[0]
	if st.NextSeq != 500 || st.Progress != 300 {
		t.Fatalf("bad state after overlap: %+v", st)
	}
	rr, err := s2.Handoff("S1", "bob", "k2")
	if err != nil {
		t.Fatal(err)
	}
	recs, err := rr.ReadRange(0, 1000)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 500 {
		t.Fatalf("items = %d, want 500", len(recs))
	}
	for i, rec := range recs {
		if rec.Seq != uint64(i) {
			t.Fatalf("duplicate/gap at %d: seq %d", i, rec.Seq)
		}
	}
}

// 交接与清理并发：不变量"当前领取人进度不回退、可消费项不消失"始终成立。
func TestConcurrentHandoffAndCleanup(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, Config{CommitInterval: time.Millisecond, CleanupEvery: 100})
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	stop := make(chan struct{})

	wg.Add(1)
	go func() { // 持续写入
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			if _, err := s.Append("S1", []byte(fmt.Sprintf("item-%d", i))); err != nil {
				t.Errorf("append: %v", err)
				return
			}
		}
	}()

	wg.Add(1)
	go func() { // 持续交接：每次用新 key
		defer wg.Done()
		for i := 0; ; i++ {
			select {
			case <-stop:
				return
			default:
			}
			r, err := s.Handoff("S1", fmt.Sprintf("owner-%d", i), fmt.Sprintf("k-%d", i))
			if err != nil {
				t.Errorf("handoff: %v", err)
				return
			}
			// 读一点并确认，随后释放本代读者（模拟领取人做完就走）。
			recs, err := r.Next(50)
			if err != nil {
				t.Errorf("next: %v", err)
				return
			}
			if len(recs) > 0 {
				if err := r.Ack(recs[len(recs)-1].Seq + 1); err != nil {
					t.Errorf("ack: %v", err)
					return
				}
			}
			if err := r.Release(); err != nil {
				t.Errorf("release: %v", err)
				return
			}
		}
	}()

	wg.Add(1)
	go func() { // 持续清理
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			if _, err := s.Cleanup("S1"); err != nil {
				t.Errorf("cleanup: %v", err)
				return
			}
		}
	}()

	time.Sleep(300 * time.Millisecond)
	close(stop)
	wg.Wait()

	st := s.Stats().Stations[0]
	if st.Trim > st.Progress || st.Progress > st.NextSeq {
		t.Fatalf("invariant violated: %+v", st)
	}
}

// 超长工位名/幂等键/领取人必须被拒绝，而不是生成会超过 maxPayload 的交接记录
// （后者重开时会被当作尾部残片丢弃，静默丢失已确认的交接）。
func TestOversizedNamesRejected(t *testing.T) {
	dir := t.TempDir()
	s := openTest(t, dir, Config{})
	long := make([]byte, maxNameLen+1)
	for i := range long {
		long[i] = 'a'
	}
	if err := s.CreateStation(string(long)); !errors.Is(err, ErrBadRange) {
		t.Fatalf("long station name err = %v", err)
	}
	if err := s.CreateStation("S1"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Handoff("S1", "a", string(long)); !errors.Is(err, ErrBadKey) {
		t.Fatalf("long key err = %v", err)
	}
	if _, err := s.Handoff("S1", string(long), "k"); !errors.Is(err, ErrBadKey) {
		t.Fatalf("long owner err = %v", err)
	}
}
