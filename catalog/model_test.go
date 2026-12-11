package catalog

import (
	"fmt"
	"sort"
	"testing"
)

// TestRandomizedModelCheck drives the engine through random batches, swaps,
// deletes, and listings, comparing every observable result with an in-memory
// model. Listings must reproduce the model exactly, page turns must never mix
// versions, and a reopen must land on the same state.
func TestRandomizedModelCheck(t *testing.T) {
	for seed := int64(1); seed <= 12; seed++ {
		seed := seed
		t.Run(fmt.Sprintf("seed-%d", seed), func(t *testing.T) {
			runModelCheck(t, seed)
		})
	}
}

func runModelCheck(t *testing.T, seed int64) {
	rng := newRand(seed)
	dir := t.TempDir()
	e, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 8, MemoryBudgetBytes: 8 << 20})
	if err != nil {
		t.Fatal(err)
	}

	owners := map[string]string{} // code -> batch
	batches := map[string]bool{}
	nextBatch := 0
	var pinned []*Version

	for step := 0; step < 120; step++ {
		switch rng.Intn(10) {
		case 0, 1, 2, 3:
			id := fmt.Sprintf("B%03d", nextBatch)
			nextBatch++
			n := 1 + rng.Intn(30)
			var recs []NewRecord
			seen := map[string]bool{}
			for i := 0; i < n; i++ {
				code := fmt.Sprintf("c%03d-%04d", nextBatch, i)
				if seen[code] {
					continue
				}
				seen[code] = true
				recs = append(recs, NewRecord{Code: code, Payload: []byte(code + "/payload")})
			}
			if _, err := e.CreateBatch(id, "shelf "+id, recs); err != nil {
				t.Fatalf("step %d create %s: %v", step, id, err)
			}
			for _, r := range recs {
				owners[r.Code] = id
			}
			batches[id] = true
		case 4, 5, 6:
			ids := batchIDs(batches)
			if len(ids) < 2 {
				continue
			}
			a := ids[rng.Intn(len(ids))]
			b := ids[rng.Intn(len(ids))]
			if a == b {
				continue
			}
			var inA, inB []string
			for code, owner := range owners {
				if owner == a {
					inA = append(inA, code)
				} else if owner == b {
					inB = append(inB, code)
				}
			}
			if len(inA) == 0 || len(inB) == 0 {
				continue
			}
			sort.Strings(inA)
			sort.Strings(inB)
			n := 1 + rng.Intn(min(len(inA), len(inB)))
			seenA, seenB := map[string]bool{}, map[string]bool{}
			var pairs []CodePair
			for i := 0; i < n; i++ {
				ca := inA[rng.Intn(len(inA))]
				cb := inB[rng.Intn(len(inB))]
				if seenA[ca] || seenB[cb] || ca == cb {
					continue
				}
				seenA[ca] = true
				seenB[cb] = true
				pairs = append(pairs, CodePair{InBatchA: ca, InBatchB: cb})
			}
			if len(pairs) == 0 {
				continue
			}
			if _, err := e.SwapCodes(a, b, pairs); err != nil {
				t.Fatalf("step %d swap %s<->%s: %v", step, a, b, err)
			}
			for _, p := range pairs {
				owners[p.InBatchA] = b
				owners[p.InBatchB] = a
			}
		case 7:
			ids := batchIDs(batches)
			if len(ids) == 0 {
				continue
			}
			id := ids[rng.Intn(len(ids))]
			if _, err := e.DeleteBatch(id); err != nil {
				t.Fatalf("step %d delete %s: %v", step, id, err)
			}
			for code, owner := range owners {
				if owner == id {
					delete(owners, code)
				}
			}
			delete(batches, id)
		case 8:
			pinned = append(pinned, e.Current())
			continue
		}

		checkModel(t, e.Current(), owners)
		walkAll(t, e, 1+rng.Intn(25), owners)
	}

	// Pinned pointers must remain readable after they leave the retention
	// window: dropping a slot only stops new cursors from naming it, it does
	// not invalidate a reader already holding the version.
	for i, v := range pinned {
		if _, _, err := v.GetRecord("common"); err != nil {
			t.Fatalf("pinned version %d (seq %d) unreadable: %v", i, v.Seq(), err)
		}
	}

	final := copyMap(owners)
	if err := e.Close(); err != nil {
		t.Fatal(err)
	}
	e2, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 8})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer e2.Close()
	checkModel(t, e2.Current(), final)
	walkAll(t, e2, 7, final)
}

func copyMap(m map[string]string) map[string]string {
	out := make(map[string]string, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

func batchIDs(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for id := range set {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

func checkModel(t *testing.T, v *Version, want map[string]string) {
	t.Helper()
	for code, batch := range want {
		rec, ok, err := v.GetRecord(code)
		if err != nil {
			t.Fatalf("get %q: %v", code, err)
		}
		if !ok || rec.Batch != batch {
			t.Fatalf("get %q: got %+v ok=%v, want batch %q", code, rec, ok, batch)
		}
	}
	it, err := v.scan(recordPrefix(), prefixEnd(recordPrefix()))
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for {
		k, _, ok, err := it.Next()
		if err != nil {
			t.Fatalf("scan: %v", err)
		}
		if !ok {
			break
		}
		if want[string(k[1:])] == "" {
			t.Fatalf("unexpected record %q", k[1:])
		}
		n++
	}
	if n != len(want) {
		t.Fatalf("scan saw %d records, model has %d", n, len(want))
	}
}

func walkAll(t *testing.T, e *Engine, limit int, want map[string]string) {
	t.Helper()
	codes := make([]string, 0, len(want))
	for c := range want {
		codes = append(codes, c)
	}
	sort.Strings(codes)

	var got []string
	var cursor *CursorToken
	var seq uint64
	for {
		p, err := e.List(ListOptions{Limit: limit, Cursor: cursor})
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		if cursor == nil {
			seq = p.Seq
		} else if p.Seq != seq {
			t.Fatalf("walk mixed versions %d and %d", seq, p.Seq)
		}
		for _, it := range p.Items {
			got = append(got, it.Code)
		}
		if p.Next == nil {
			break
		}
		cursor = p.Next
	}
	if len(got) != len(codes) {
		t.Fatalf("walk got %d records, want %d", len(got), len(codes))
	}
	for i := range got {
		if got[i] != codes[i] {
			t.Fatalf("walk diverged at %d: %q vs %q", i, got[i], codes[i])
		}
	}
}

func min(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// randGen is a deterministic xorshift generator so fixtures are reproducible
// across runs and machines.
type randGen struct{ state uint64 }

func newRand(seed int64) *randGen {
	return &randGen{state: uint64(seed)*6364136223846793005 + 1442695040888963407}
}

func (r *randGen) Intn(n int) int {
	r.state ^= r.state << 13
	r.state ^= r.state >> 7
	r.state ^= r.state << 17
	return int(r.state % uint64(n))
}
