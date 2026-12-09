package kv

import (
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"
	"time"
)

func testOpts() *Options {
	o := DefaultOptions()
	// 测试用小分段、短周期，让压缩和回收更快被触发。
	o.MaxSegmentBytes = 64 * 1024
	o.CompactSealedThreshold = 128 * 1024
	o.GCInterval = 50 * time.Millisecond
	o.CompactInterval = 100 * time.Millisecond
	return o
}

func openTestDB(t *testing.T, name string) (*DB, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), name)
	db, err := Open(dir, testOpts())
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	return db, dir
}

func TestBasicPutGet(t *testing.T) {
	db, _ := openTestDB(t, "basic")
	defer db.Close()

	if err := db.Update(func(txn *Txn) error {
		return txn.Put([]byte("a"), []byte("1"))
	}); err != nil {
		t.Fatalf("put: %v", err)
	}

	err := db.View(func(txn *Txn) error {
		v, ok, err := txn.Get([]byte("a"))
		if err != nil || !ok || string(v) != "1" {
			return fmt.Errorf("get = %q,%v,%v", v, ok, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	if err := db.Update(func(txn *Txn) error { return txn.Delete([]byte("a")) }); err != nil {
		t.Fatalf("delete: %v", err)
	}
	err = db.View(func(txn *Txn) error {
		_, ok, _ := txn.Get([]byte("a"))
		if ok {
			return errors.New("deleted key still visible")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestReadOnlyRejectsWrites(t *testing.T) {
	db, _ := openTestDB(t, "ro")
	defer db.Close()
	err := db.View(func(txn *Txn) error {
		if err := txn.Put([]byte("k"), []byte("v")); !errors.Is(err, ErrReadOnly) {
			return fmt.Errorf("want ErrReadOnly, got %v", err)
		}
		if err := txn.Delete([]byte("k")); !errors.Is(err, ErrReadOnly) {
			return fmt.Errorf("want ErrReadOnly, got %v", err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDirtyWriteNotVisible(t *testing.T) {
	db, _ := openTestDB(t, "dirty")
	defer db.Close()

	// 事务 A 写入但不提交，事务 B 必须看不到。
	txnA, err := db.Begin(false)
	if err != nil {
		t.Fatal(err)
	}
	if err := txnA.Put([]byte("x"), []byte("uncommitted")); err != nil {
		t.Fatal(err)
	}
	err = db.View(func(txn *Txn) error {
		if _, ok, _ := txn.Get([]byte("x")); ok {
			return errors.New("dirty write visible to other txn")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := txnA.Rollback(); err != nil {
		t.Fatal(err)
	}
	err = db.View(func(txn *Txn) error {
		if _, ok, _ := txn.Get([]byte("x")); ok {
			return errors.New("rolled back write survived")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestRepeatableRead(t *testing.T) {
	db, _ := openTestDB(t, "rr")
	defer db.Close()

	if err := db.Update(func(txn *Txn) error {
		return txn.Put([]byte("k"), []byte("v0"))
	}); err != nil {
		t.Fatal(err)
	}

	// 长事务 T1 拿快照。
	t1, err := db.Begin(false)
	if err != nil {
		t.Fatal(err)
	}
	v, ok, _ := t1.Get([]byte("k"))
	if !ok || string(v) != "v0" {
		t.Fatalf("first read = %q,%v", v, ok)
	}

	// 并发事务把 k 改成 v1 并提交。
	if err := db.Update(func(txn *Txn) error {
		return txn.Put([]byte("k"), []byte("v1"))
	}); err != nil {
		t.Fatal(err)
	}

	// T1 再次读必须仍是 v0（可重复读）。
	v, ok, _ = t1.Get([]byte("k"))
	if !ok || string(v) != "v0" {
		t.Fatalf("non-repeatable read: got %q (ok=%v), want v0", v, ok)
	}
	if err := t1.Rollback(); err != nil {
		t.Fatal(err)
	}

	// 新事务看到 v1。
	err = db.View(func(txn *Txn) error {
		v, ok, _ := txn.Get([]byte("k"))
		if !ok || string(v) != "v1" {
			return fmt.Errorf("new snapshot sees %q,%v", v, ok)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestWriteWriteConflict(t *testing.T) {
	db, _ := openTestDB(t, "ww")
	defer db.Close()

	if err := db.Update(func(txn *Txn) error {
		return txn.Put([]byte("k"), []byte("0"))
	}); err != nil {
		t.Fatal(err)
	}

	t1, _ := db.Begin(false)
	t2, _ := db.Begin(false)
	if err := t1.Put([]byte("k"), []byte("1")); err != nil {
		t.Fatal(err)
	}
	if err := t2.Put([]byte("k"), []byte("2")); err != nil {
		t.Fatal(err)
	}
	if err := t1.Commit(); err != nil {
		t.Fatalf("first commit should win: %v", err)
	}
	if err := t2.Commit(); !errors.Is(err, ErrConflict) {
		t.Fatalf("second commit must conflict, got %v", err)
	}

	// 至多一方成功，值是 t1 的。
	err := db.View(func(txn *Txn) error {
		v, ok, _ := txn.Get([]byte("k"))
		if !ok || string(v) != "1" {
			return fmt.Errorf("unexpected value %q", v)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

func TestDisjointKeysNoConflict(t *testing.T) {
	db, _ := openTestDB(t, "disjoint")
	defer db.Close()

	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			err := db.Update(func(txn *Txn) error {
				k := []byte(fmt.Sprintf("key-%04d", i))
				return txn.Put(k, []byte(fmt.Sprintf("v%d", i)))
			})
			if err != nil {
				t.Errorf("disjoint commit failed: %v", err)
			}
		}(i)
	}
	wg.Wait()
}

func TestReadYourWrites(t *testing.T) {
	db, _ := openTestDB(t, "ryw")
	defer db.Close()
	err := db.Update(func(txn *Txn) error {
		if err := txn.Put([]byte("k"), []byte("a")); err != nil {
			return err
		}
		v, ok, _ := txn.Get([]byte("k"))
		if !ok || string(v) != "a" {
			return errors.New("cannot read own write")
		}
		if err := txn.Delete([]byte("k")); err != nil {
			return err
		}
		if _, ok, _ := txn.Get([]byte("k")); ok {
			return errors.New("own delete not visible")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
