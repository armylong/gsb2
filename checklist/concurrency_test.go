package checklist

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestConcurrentPagersAndWriters runs the requirement-5 shape at small scale:
// twelve pagers repeatedly walk a fixed version while three writers submit
// interleaved overlapping mutations. The fixed snapshot must stay complete,
// ordered and duplicate-free; the race detector is run separately via -race.
func TestConcurrentPagersAndWriters(t *testing.T) {
	if testing.Short() {
		t.Skip("concurrency stress skipped in -short mode")
	}
	dir := t.TempDir()
	s, err := Open(dir, Options{
		DisableFsync:  true,
		MaxVersions:   64,
		CacheBytes:    32 << 20,
		MemFlushCells: 1_000_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()
	ctx := context.Background()

	const nFrames = 2000
	for b := 0; b < 20; b++ {
		from := int64(b*100 + 1)
		to := int64((b + 1) * 100)
		r := FrameRange{Station: testStation, Date: testDate, From: from, To: to}
		if _, err := s.AddFrames(ctx, AddRequest{
			Group: "ingest", RequestID: "pop-" + itoaTest(b), Range: &r,
			RangeFocus: &Focus{Score: 1, State: FocusSharp},
		}); err != nil {
			t.Fatal(err)
		}
	}
	fixed, err := s.CreateVersion() // anchor seq 20, before all stress writes
	if err != nil {
		t.Fatal(err)
	}

	stop := make(chan struct{})
	var wg sync.WaitGroup
	var pageOps atomic.Int64
	var failures atomic.Int32
	failf := func(format string, args ...any) {
		failures.Add(1)
		t.Errorf(format, args...)
	}

	// Twelve pagers, each doing full ordered walks of the fixed snapshot.
	for p := 0; p < 12; p++ {
		wg.Add(1)
		go func(pid int) {
			defer wg.Done()
			pageSizes := []int{127, 250, 500, 1000}
			for {
				select {
				case <-stop:
					return
				default:
				}
				limit := pageSizes[pid%len(pageSizes)]
				q := PageQuery{Limit: limit, Scope: &KeyScope{Station: testStation, Date: testDate}}
				var cursor string
				wantFrame := int64(1)
				got := 0
				for {
					q.Cursor = cursor
					pg, err := fixed.Page(q)
					if err != nil {
						failf("pager %d: %v", pid, err)
						return
					}
					pageOps.Add(1)
					for _, it := range pg.Items {
						if it.Key.Frame != wantFrame {
							failf("pager %d: expected frame %d got %d", pid, wantFrame, it.Key.Frame)
							return
						}
						if it.Status != StatusActive {
							failf("pager %d: fixed snapshot saw void at %d", pid, it.Key.Frame)
							return
						}
						wantFrame++
						got++
					}
					if !pg.HasMore {
						break
					}
					cursor = pg.NextCursor
				}
				if got != nFrames {
					failf("pager %d walked %d frames want %d", pid, got, nFrames)
					return
				}
			}
		}(p)
	}

	// Three interleaving writers submitting overlapping ranges.
	var reqSeq atomic.Uint64
	for w := 0; w < 3; w++ {
		wg.Add(1)
		go func(wid int) {
			defer wg.Done()
			group := []string{"w-A", "w-B", "w-C"}[wid]
			rng := newTestRNG(int64(100 + wid))
			for {
				select {
				case <-stop:
					return
				default:
				}
				id := reqSeq.Add(1)
				from := int64(1 + rng.Intn(nFrames-20))
				to := from + int64(rng.Intn(30))
				if to > nFrames {
					to = nFrames
				}
				r := FrameRange{Station: testStation, Date: testDate, From: from, To: to}
				reqID := fmtReq(wid, id)
				if rng.Intn(2) == 0 {
					_, err := s.VoidRange(ctx, VoidRangeRequest{Group: group, RequestID: reqID, Range: r, Reason: "stress-dew"})
					if err != nil {
						failf("writer %d void: %v", wid, err)
						return
					}
				} else {
					f := Focus{Score: rng.Float64() * 10, State: FocusCorrected}
					_, err := s.CorrectFocus(ctx, CorrectFocusRequest{Group: group, RequestID: reqID, Range: &r, RangeFocus: &f})
					if err != nil {
						failf("writer %d correct: %v", wid, err)
						return
					}
				}
			}
		}(w)
	}

	time.Sleep(2500 * time.Millisecond)
	close(stop)
	wg.Wait()

	if failures.Load() != 0 {
		t.Fatalf("concurrency invariant failures: %d", failures.Load())
	}
	t.Logf("concurrent page operations served: %d", pageOps.Load())

	// A final sign-off over the whole current head must verify and carry chains.
	head, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	rec, err := s.SignOff(ctx, SignOffRequest{
		Reviewer: "stress-bai", RequestID: "stress-so", VersionID: head.ID(),
		Start: &FrameKey{Station: testStation, Date: testDate, Frame: 1},
		Limit: 2000, IncludeVoid: true,
	})
	if err != nil {
		t.Fatalf("stress signoff: %v", err)
	}
	if rec.ItemCount != nFrames {
		t.Fatalf("stress signoff items=%d want %d", rec.ItemCount, nFrames)
	}
	ver, err := s.VerifySignOff(ctx, rec.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("stress verify: %+v err=%v", ver, err)
	}
}

// overlapOp records one committed overlapping mutation for the oracle.
type overlapOp struct {
	seq      uint64
	kind     string // void | correct
	group    string
	req      string
	from, to int64
	focus    Focus
}

// TestConcurrentOverlapProvenance fans two groups out over the same range and
// checks the sign-off's per-key winners against the commit-sequence oracle.
func TestConcurrentOverlapProvenance(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s, err := Open(dir, Options{DisableFsync: true, MaxVersions: 32, MemFlushCells: 1_000_000})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	const n = 120
	seedRange(t, s, "ingest", "seed", 1, n, &Focus{Score: 1, State: FocusSharp})

	var (
		mu  sync.Mutex
		ops []overlapOp
		wg  sync.WaitGroup
	)
	var idc atomic.Uint64
	runGroup := func(group string, seed int64, rounds int) {
		defer wg.Done()
		rng := newTestRNG(seed)
		for i := 0; i < rounds; i++ {
			id := idc.Add(1)
			req := fmt.Sprintf("%s-req-%d", group, id)
			from := int64(1 + rng.Intn(n-30))
			to := from + int64(5+rng.Intn(40))
			if to > n {
				to = n
			}
			r := FrameRange{Station: testStation, Date: testDate, From: from, To: to}
			if rng.Intn(2) == 0 {
				res, err := s.VoidRange(ctx, VoidRangeRequest{Group: group, RequestID: req, Range: r, Reason: "overlap"})
				if err != nil {
					t.Errorf("void %s: %v", group, err)
					return
				}
				mu.Lock()
				ops = append(ops, overlapOp{seq: res.Seq, kind: "void", group: group, req: req, from: from, to: to})
				mu.Unlock()
			} else {
				f := Focus{Score: float64(id), State: FocusCorrected}
				res, err := s.CorrectFocus(ctx, CorrectFocusRequest{Group: group, RequestID: req, Range: &r, RangeFocus: &f})
				if err != nil {
					t.Errorf("correct %s: %v", group, err)
					return
				}
				mu.Lock()
				ops = append(ops, overlapOp{seq: res.Seq, kind: "correct", group: group, req: req, from: from, to: to, focus: f})
				mu.Unlock()
			}
		}
	}
	wg.Add(2)
	go runGroup("group-A", 7, 60)
	go runGroup("group-B", 99, 60)
	wg.Wait()

	head, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	rec, err := s.SignOff(ctx, SignOffRequest{
		Reviewer: "oracle", RequestID: "overlap-oracle-so", VersionID: head.ID(),
		Start: &FrameKey{Station: testStation, Date: testDate, Frame: 1},
		Limit: n, IncludeVoid: true,
	})
	if err != nil {
		t.Fatal(err)
	}

	// Oracle: replay operations in global commit seq order over seeded state.
	statusWinner := map[int64]Ref{}
	focusWinner := map[int64]Ref{}
	for f := int64(1); f <= n; f++ {
		statusWinner[f] = Ref{Seq: 1, Group: "ingest", RequestID: "seed"}
		focusWinner[f] = Ref{Seq: 1, Group: "ingest", RequestID: "seed"}
	}
	sortOpsBySeq(ops)
	for _, op := range ops {
		for f := op.from; f <= op.to; f++ {
			ref := Ref{Seq: op.seq, Group: op.group, RequestID: op.req}
			if op.kind == "void" {
				statusWinner[f] = ref
			} else {
				focusWinner[f] = ref
			}
		}
	}

	em := evidenceMap(rec)
	for f := int64(1); f <= n; f++ {
		e := em[f]
		if e.StatusWinner != statusWinner[f] {
			t.Fatalf("frame %d status winner %+v != oracle %+v", f, e.StatusWinner, statusWinner[f])
		}
		if e.FocusWinner != focusWinner[f] {
			t.Fatalf("frame %d focus winner %+v != oracle %+v", f, e.FocusWinner, focusWinner[f])
		}
		// Every chain must be in ascending seq and contain the seed add.
		if len(e.TouchChain) == 0 || e.TouchChain[0].Seq != 1 || e.TouchChain[0].Op != "add" {
			t.Fatalf("frame %d bad chain: %+v", f, e.TouchChain)
		}
		for i := 1; i < len(e.TouchChain); i++ {
			if e.TouchChain[i].Seq <= e.TouchChain[i-1].Seq {
				t.Fatalf("frame %d chain not ordered: %+v", f, e.TouchChain)
			}
		}
	}
	ver, err := s.VerifySignOff(ctx, rec.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("verify: %+v err=%v", ver, err)
	}
}
