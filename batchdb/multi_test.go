package batchdb

import (
	"fmt"
	"testing"
)

func TestMultiSnapshotFloors(t *testing.T) {
	dir := t.TempDir()
	db, _ := Open(dir, Options{MemtableBytes: 4 << 10, DisableBackgroundCompaction: true})
	defer db.Close()
	w := db.NewWriteBatch()
	w.CreateBatch(1)
	w.PutOriginal(1, 1, 1)
	w.Commit().Wait()
	// three snapshots at three different correction points
	for i := 0; i < 10; i++ {
		w := db.NewWriteBatch()
		w.Correct(1, 1, float64(i+10))
		w.Commit().Wait()
	}
	s1, _ := db.Snapshot()
	for i := 0; i < 10; i++ {
		w := db.NewWriteBatch()
		w.Correct(1, 1, float64(i+20))
		w.Commit().Wait()
	}
	s2, _ := db.Snapshot()
	for i := 0; i < 10; i++ {
		w := db.NewWriteBatch()
		w.Correct(1, 1, float64(i+30))
		w.Commit().Wait()
	}
	s3, _ := db.Snapshot()
	db.Flush()
	if err := db.Compact(t.Context()); err != nil {
		t.Fatal(err)
	}
	for name, sn := range map[string]*Snapshot{"s1": s1, "s2": s2, "s3": s3} {
		v, ok, _ := sn.GetSample(1, 1)
		fmt.Println(name, ok, v.Weight)
	}
	s1v, _, _ := s1.GetSample(1, 1)
	s2v, _, _ := s2.GetSample(1, 1)
	s3v, _, _ := s3.GetSample(1, 1)
	if s1v.Weight != 19 {
		t.Fatalf("s1=%v want 19", s1v.Weight)
	}
	if s2v.Weight != 29 {
		t.Fatalf("s2=%v want 29", s2v.Weight)
	}
	if s3v.Weight != 39 {
		t.Fatalf("s3=%v want 39", s3v.Weight)
	}
	s1.Close()
	s2.Close()
	s3.Close()
}

// TestSpaceReclaimedWithReportOpen proves requirement 4: while an old report
// stays open, compaction still frees the superseded versions it can never see.
func TestSpaceReclaimedWithReportOpen(t *testing.T) {
	dir := t.TempDir()
	db, _ := Open(dir, Options{MemtableBytes: 4 << 10, DisableBackgroundCompaction: true})
	defer db.Close()
	w := db.NewWriteBatch()
	w.CreateBatch(1)
	w.PutOriginal(1, 1, 1)
	w.Commit().Wait()

	open, _ := db.Snapshot()
	defer open.Close()

	// Thirty rounds of corrections, flushing along the way, so each round is
	// an on-disk table version of the same sample.
	for i := 0; i < 30; i++ {
		w := db.NewWriteBatch()
		w.Correct(1, 1, float64(i+2))
		w.Commit().Wait()
		if i%5 == 0 {
			if err := db.Flush(); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := db.Flush(); err != nil {
		t.Fatal(err)
	}
	before := db.Stats().DiskBytes
	if err := db.Compact(t.Context()); err != nil {
		t.Fatal(err)
	}
	after := db.Stats().DiskBytes
	if after >= before {
		t.Fatalf("space not reclaimed with report open: before=%d after=%d", before, after)
	}
	if v, ok, _ := open.GetSample(1, 1); !ok || v.Weight != 1 {
		t.Fatalf("open report changed: ok=%v %+v", ok, v)
	}
	// A report opened now sees the newest correction.
	now, _ := db.Snapshot()
	defer now.Close()
	if v, _, _ := now.GetSample(1, 1); v.Weight != 31 {
		t.Fatalf("new report weight %v, want 31", v.Weight)
	}
	t.Logf("disk %d -> %d bytes, report still sees weight 1", before, after)
}
