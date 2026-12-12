package batchdb

import (
	"fmt"
	"path/filepath"
	"testing"
)

func openTest(t *testing.T, dir string, opts Options) *DB {
	t.Helper()
	db, err := Open(dir, opts)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func mustWait(t *testing.T, r *Receipt) {
	t.Helper()
	if err := r.Wait(); err != nil {
		t.Fatalf("wait: %v", err)
	}
}

func TestBasicWriteRead(t *testing.T) {
	dir := t.TempDir()
	db := openTest(t, dir, Options{})
	w := db.NewWriteBatch()
	w.CreateBatch(7)
	w.PutOriginal(7, 1, 10.5)
	w.PutOriginal(7, 2, 11.5)
	w.PutOriginal(7, 3, 12.5)
	mustWait(t, w.Commit())

	sn, err := db.Snapshot()
	if err != nil {
		t.Fatal(err)
	}
	defer sn.Close()
	s, ok, err := sn.GetSample(7, 2)
	if err != nil || !ok {
		t.Fatalf("get sample: ok=%v err=%v", ok, err)
	}
	if s.Weight != 11.5 || s.Batch != 7 || s.No != 2 || s.Kind != KindOriginal {
		t.Fatalf("bad sample: %+v", s)
	}
	bi, ok, err := sn.GetBatch(7)
	if err != nil || !ok {
		t.Fatalf("get batch: ok=%v err=%v", ok, err)
	}
	if bi.ID != 7 {
		t.Fatalf("bad batch: %+v", bi)
	}
	cur := sn.Samples(7)
	var got []SampleNo
	for {
		s, ok := cur.Next()
		if !ok {
			break
		}
		got = append(got, s.No)
	}
	if fmt.Sprint(got) != "[1 2 3]" {
		t.Fatalf("samples: %v", got)
	}
}

func TestCorrectionWins(t *testing.T) {
	dir := t.TempDir()
	db := openTest(t, dir, Options{})
	w := db.NewWriteBatch()
	w.CreateBatch(1)
	w.PutOriginal(1, 1, 10)
	mustWait(t, w.Commit())

	sn1, _ := db.Snapshot()
	defer sn1.Close()

	w = db.NewWriteBatch()
	w.Correct(1, 1, 20)
	mustWait(t, w.Commit())

	sn2, _ := db.Snapshot()
	defer sn2.Close()

	if s, _, _ := sn1.GetSample(1, 1); s.Weight != 10 {
		t.Fatalf("old snapshot changed: %+v", s)
	}
	if s, _, _ := sn2.GetSample(1, 1); s.Weight != 20 {
		t.Fatalf("new snapshot wrong: %+v", s)
	}
}

func TestVoidAndBatchAtomicity(t *testing.T) {
	dir := t.TempDir()
	db := openTest(t, dir, Options{})
	w := db.NewWriteBatch()
	w.CreateBatch(3)
	w.PutOriginal(3, 1, 1)
	w.PutOriginal(3, 2, 2)
	mustWait(t, w.Commit())

	w = db.NewWriteBatch()
	w.Void(3, 1)
	mustWait(t, w.Commit())

	sn, _ := db.Snapshot()
	defer sn.Close()
	if _, ok, _ := sn.GetSample(3, 1); ok {
		t.Fatal("voided sample still visible")
	}
	cur := sn.Samples(3)
	n := 0
	for {
		if _, ok := cur.Next(); !ok {
			break
		}
		n++
	}
	if n != 1 {
		t.Fatalf("expected 1 sample, got %d", n)
	}
	// IncludeVoided sees it.
	cur = sn.Samples(3).IncludeVoided()
	n = 0
	for {
		if _, ok := cur.Next(); !ok {
			break
		}
		n++
	}
	if n != 2 {
		t.Fatalf("expected 2 samples incl voided, got %d", n)
	}
}

func TestReopenRecovery(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), SampleNo(i), float64(i))
		mustWait(t, w.Commit())
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	sn, _ := db2.Snapshot()
	defer sn.Close()
	for i := 0; i < 100; i++ {
		s, ok, err := sn.GetSample(BatchID(i), SampleNo(i))
		if err != nil || !ok {
			t.Fatalf("sample %d lost: %v %v", i, ok, err)
		}
		if s.Weight != float64(i) {
			t.Fatalf("sample %d wrong weight: %v", i, s.Weight)
		}
	}
}

func TestFlushAndReopen(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 16 << 10})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 500; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), SampleNo(i), float64(i))
		mustWait(t, w.Commit())
	}
	if err := db.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	sn, _ := db2.Snapshot()
	defer sn.Close()
	n := 0
	cur := sn.AllSamples()
	for {
		if _, ok := cur.Next(); !ok {
			break
		}
		n++
	}
	if n != 500 {
		t.Fatalf("expected 500 samples, got %d", n)
	}
}

func TestScanSamplesPaging(t *testing.T) {
	dir := t.TempDir()
	db := openTest(t, dir, Options{})
	for b := 1; b <= 10; b++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(b))
		for s := 0; s < 5; s++ {
			w.PutOriginal(BatchID(b), SampleNo(s), float64(b*100+s))
		}
		mustWait(t, w.Commit())
	}
	sn, _ := db.Snapshot()
	defer sn.Close()
	var all []Sample
	from := SampleKey{}
	for {
		page, more, err := sn.ScanSamples(from, 7)
		if err != nil {
			t.Fatal(err)
		}
		all = append(all, page...)
		if !more {
			break
		}
		last := page[len(page)-1]
		from = SampleKey{Batch: last.Batch, No: last.No + 1}
	}
	if len(all) != 50 {
		t.Fatalf("expected 50, got %d", len(all))
	}
	// Check ordering.
	for i := 1; i < len(all); i++ {
		if all[i].Batch < all[i-1].Batch ||
			(all[i].Batch == all[i-1].Batch && all[i].No <= all[i-1].No) {
			t.Fatalf("out of order at %d: %+v then %+v", i, all[i-1], all[i])
		}
	}
}

func TestSnapshotStableWhileWriting(t *testing.T) {
	dir := t.TempDir()
	db := openTest(t, dir, Options{MemtableBytes: 8 << 10, DisableBackgroundCompaction: false})
	for i := 0; i < 50; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), 1, 1)
		mustWait(t, w.Commit())
	}
	sn, _ := db.Snapshot()
	defer sn.Close()
	// Write a lot more, forcing flushes and compactions.
	for i := 50; i < 2000; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), 1, 1)
		mustWait(t, w.Commit())
	}
	n := 0
	cur := sn.AllSamples()
	for {
		if _, ok := cur.Next(); !ok {
			break
		}
		n++
	}
	if n != 50 {
		t.Fatalf("snapshot saw %d samples, want 50", n)
	}
}

func TestDirLock(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := Open(dir, Options{}); err == nil {
		t.Fatal("opened locked dir twice")
	}
	_ = filepath.Join(dir, "x")
}
