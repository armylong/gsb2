package kv

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// TestSeqMonotonicAcrossReopen 验证压缩/重启后提交序号单调递增，
// 这是快照隔离不出现“版本时光倒流”的基础。
func TestSeqMonotonicAcrossReopen(t *testing.T) {
	opt := testOpts()
	opt.CompactSealedThreshold = 8192
	opt.MaxSegmentBytes = 8192
	dir := filepath.Join(t.TempDir(), "seqmono")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	for round := 0; round < 4; round++ {
		for i := 0; i < 100; i++ {
			if err := db.Update(func(txn *Txn) error {
				return txn.Put([]byte(fmt.Sprintf("k-%04d", i)), []byte(fmt.Sprintf("r%d", round)))
			}); err != nil {
				t.Fatal(err)
			}
		}
		db.triggerCompaction()
		time.Sleep(80 * time.Millisecond)
		seqBefore := db.commitSeq.Load()
		db = reopen(t, db, dir, opt)
		if db.commitSeq.Load() < seqBefore {
			t.Fatalf("commit seq went backwards: %d -> %d", seqBefore, db.commitSeq.Load())
		}
	}
	db.Close()
}

// TestLongSnapshotSurvivesCompaction 是需求 2 的针对性验证：
// 旧快照事务存活期间，后台多轮压缩后，它开始时能读到的历史版本依旧可读，
// 且它开始前不存在的键不会凭空出现。
func TestLongSnapshotSurvivesCompaction(t *testing.T) {
	opt := testOpts()
	opt.CompactSealedThreshold = 4096
	opt.MaxSegmentBytes = 4096
	opt.CompactInterval = 40 * time.Millisecond
	dir := filepath.Join(t.TempDir(), "longsnap")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	// 初始版本。
	if err := db.Update(func(txn *Txn) error {
		return txn.Put([]byte("a"), []byte("a0"))
	}); err != nil {
		t.Fatal(err)
	}

	// 旧事务在此刻拿快照。
	old, err := db.Begin(true)
	if err != nil {
		t.Fatal(err)
	}
	oldSnap := old.SnapshotSeq()

	// 大量写入 + 多代更新，驱动多轮压缩与 GC。
	// 对热键 a 的并发更新可能触发正常的写写冲突，按 SI 语义重试即可；
	// bulk-* 为每轮唯一新键，不参与冲突。
	var lastA string
	for i := 0; i < 500; i++ {
		bulkKey := fmt.Sprintf("bulk-%04d", i)
		newA := fmt.Sprintf("a%d", i+1)
		for attempt := 0; ; attempt++ {
			err := db.Update(func(txn *Txn) error {
				if err := txn.Put([]byte("a"), []byte(newA)); err != nil {
					return err
				}
				return txn.Put([]byte(bulkKey), make([]byte, 64))
			})
			if err == nil {
				lastA = newA
				break
			}
			if !errors.Is(err, ErrConflict) {
				t.Fatal(err)
			}
			if attempt > 100 {
				t.Fatalf("key a kept conflicting: %v", err)
			}
		}
	}
	time.Sleep(400 * time.Millisecond)
	if db.Stats().Compactions < 2 {
		t.Fatalf("expected multiple compactions, got %d", db.Stats().Compactions)
	}

	// 旧快照读 a 必须仍是 a0；GC 不能回收它仍需引用的版本。
	v, ok, err := old.Get([]byte("a"))
	if err != nil {
		t.Fatal(err)
	}
	if !ok || string(v) != "a0" {
		t.Fatalf("old snapshot lost historical version: %q ok=%v snap=%d", v, ok, oldSnap)
	}
	// 旧快照开始后才写入的键对它不可见。
	if _, ok, _ := old.Get([]byte("bulk-0499")); ok {
		t.Fatal("old snapshot sees key committed after it began")
	}
	if err := old.Rollback(); err != nil {
		t.Fatal(err)
	}

	// 新快照看到最新值（最后一次成功写入的值）。
	err = db.View(func(txn *Txn) error {
		v, ok, _ := txn.Get([]byte("a"))
		if !ok || string(v) != lastA {
			return fmt.Errorf("new snapshot sees %q,%v want %q", v, ok, lastA)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestGarbageTailAfterHardKill 模拟进程在组提交写入过程中被强杀：
// 直接在活动段尾部拼接“完整帧 + 半帧 + 随机翻转字节”，重启后必须
// 截掉尾部，完整帧之前已提交的数据无损。
func TestGarbageTailAfterHardKill(t *testing.T) {
	opt := testOpts()
	dir := filepath.Join(t.TempDir(), "hardkill")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	const n = 80
	for i := 0; i < n; i++ {
		if err := db.Update(func(txn *Txn) error {
			return txn.Put([]byte(fmt.Sprintf("hk-%03d", i)), []byte("committed"))
		}); err != nil {
			t.Fatal(err)
		}
	}
	active := segPath(dir, db.wal.activeFileID())
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	// 追加：一个 CRC 错误的完整帧 + 一段随机残字节。
	bad := encodeFrame(recPut, encodePutPayload(999999, 999999, []byte("bad"), []byte("x")))
	bad[len(bad)-1] ^= 0xFF // 破坏 CRC
	garbage := []byte{0x4B, 0x56, 0x45, 0x47, 0x00, 0x00, 0x10, 0x00, 0x02, 0xAB, 0xCD}
	f, err := os.OpenFile(active, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(append(bad, garbage...)); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	db2, err := Open(dir, opt)
	if err != nil {
		t.Fatalf("reopen after hard kill: %v", err)
	}
	defer db2.Close()
	for i := 0; i < n; i++ {
		err := db2.View(func(txn *Txn) error {
			v, ok, _ := txn.Get([]byte(fmt.Sprintf("hk-%03d", i)))
			if !ok || string(v) != "committed" {
				return fmt.Errorf("hk-%03d lost", i)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	// 坏数据不得出现。
	if _, ok, _ := func() ([]byte, bool, error) {
		var v []byte
		var found bool
		err := db2.View(func(txn *Txn) error {
			v, found, _ = txn.Get([]byte("bad"))
			return nil
		})
		return v, found, err
	}(); ok {
		t.Fatal("corrupted tail record became visible")
	}
	// 截断后活动段可继续正常追加。
	if err := db2.Update(func(txn *Txn) error { return txn.Put([]byte("post"), []byte("1")) }); err != nil {
		t.Fatal(err)
	}
}

// TestFileIDsGloballyUnique 验证段与快照共用编号空间后，
// 任何时刻都不存在同号的 .seg 与 .snap 文件，且编号跨重启单调。
func TestFileIDsGloballyUnique(t *testing.T) {
	opt := testOpts()
	opt.CompactSealedThreshold = 4096
	opt.MaxSegmentBytes = 4096
	opt.CompactInterval = 30 * time.Millisecond
	dir := filepath.Join(t.TempDir(), "fileid")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	for round := 0; round < 3; round++ {
		for i := 0; i < 200; i++ {
			if err := db.Update(func(txn *Txn) error {
				return txn.Put([]byte(fmt.Sprintf("f-%04d", i)), []byte("x"))
			}); err != nil {
				t.Fatal(err)
			}
		}
		time.Sleep(120 * time.Millisecond) // 让后台压缩跑出快照
		assertUniqueIDs(t, dir)
		db = reopen(t, db, dir, opt)
		assertUniqueIDs(t, dir)
	}
	db.Close()
}

func assertUniqueIDs(t *testing.T, dir string) {
	t.Helper()
	snaps, err := listNumbered(dir, snapSuffix)
	if err != nil {
		t.Fatal(err)
	}
	segs, err := listNumbered(dir, segSuffix)
	if err != nil {
		t.Fatal(err)
	}
	seen := make(map[uint64]string)
	for _, nf := range snaps {
		if other, dup := seen[nf.id]; dup {
			t.Fatalf("duplicate file id %d: %s and %s", nf.id, other, nf.path)
		}
		seen[nf.id] = nf.path
	}
	for _, nf := range segs {
		if other, dup := seen[nf.id]; dup {
			t.Fatalf("seg/snap id collision %d: %s and %s", nf.id, other, nf.path)
		}
		seen[nf.id] = nf.path
	}
}

// TestSnapshotFilesBounded 验证多轮压缩后旧快照被回收，快照文件数有界，
// 磁盘占用不会随压缩次数无限增长。
func TestSnapshotFilesBounded(t *testing.T) {
	opt := testOpts()
	opt.CompactSealedThreshold = 4096
	opt.MaxSegmentBytes = 4096
	opt.CompactInterval = 20 * time.Millisecond
	dir := filepath.Join(t.TempDir(), "snapbounded")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	for round := 0; round < 20; round++ {
		for i := 0; i < 100; i++ {
			if err := db.Update(func(txn *Txn) error {
				return txn.Put([]byte(fmt.Sprintf("b-%04d", i)), make([]byte, 64))
			}); err != nil {
				t.Fatal(err)
			}
		}
		time.Sleep(30 * time.Millisecond)
	}
	snaps, err := listNumbered(dir, snapSuffix)
	if err != nil {
		t.Fatal(err)
	}
	segs, err := listNumbered(dir, segSuffix)
	if err != nil {
		t.Fatal(err)
	}
	if len(snaps) > 2 {
		t.Fatalf("old snapshots not reclaimed: %d snapshot files remain", len(snaps))
	}
	// 段数同样应保持在低位（少量封存段 + 一个活动段）。
	if len(segs) > 5 {
		t.Fatalf("segments accumulate without bound: %d", len(segs))
	}
}

// TestConcurrentCommitsNoLostWrite 高并发下所有成功提交的最终值必须可追溯，
// 不允许已确认提交的写入凭空消失。每个共享键记录所有成功提交，最终值必为其一。
func TestConcurrentCommitsNoLostWrite(t *testing.T) {
	db, _ := openTestDB(t, "nolost")
	defer db.Close()

	const keys = 32
	var mu sync.Mutex
	accepted := make(map[string]map[string]struct{}, keys)
	for i := 0; i < keys; i++ {
		accepted[fmt.Sprintf("cw-%02d", i)] = make(map[string]struct{})
	}

	var wg sync.WaitGroup
	for g := 0; g < 32; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 300; i++ {
				k := fmt.Sprintf("cw-%02d", (g+i)%keys)
				val := fmt.Sprintf("g%d-i%d", g, i)
				err := db.Update(func(txn *Txn) error { return txn.Put([]byte(k), []byte(val)) })
				if err == nil {
					mu.Lock()
					accepted[k][val] = struct{}{}
					mu.Unlock()
				} else if !errors.Is(err, ErrConflict) {
					t.Errorf("unexpected err: %v", err)
					return
				}
			}
		}(g)
	}
	wg.Wait()

	for k := range accepted {
		var final string
		if err := db.View(func(txn *Txn) error {
			v, ok, _ := txn.Get([]byte(k))
			if !ok {
				return errors.New("committed key missing")
			}
			final = string(v)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if _, ok := accepted[k][final]; !ok {
			t.Fatalf("key %s final value %q is not any committed value", k, final)
		}
	}
}
