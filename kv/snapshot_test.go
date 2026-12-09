package kv

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
)

func frameMagicByte0() byte { return byte(frameMagic >> 24) }

func TestSnapshotWatermarkKeepsOldVersions(t *testing.T) {
	db, _ := openTestDB(t, "watermark")
	defer db.Close()

	// 写入 k=v1 并提交。
	if err := db.Update(func(txn *Txn) error { return txn.Put([]byte("k"), []byte("v1")) }); err != nil {
		t.Fatal(err)
	}

	// 长事务持有旧快照。
	oldTxn, err := db.Begin(true)
	if err != nil {
		t.Fatal(err)
	}

	// 连续更新产生多代旧版本。
	for i := 2; i <= 6; i++ {
		if err := db.Update(func(txn *Txn) error {
			return txn.Put([]byte("k"), []byte(fmt.Sprintf("v%d", i)))
		}); err != nil {
			t.Fatal(err)
		}
	}

	// 即使强制 GC，旧快照事务仍必须读到它开始时的 v1。
	db.forceGC()
	v, ok, _ := oldTxn.Get([]byte("k"))
	if !ok || string(v) != "v1" {
		t.Fatalf("old snapshot broken after GC: %q,%v", v, ok)
	}

	// 新事务看到最新 v6。
	err = db.View(func(txn *Txn) error {
		v, ok, _ := txn.Get([]byte("k"))
		if !ok || string(v) != "v6" {
			return fmt.Errorf("new txn sees %q,%v", v, ok)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	if err := oldTxn.Rollback(); err != nil {
		t.Fatal(err)
	}

	// 旧快照释放后，再 GC 应能把历史版本回收到只剩最新。
	db.forceGC()
	st := db.Stats()
	if st.Versions > st.Keys {
		t.Fatalf("old versions not reclaimed after snapshot release: versions=%d keys=%d", st.Versions, st.Keys)
	}
}

func TestCompactionPreservesDataAndOldSnapshots(t *testing.T) {
	opt := testOpts()
	opt.CompactSealedThreshold = 4096
	opt.MaxSegmentBytes = 4096
	dir := t.TempDir() + "/comp"
	db, err := Open(dir, opt)
	if err != nil {
		t.Fatal(err)
	}

	// 先持有一个旧快照事务。
	oldTxn, _ := db.Begin(true)

	for i := 0; i < 300; i++ {
		if err := db.Update(func(txn *Txn) error {
			return txn.Put([]byte(fmt.Sprintf("comp-%04d", i)), []byte(fmt.Sprintf("value-%04d", i)))
		}); err != nil {
			t.Fatal(err)
		}
	}
	// 主动触发压缩并等待其完成（循环串行，触发后轮询统计）。
	db.triggerCompaction()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) && db.Stats().Compactions == 0 {
		time.Sleep(10 * time.Millisecond)
	}
	if db.Stats().Compactions == 0 {
		t.Fatal("compaction did not run")
	}

	// 压缩后旧快照依旧可用、新写入的数据与旧数据都在。
	if _, ok, _ := oldTxn.Get([]byte("comp-0001")); ok {
		// 旧快照开始于任何写入之前，理应看不到这些键。
		t.Fatal("old snapshot should predate all writes")
	}
	if err := oldTxn.Rollback(); err != nil {
		t.Fatal(err)
	}
	err = db.View(func(txn *Txn) error {
		for i := 0; i < 300; i++ {
			v, ok, _ := txn.Get([]byte(fmt.Sprintf("comp-%04d", i)))
			want := fmt.Sprintf("value-%04d", i)
			if !ok || string(v) != want {
				return fmt.Errorf("key %d after compaction: %q,%v", i, v, ok)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// 重启：此时磁盘上应包含快照 + 活动段，恢复后数据依旧完整。
	db = reopen(t, db, dir, opt)
	defer db.Close()
	err = db.View(func(txn *Txn) error {
		v, ok, _ := txn.Get([]byte("comp-0299"))
		if !ok || string(v) != "value-0299" {
			return fmt.Errorf("after reopen: %q,%v", v, ok)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestMemoryReclaimSteady(t *testing.T) {
	db, _ := openTestDB(t, "mem")
	defer db.Close()

	// 固定键集合反复覆写，制造大量历史版本。
	for round := 0; round < 20; round++ {
		var wg sync.WaitGroup
		for i := 0; i < 100; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				_ = db.Update(func(txn *Txn) error {
					return txn.Put([]byte(fmt.Sprintf("hot-%03d", i)), []byte(fmt.Sprintf("r%d", round)))
				})
			}(i)
		}
		wg.Wait()
		db.forceGC()
	}
	st := db.Stats()
	// 没有长事务时，每个键只保留一个版本；版本数不应随轮次增长。
	if st.Versions > st.Keys*1 {
		t.Fatalf("versions accumulate without bound: versions=%d keys=%d", st.Versions, st.Keys)
	}
	if st.VersionsFreed == 0 {
		t.Fatal("GC never reclaimed versions")
	}
}

func TestForEachSnapshotConsistency(t *testing.T) {
	db, _ := openTestDB(t, "foreach")
	defer db.Close()
	for i := 0; i < 20; i++ {
		_ = db.Update(func(txn *Txn) error {
			return txn.Put([]byte(fmt.Sprintf("k%02d", i)), []byte("v"))
		})
	}
	count := 0
	err := db.View(func(txn *Txn) error {
		return txn.ForEach(func(key, val []byte) error {
			if len(key) == 0 || string(val) != "v" {
				return errors.New("bad callback payload")
			}
			count++
			return nil
		})
	})
	if err != nil {
		t.Fatal(err)
	}
	if count != 20 {
		t.Fatalf("foreach count = %d want 20", count)
	}
}

func BenchmarkMixedReadWrite(b *testing.B) {
	opt := DefaultOptions()
	opt.SyncWAL = false // 微基准：剥离 fsync 系统调用成本，度量引擎本身的并发扩展性
	dir := b.TempDir()
	db, err := Open(dir, opt)
	if err != nil {
		b.Fatal(err)
	}
	defer db.Close()

	const keyspace = 10000
	for i := 0; i < keyspace; i++ {
		_ = db.Update(func(txn *Txn) error {
			return txn.Put([]byte(fmt.Sprintf("bench-%06d", i)), []byte("payload"))
		})
	}

	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		i := 0
		for pb.Next() {
			i++
			if i%5 == 0 {
				_ = db.Update(func(txn *Txn) error {
					return txn.Put([]byte(fmt.Sprintf("bench-%06d", i%keyspace)), []byte("p2"))
				})
			} else {
				_ = db.View(func(txn *Txn) error {
					_, _, _ = txn.Get([]byte(fmt.Sprintf("bench-%06d", i%keyspace)))
					return nil
				})
			}
		}
	})
}
