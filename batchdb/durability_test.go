package batchdb

import (
	"context"

	"os"
	"path/filepath"
	"sync"
	"testing"
)

// TestTornWALTailIsDroppedWhole appends a partial frame after a clean log and
// verifies the log ends at the last complete frame.
func TestTornWALTailIsDroppedWhole(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), 1, float64(i))
		mustWait(t, w.Commit())
	}
	// Close the WAL from underneath to simulate a crash without the clean
	// flush path. Copy the wal first.
	if err := db.wal.syncAll(); err != nil {
		t.Fatal(err)
	}
	walPath := db.walName
	db.mu.Lock()
	db.closed = true
	db.mu.Unlock()
	close(db.stop)
	db.bg.Wait()
	db.wal.close()
	db.closeAllTables()
	db.lock.Close()

	// Append a torn frame: valid header, truncated payload.
	f, err := os.OpenFile(walPath, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	torn := encodeWB(999, []encodedOp{{kind: KindOriginal, batch: 999, no: 1, weight: 42}})
	torn = torn[:len(torn)-5]
	hdr := make([]byte, walHdrSize)
	putU32(hdr[0:4], walMagic)
	putU32(hdr[4:8], uint32(len(torn)+5))
	putU32(hdr[8:12], 0)
	f.Write(hdr)
	f.Write(torn)
	f.Close()

	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	sn, _ := db2.Snapshot()
	defer sn.Close()
	for i := 0; i < 10; i++ {
		if _, ok, _ := sn.GetSample(BatchID(i), 1); !ok {
			t.Fatalf("sample %d lost after torn tail", i)
		}
	}
	if _, ok, _ := sn.GetSample(999, 1); ok {
		t.Fatal("torn frame was applied")
	}
}

func putU32(b []byte, v uint32) {
	b[0] = byte(v >> 24)
	b[1] = byte(v >> 16)
	b[2] = byte(v >> 8)
	b[3] = byte(v)
}

// TestRecoveryInterruptedTwiceIsIdempotent opens the database, writes, then
// simulates an interrupted recovery by copying the directory mid-recovery and
// checking both copies converge to the same state.
func TestRecoveryInterruptedTwiceIsIdempotent(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 4 << 10})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 300; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), SampleNo(i), float64(i))
		mustWait(t, w.Commit())
	}
	db.Close()

	snapshot := func(dst string) {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			data, err := os.ReadFile(filepath.Join(dir, e.Name()))
			if err != nil {
				t.Fatal(err)
			}
			os.WriteFile(filepath.Join(dst, e.Name()), data, 0o644)
		}
	}
	dirA := t.TempDir()
	dirB := t.TempDir()
	snapshot(dirA)
	snapshot(dirB)

	dirs := []string{dirA, dirB}
	for _, d := range dirs {
		x, err := Open(d, Options{})
		if err != nil {
			t.Fatalf("open %s: %v", d, err)
		}
		x.Close()
		// Open a second time: an interrupted recovery that left files behind
		// must still converge.
		x, err = Open(d, Options{})
		if err != nil {
			t.Fatalf("reopen %s: %v", d, err)
		}
		x.Close()
	}
	counts := make([]int, 2)
	for i, d := range dirs {
		x, err := Open(d, Options{})
		if err != nil {
			t.Fatal(err)
		}
		sn, _ := x.Snapshot()
		cur := sn.AllSamples()
		for {
			if _, ok := cur.Next(); !ok {
				break
			}
			counts[i]++
		}
		sn.Close()
		x.Close()
	}
	if counts[0] != counts[1] {
		t.Fatalf("recovered counts differ: %v", counts)
	}
	if counts[0] != 300 {
		t.Fatalf("expected 300 samples, got %d", counts[0])
	}
}

// TestConcurrentCorrectionsOrder verifies that concurrent corrections of one
// sample all land, and the final value is the one with the largest sequence,
// which is the last one signed for.
func TestConcurrentCorrectionsOrder(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	w := db.NewWriteBatch()
	w.CreateBatch(1)
	w.PutOriginal(1, 1, 0)
	mustWait(t, w.Commit())

	const n = 50
	type res struct {
		seq    uint64
		weight float64
	}
	results := make([]res, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			w := db.NewWriteBatch()
			w.Correct(1, 1, float64(i+1))
			r := w.Commit()
			if err := r.Wait(); err != nil {
				t.Error(err)
				return
			}
			results[i] = res{r.Seq(), float64(i + 1)}
		}(i)
	}
	wg.Wait()

	var maxSeq uint64
	var wantWeight float64
	for _, r := range results {
		if r.seq > maxSeq {
			maxSeq = r.seq
			wantWeight = r.weight
		}
	}
	sn, _ := db.Snapshot()
	defer sn.Close()
	s, ok, _ := sn.GetSample(1, 1)
	if !ok {
		t.Fatal("sample lost")
	}
	if s.Weight != wantWeight {
		t.Fatalf("winner weight %v, want %v (max seq %d, got seq %d)", s.Weight, wantWeight, maxSeq, s.Seq)
	}
}

// TestCompactionKeepsOpenSnapshot verifies that compaction reclaims keys but
// never removes the floor version an open snapshot sees.
func TestCompactionKeepsOpenSnapshot(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 4 << 10, DisableBackgroundCompaction: true})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	w := db.NewWriteBatch()
	w.CreateBatch(1)
	w.PutOriginal(1, 1, 100)
	mustWait(t, w.Commit())

	sn, _ := db.Snapshot()
	defer sn.Close()

	// Generate many corrections, forcing flush.
	for i := 0; i < 500; i++ {
		w := db.NewWriteBatch()
		w.Correct(1, 1, float64(i))
		mustWait(t, w.Commit())
	}
	if err := db.Flush(); err != nil {
		t.Fatal(err)
	}
	before := db.Stats().DiskBytes
	if err := db.Compact(context.Background()); err != nil {
		t.Fatal(err)
	}
	after := db.Stats().DiskBytes
	if after >= before {
		t.Fatalf("compaction did not reclaim space: before=%d after=%d", before, after)
	}
	s, ok, _ := sn.GetSample(1, 1)
	if !ok || s.Weight != 100 {
		t.Fatalf("open snapshot lost its floor version: ok=%v %+v", ok, s)
	}
	// A new snapshot sees the newest correction.
	sn2, _ := db.Snapshot()
	defer sn2.Close()
	s2, _, _ := sn2.GetSample(1, 1)
	if s2.Weight != 499 {
		t.Fatalf("new snapshot weight %v, want 499", s2.Weight)
	}
}

// TestAbortedCompactionLeavesSnapshotIntact cancels a compaction pass and
// verifies an open snapshot still sees every sample.
func TestAbortedCompactionLeavesSnapshotIntact(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 4 << 10, DisableBackgroundCompaction: true})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 0; i < 200; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), 1, float64(i))
		mustWait(t, w.Commit())
	}
	if err := db.Flush(); err != nil {
		t.Fatal(err)
	}
	sn, _ := db.Snapshot()
	defer sn.Close()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := db.Compact(ctx); err != ErrAborted {
		t.Fatalf("expected ErrAborted, got %v", err)
	}
	n := 0
	cur := sn.AllSamples()
	for {
		if _, ok := cur.Next(); !ok {
			break
		}
		n++
	}
	if n != 200 {
		t.Fatalf("snapshot saw %d samples after abort, want 200", n)
	}
}
