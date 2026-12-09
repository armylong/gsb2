package kv

import (
	"fmt"
	"path/filepath"
	"testing"
	"time"
)

// TestDeletePersistsAcrossReopen 删除必须落盘，重启后键确实不存在。
func TestDeletePersistsAcrossReopen(t *testing.T) {
	opt := testOpts()
	dir := filepath.Join(t.TempDir(), "delpersist")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Update(func(txn *Txn) error {
		if err := txn.Put([]byte("a"), []byte("1")); err != nil {
			return err
		}
		return txn.Put([]byte("b"), []byte("2"))
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Update(func(txn *Txn) error { return txn.Delete([]byte("a")) }); err != nil {
		t.Fatal(err)
	}
	db = reopen(t, db, dir, opt)
	defer db.Close()

	err = db.View(func(txn *Txn) error {
		if _, ok, _ := txn.Get([]byte("a")); ok {
			return fmt.Errorf("deleted key reappeared after reopen")
		}
		if v, ok, _ := txn.Get([]byte("b")); !ok || string(v) != "2" {
			return fmt.Errorf("sibling key damaged")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestRecreateAfterDelete 删除后重新写入，重启后得到新值而非旧值或墓碑。
func TestRecreateAfterDelete(t *testing.T) {
	opt := testOpts()
	dir := filepath.Join(t.TempDir(), "recreate")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	_ = db.Update(func(txn *Txn) error { return txn.Put([]byte("k"), []byte("v1")) })
	_ = db.Update(func(txn *Txn) error { return txn.Delete([]byte("k")) })
	_ = db.Update(func(txn *Txn) error { return txn.Put([]byte("k"), []byte("v2")) })
	db = reopen(t, db, dir, opt)
	defer db.Close()
	err = db.View(func(txn *Txn) error {
		v, ok, _ := txn.Get([]byte("k"))
		if !ok || string(v) != "v2" {
			return fmt.Errorf("recreated key wrong: %q ok=%v", v, ok)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestRecoveryTimeBounded 量化恢复耗时：十万条已提交数据应在合理时间内重放完成。
// 预置阶段关闭 fsync 以聚焦“重放成本”本身；fsync 持久化语义由其他用例覆盖。
func TestRecoveryTimeBounded(t *testing.T) {
	seedOpt := testOpts()
	seedOpt.MaxSegmentBytes = 4 << 20
	seedOpt.SyncWAL = false
	dir := filepath.Join(t.TempDir(), "recoverytime")
	db, err := Open(dir, seedOpt)
	if err != nil {
		t.Fatal(err)
	}
	const n = 100000
	for i := 0; i < n; i++ {
		if err := db.Update(func(txn *Txn) error {
			return txn.Put([]byte(fmt.Sprintf("rt-%06d", i)), []byte("payload"))
		}); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	// 恢复阶段用默认（含 fsync 写入能力）配置打开。
	reopenOpt := testOpts()
	reopenOpt.MaxSegmentBytes = 4 << 20
	start := time.Now()
	db2, err := Open(dir, reopenOpt)
	if err != nil {
		t.Fatal(err)
	}
	elapsed := time.Since(start)
	defer db2.Close()

	if db2.idx.keyCount() != n {
		t.Fatalf("recovered key count = %d want %d", db2.idx.keyCount(), n)
	}
	// 十万键重放应在 5 秒内完成（本地环境通常远低于此）。
	if elapsed > 5*time.Second {
		t.Fatalf("recovery too slow: %v for %d keys", elapsed, n)
	}
	t.Logf("恢复 %d 键耗时 %v (%.0f keys/sec)", n, elapsed, float64(n)/elapsed.Seconds())

	// 抽查首尾键。
	err = db2.View(func(txn *Txn) error {
		if _, ok, _ := txn.Get([]byte(fmt.Sprintf("rt-%06d", 0))); !ok {
			return fmt.Errorf("first key missing")
		}
		if _, ok, _ := txn.Get([]byte(fmt.Sprintf("rt-%06d", n-1))); !ok {
			return fmt.Errorf("last key missing")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestEmptyDBReopen 空库可以反复打开关闭。
func TestEmptyDBReopen(t *testing.T) {
	opt := testOpts()
	dir := filepath.Join(t.TempDir(), "empty")
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}
	db = reopen(t, db, dir, opt)
	defer db.Close()
	if db.Stats().Keys != 0 {
		t.Fatalf("empty db has %d keys", db.Stats().Keys)
	}
}
