package lsm

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
)

func testOpts() *Options {
	o := DefaultOptions()
	o.MemTableBytes = 4096
	o.L0Trigger = 3
	o.LevelBaseBytes = 8192
	o.MaxLevels = 4
	o.Logger = func(string, ...any) {}
	return o
}

func openTestDB(t *testing.T) (*DB, string) {
	t.Helper()
	dir := t.TempDir()
	db, err := Open(dir, testOpts())
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db, dir
}

func scanCF(t *testing.T, db *DB, cf string, seq uint64) map[string]string {
	t.Helper()
	snap, err := db.NewSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	defer snap.Close()
	if seq != 0 {
		// Tests use the live snapshot; seq override is not exposed, so this
		// helper scans the current snapshot only.
	}
	it, err := snap.NewIterator(cf)
	if err != nil {
		t.Fatal(err)
	}
	defer it.Close()
	out := map[string]string{}
	for it.Valid() {
		if !it.Deleted() {
			out[string(it.Key())] = string(it.Value())
		}
		it.Next()
	}
	if err := it.Err(); err != nil {
		t.Fatal(err)
	}
	return out
}

func TestBasicCRUDAndSnapshot(t *testing.T) {
	db, _ := openTestDB(t)
	if _, err := db.Put("default", []byte("a"), []byte("1")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Put("default", []byte("b"), []byte("2")); err != nil {
		t.Fatal(err)
	}
	v, ok, err := db.Get("default", []byte("a"))
	if err != nil || !ok || string(v) != "1" {
		t.Fatalf("get a = %q %v %v", v, ok, err)
	}

	snap, err := db.NewSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Put("default", []byte("a"), []byte("NEW")); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Delete("default", []byte("b")); err != nil {
		t.Fatal(err)
	}
	// Old snapshot still sees the pre-write state.
	v, ok, _ = snap.Get("default", []byte("a"))
	if !ok || string(v) != "1" {
		t.Fatalf("snapshot a = %q ok=%v", v, ok)
	}
	v, ok, _ = snap.Get("default", []byte("b"))
	if !ok || string(v) != "2" {
		t.Fatalf("snapshot b = %q ok=%v", v, ok)
	}
	snap.Close()

	// Latest view sees update + delete.
	v, ok, _ = db.Get("default", []byte("a"))
	if !ok || string(v) != "NEW" {
		t.Fatalf("latest a = %q ok=%v", v, ok)
	}
	if _, ok, _ = db.Get("default", []byte("b")); ok {
		t.Fatal("b should be deleted")
	}
}

func TestBatchAtomicAcrossCFs(t *testing.T) {
	db, dir := openTestDB(t)
	if _, err := db.CreateCF("orders"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateCF("ledger"); err != nil {
		t.Fatal(err)
	}
	b := NewBatch()
	b.Put("orders", []byte("ord-1"), []byte("order-body"))
	b.Put("ledger", []byte("led-1"), []byte("txn-1"))
	b.Delete("orders", []byte("ord-old"))
	if _, err := db.Write(b); err != nil {
		t.Fatal(err)
	}
	if v, ok, _ := db.Get("orders", []byte("ord-1")); !ok || string(v) != "order-body" {
		t.Fatal("orders missing")
	}
	if v, ok, _ := db.Get("ledger", []byte("led-1")); !ok || string(v) != "txn-1" {
		t.Fatal("ledger missing")
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, testOpts())
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer db2.Close()
	if v, ok, _ := db2.Get("orders", []byte("ord-1")); !ok || string(v) != "order-body" {
		t.Fatalf("after reopen orders = %q ok=%v", v, ok)
	}
	if v, ok, _ := db2.Get("ledger", []byte("led-1")); !ok || string(v) != "txn-1" {
		t.Fatalf("after reopen ledger = %q ok=%v", v, ok)
	}
}

func TestRecoveryTornWALTail(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, testOpts())
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 20; i++ {
		key := []byte(fmt.Sprintf("k-%03d", i))
		if _, err := db.Put("default", key, []byte(fmt.Sprintf("v-%03d", i))); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	// Simulate a torn append (crash mid-frame).
	wf, err := os.OpenFile(filepath.Join(dir, walName), os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := wf.Write([]byte{0, 0, 0, 40, 1, 2, 3, 4, 9, 9, 9}); err != nil {
		t.Fatal(err)
	}
	wf.Close()

	db2, err := Open(dir, testOpts())
	if err != nil {
		t.Fatalf("reopen with torn wal: %v", err)
	}
	for i := 0; i < 20; i++ {
		key := []byte(fmt.Sprintf("k-%03d", i))
		want := fmt.Sprintf("v-%03d", i)
		if v, ok, err := db2.Get("default", key); err != nil || !ok || string(v) != want {
			t.Fatalf("key %s = %q ok=%v err=%v", key, v, ok, err)
		}
	}
	if _, err := db2.Put("default", []byte("after"), []byte("x")); err != nil {
		t.Fatal(err)
	}
	if err := db2.Close(); err != nil {
		t.Fatal(err)
	}
	db3, err := Open(dir, testOpts())
	if err != nil {
		t.Fatal(err)
	}
	defer db3.Close()
	if v, ok, _ := db3.Get("default", []byte("after")); !ok || string(v) != "x" {
		t.Fatal("post-recovery write lost")
	}
	for i := 0; i < 20; i++ {
		key := []byte(fmt.Sprintf("k-%03d", i))
		if _, ok, err := db3.Get("default", key); err != nil || !ok {
			t.Fatalf("key %s missing after second reopen", key)
		}
	}
}

func TestRecoveryTornManifestTail(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, testOpts())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateCF("cfx"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Put("cfx", []byte("k"), []byte("v")); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	mf, err := os.OpenFile(filepath.Join(dir, manifestName), os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = mf.Write([]byte{0, 0, 0, 100, 0, 0, 0, 0, 1, 2})
	mf.Close()

	db2, err := Open(dir, testOpts())
	if err != nil {
		t.Fatalf("reopen with torn manifest: %v", err)
	}
	defer db2.Close()
	if !contains(db2.ListCFs(), "cfx") {
		t.Fatalf("cfx missing after manifest recovery: %v", db2.ListCFs())
	}
	if v, ok, _ := db2.Get("cfx", []byte("k")); !ok || string(v) != "v" {
		t.Fatalf("cfx k = %q ok=%v", v, ok)
	}
}

func TestFrameCorruptionStopsAtBadFrame(t *testing.T) {
	var buf bytes.Buffer
	p1 := []byte("first-payload")
	p2 := []byte("second-payload")
	p3 := []byte("third-payload")
	buf.Write(encodeFrame(p1))
	f2 := encodeFrame(p2)
	f2[len(f2)-1] ^= 0xff // corrupt last payload byte -> CRC mismatch
	buf.Write(f2)
	buf.Write(encodeFrame(p3))

	var got [][]byte
	res, err := scanFrames(bytes.NewReader(buf.Bytes()), int64(buf.Len()), func(p []byte) error {
		got = append(got, append([]byte(nil), p...))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || string(got[0]) != "first-payload" {
		t.Fatalf("got %v", got)
	}
	if !res.Corrupt || res.BadOffset != int64(len(encodeFrame(p1))) {
		t.Fatalf("res=%+v", res)
	}
}

func TestDropCFWithPinnedSnapshot(t *testing.T) {
	db, dir := openTestDB(t)
	cf, err := db.CreateCF("dropme")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Put("dropme", []byte("k"), []byte("v1")); err != nil {
		t.Fatal(err)
	}
	if err := db.FlushCF("dropme"); err != nil {
		t.Fatal(err)
	}
	snap, err := db.NewSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	sst := sstPath(dir, cf.id, 1)
	if _, err := os.Stat(sst); err != nil {
		t.Fatalf("sst should exist before drop: %v", err)
	}
	if err := db.DropCF("dropme"); err != nil {
		t.Fatal(err)
	}
	// Pinned snapshot still reads the old view.
	v, ok, err := snap.Get("dropme", []byte("k"))
	if err != nil || !ok || string(v) != "v1" {
		t.Fatalf("pinned snapshot read = %q ok=%v err=%v", v, ok, err)
	}
	if _, _, err := db.Get("dropme", []byte("k")); !errors.Is(err, ErrCFNotFound) {
		t.Fatalf("get after drop err=%v", err)
	}
	if _, err := db.CreateCF("dropme"); err != nil {
		t.Fatalf("recreate same name: %v", err)
	}
	snap.Close()

	// Pins released -> the old SST file is unlinked.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := os.Stat(sst); os.IsNotExist(err) {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if _, err := os.Stat(sst); !os.IsNotExist(err) {
		t.Fatalf("pinned sst %s still exists after snapshot close", sst)
	}
}

func TestCompactionKeepsSnapshotAndData(t *testing.T) {
	db, _ := openTestDB(t)
	const n = 300
	for i := 0; i < n; i++ {
		k := []byte(fmt.Sprintf("key-%04d", i%64))
		if _, err := db.Put("default", k, []byte(fmt.Sprintf("v1-%d-%d", i, i%7))); err != nil {
			t.Fatal(err)
		}
	}
	snapOld, err := db.NewSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	oldSeq := snapOld.Seq()
	for i := 0; i < n; i++ {
		k := []byte(fmt.Sprintf("key-%04d", i%64))
		if _, err := db.Put("default", k, []byte(fmt.Sprintf("v2-%d", i))); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.FlushCF("default"); err != nil {
		t.Fatal(err)
	}
	if err := db.CompactCF("default"); err != nil {
		t.Fatal(err)
	}
	// Current state: every key has a v2 value (last write wins per key).
	now := scanCF(t, db, "default", 0)
	for i := 0; i < 64; i++ {
		k := fmt.Sprintf("key-%04d", i)
		// Second loop writes indices 0..299; for key i%64==i the last index
		// is i+256 when <=299 (i<=43), otherwise i+192.
		lastI := i + 192
		if i <= 43 {
			lastI = i + 256
		}
		want := fmt.Sprintf("v2-%d", lastI)
		if now[k] != want {
			t.Fatalf("current %s = %q want %q", k, now[k], want)
		}
	}
	// Old snapshot at oldSeq must still see v1 values.
	it, err := snapOld.NewIterator("default")
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for it.Valid() {
		k := string(it.Key())
		if strings.HasPrefix(k, "key-") {
			count++
			if !strings.HasPrefix(string(it.Value()), "v1-") {
				t.Fatalf("old snapshot key %s value %q not v1", k, it.Value())
			}
		}
		it.Next()
	}
	it.Close()
	if count != 64 {
		t.Fatalf("old snapshot saw %d keys, want 64 (seq=%d)", count, oldSeq)
	}
	snapOld.Close()
}

func TestExportSnapshotIdentical(t *testing.T) {
	db, dir := openTestDB(t)
	if _, err := db.CreateCF("orders"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateCF("ledger"); err != nil {
		t.Fatal(err)
	}
	want := map[string]map[string]string{}
	want["default"] = map[string]string{"d1": "dv", "d2": "dd"}
	want["orders"] = map[string]string{"o1": "order-1", "o2": "order-2"}
	want["ledger"] = map[string]string{"l1": "entry-1", "l2": "entry-2", "l3": "entry-3"}
	for cf, kvs := range want {
		for k, v := range kvs {
			if _, err := db.Put(cf, []byte(k), []byte(v)); err != nil {
				t.Fatal(err)
			}
		}
	}
	if _, err := db.Delete("default", []byte("d2")); err != nil {
		t.Fatal(err)
	}
	delete(want["default"], "d2")

	snap, err := db.NewSnapshot()
	if err != nil {
		t.Fatal(err)
	}
	expDir := filepath.Join(dir, "export")
	if err := db.ExportSnapshotTo(expDir, snap); err != nil {
		t.Fatalf("export: %v", err)
	}
	snap.Close()

	// Source keeps moving after export.
	if _, err := db.Put("orders", []byte("o3"), []byte("after-export")); err != nil {
		t.Fatal(err)
	}

	exp, err := Open(expDir, testOpts())
	if err != nil {
		t.Fatalf("open export: %v", err)
	}
	defer exp.Close()
	gotCFs := exp.ListCFs()
	wantCFs := []string{"default", "ledger", "orders"}
	if sort.StringsAreSorted(gotCFs) == false {
		t.Fatal("cf list not sorted")
	}
	if fmt.Sprint(gotCFs) != fmt.Sprint(wantCFs) {
		t.Fatalf("export cfs = %v want %v", gotCFs, wantCFs)
	}
	for cf, kvs := range want {
		got := scanCF(t, exp, cf, 0)
		if fmt.Sprint(got) != fmt.Sprint(kvs) {
			t.Fatalf("export cf %s mismatch:\n got %v\nwant %v", cf, got, kvs)
		}
	}
	if _, ok, _ := exp.Get("orders", []byte("o3")); ok {
		t.Fatal("export must not contain writes after snapshot")
	}
}

func TestConcurrentCrossCFWrites(t *testing.T) {
	db, dir := openTestDB(t)
	if _, err := db.CreateCF("orders"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateCF("ledger"); err != nil {
		t.Fatal(err)
	}
	const goroutines, per = 8, 100
	var wg sync.WaitGroup
	errCh := make(chan error, goroutines)
	for g := 0; g < goroutines; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < per; i++ {
				id := fmt.Sprintf("g%02d-i%04d", g, i)
				b := NewBatch()
				b.Put("orders", []byte("ord-"+id), []byte("order-"+id))
				b.Put("ledger", []byte("led-"+id), []byte("ledger-"+id))
				if _, err := db.Write(b); err != nil {
					errCh <- err
					return
				}
			}
		}(g)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
	snap, _ := db.NewSnapshot()
	defer snap.Close()
	oi, _ := snap.NewIterator("orders")
	li, _ := snap.NewIterator("ledger")
	oc, lc := 0, 0
	for oi.Valid() {
		oc++
		oi.Next()
	}
	for li.Valid() {
		lc++
		li.Next()
	}
	oi.Close()
	li.Close()
	if oc != goroutines*per || lc != goroutines*per {
		t.Fatalf("counts orders=%d ledger=%d want %d", oc, lc, goroutines*per)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, testOpts())
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	for g := 0; g < goroutines; g++ {
		for i := 0; i < per; i++ {
			id := fmt.Sprintf("g%02d-i%04d", g, i)
			if v, ok, _ := db2.Get("orders", []byte("ord-"+id)); !ok || string(v) != "order-"+id {
				t.Fatalf("missing order %s", id)
			}
			if v, ok, _ := db2.Get("ledger", []byte("led-"+id)); !ok || string(v) != "ledger-"+id {
				t.Fatalf("missing ledger %s", id)
			}
		}
	}
}

func contains(xs []string, s string) bool {
	for _, x := range xs {
		if x == s {
			return true
		}
	}
	return false
}
