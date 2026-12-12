package batchdb

import (
	"fmt"
	"math/rand"
	"testing"
)

// TestModelAgainstReference drives random operations through the database and
// through a plain in-memory reference map, comparing every snapshot and a
// reopened database against it. This is the main end-to-end correctness check.
func TestModelAgainstReference(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 6 << 10, BlockBytes: 256})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	ref := map[key]val{}
	batches := map[uint64]bool{}
	rng := rand.New(rand.NewSource(7))
	var snaps []*Snapshot
	var snapRefs []map[key]val

	for step := 0; step < 4000; step++ {
		op := rng.Intn(10)
		switch {
		case op == 0 && len(snaps) < 4:
			// Open a snapshot and remember what it should see.
			sn, err := db.Snapshot()
			if err != nil {
				t.Fatal(err)
			}
			snaps = append(snaps, sn)
			cp := make(map[key]val, len(ref))
			for k, v := range ref {
				cp[k] = v
			}
			snapRefs = append(snapRefs, cp)
		case op == 1 && len(snaps) > 0:
			i := rng.Intn(len(snaps))
			verifySnapshot(t, snaps[i], snapRefs[i], fmt.Sprintf("step %d", step))
			snaps[i].Close()
			snaps = append(snaps[:i], snaps[i+1:]...)
			snapRefs = append(snapRefs[:i], snapRefs[i+1:]...)
		default:
			b := uint64(rng.Intn(30) + 1)
			n := uint32(rng.Intn(12))
			w := db.NewWriteBatch()
			var refs []key
			var vals []val
			k := 1 + rng.Intn(4)
			for i := 0; i < k; i++ {
				switch rng.Intn(4) {
				case 0:
					w.CreateBatch(BatchID(b))
					batches[b] = true
				case 1:
					x := rng.Float64() * 100
					w.PutOriginal(BatchID(b), SampleNo(n), x)
					refs = append(refs, key{b, n})
					vals = append(vals, val{KindOriginal, x, 0})
				case 2:
					x := rng.Float64() * 100
					w.Correct(BatchID(b), SampleNo(n), x)
					refs = append(refs, key{b, n})
					vals = append(vals, val{KindCorrected, x, 0})
				case 3:
					w.Void(BatchID(b), SampleNo(n))
					refs = append(refs, key{b, n})
					vals = append(vals, val{KindVoided, 0, 0})
				}
				n = (n + 1) % 12
			}
			if w.Len() == 0 {
				continue
			}
			r := w.Commit()
			if err := r.Wait(); err != nil {
				t.Fatal(err)
			}
			seq := r.Seq()
			_ = seq
			for i, kk := range refs {
				v := vals[i]
				v.seq = seq
				ref[kk] = v
			}
			if rng.Intn(50) == 0 {
				if err := db.Flush(); err != nil {
					t.Fatal(err)
				}
			}
			if rng.Intn(100) == 0 {
				if err := db.Compact(t.Context()); err != nil {
					t.Fatal(err)
				}
			}
		}
	}
	for i := range snaps {
		verifySnapshot(t, snaps[i], snapRefs[i], "final")
		snaps[i].Close()
	}

	// Compare the whole current state, then everything again after a reopen.
	sn, _ := db.Snapshot()
	verifySnapshot(t, sn, ref, "current")
	sn.Close()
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
	sn2, _ := db2.Snapshot()
	defer sn2.Close()
	verifySnapshot(t, sn2, ref, "reopened")
}

func verifySnapshot(t *testing.T, sn *Snapshot, ref map[key]val, label string) {
	t.Helper()
	seen := 0
	cur := sn.AllSamples().IncludeVoided()
	for {
		s, ok := cur.Next()
		if !ok {
			break
		}
		k := key{uint64(s.Batch), uint32(s.No)}
		want, exists := ref[k]
		if !exists {
			t.Fatalf("%s: snapshot has unexpected sample %v", label, k)
		}
		if s.Kind != want.kind || s.Weight != want.weight {
			t.Fatalf("%s: sample %v = {%v %v}, want {%v %v}",
				label, k, s.Kind, s.Weight, want.kind, want.weight)
		}
		seen++
	}
	if err := cur.Err(); err != nil {
		t.Fatalf("%s: cursor error: %v", label, err)
	}
	if seen != len(ref) {
		t.Fatalf("%s: snapshot has %d samples, reference has %d", label, seen, len(ref))
	}
}

type key struct {
	b uint64
	n uint32
}

type val struct {
	kind   OpKind
	weight float64
	seq    uint64
}
