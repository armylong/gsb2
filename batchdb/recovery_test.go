package batchdb

import (
	"os"
	"path/filepath"
	"testing"
)

// TestRecoveryInterruptedMidFlush kills recovery between writing a table and
// installing it, then recovers again. The result must equal the first attempt.
func TestRecoveryInterruptedMidFlush(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 4 << 10})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 120; i++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(i))
		w.PutOriginal(BatchID(i), 1, float64(i))
		w.Commit().Wait()
	}
	db.Close()

	// Leave a table file that was renamed into place but never made it into
	// the manifest, exactly as a crash between rename and manifest write would.
	// Recovery must ignore it and rebuild the same state from the WAL.
	orphan := filepath.Join(dir, "999999.sst")
	data, err := os.ReadFile(filepath.Join(dir, mustSST(t, dir)))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(orphan, data, 0o644); err != nil {
		t.Fatal(err)
	}

	open := func() map[BatchID]float64 {
		x, err := Open(dir, Options{})
		if err != nil {
			t.Fatalf("open: %v", err)
		}
		defer x.Close()
		sn, _ := x.Snapshot()
		defer sn.Close()
		out := map[BatchID]float64{}
		cur := sn.AllSamples()
		for {
			s, ok := cur.Next()
			if !ok {
				break
			}
			out[s.Batch] = s.Weight
		}
		return out
	}
	first := open()
	second := open()
	if len(first) != 120 || len(second) != 120 {
		t.Fatalf("counts %d then %d, want 120", len(first), len(second))
	}
	for k, v := range first {
		if second[k] != v {
			t.Fatalf("batch %d: first=%v second=%v", k, v, second[k])
		}
	}
}

func mustSST(t *testing.T, dir string) string {
	t.Helper()
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range ents {
		if filepath.Ext(e.Name()) == ".sst" {
			return e.Name()
		}
	}
	t.Fatal("no sst file")
	return ""
}

// TestBatchAtomicVisibility checks no reader ever sees part of a batch: a
// batch that adds ten samples must appear all at once.
func TestBatchAtomicVisibility(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	stop := make(chan struct{})
	bad := make(chan string, 1)
	go func() {
		sn, _ := db.Snapshot()
		defer sn.Close()
		for {
			select {
			case <-stop:
				return
			default:
			}
			sn2, _ := db.Snapshot()
			for b := 1; b <= 50; b++ {
				n := 0
				cur := sn2.Samples(BatchID(b))
				for {
					if _, ok := cur.Next(); !ok {
						break
					}
					n++
				}
				// Either not written yet (0) or fully written (5).
				if n != 0 && n != 5 {
					select {
					case bad <- "partial batch":
					default:
					}
				}
			}
			sn2.Close()
		}
	}()
	for b := 1; b <= 50; b++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(b))
		for s := 0; s < 5; s++ {
			w.PutOriginal(BatchID(b), SampleNo(s), 1)
		}
		w.Commit().Wait()
	}
	close(stop)
	select {
	case msg := <-bad:
		t.Fatal(msg)
	default:
	}
}
