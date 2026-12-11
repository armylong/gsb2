package filterreg

import (
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Requirement 5's concurrency shape at small scale: six committers registering
// batches and swapping a shared chain while ten reviewers page through signed
// and head views; GC runs in parallel. Run with -race in CI.
func TestSixCommittersTenReviewersStress(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	_, sharedIDs := seedBatch(t, db, "stress-shared", "cam-shared", 20, "setup")

	const committers = 6
	const batchesPerCommitter = 12
	const reviewers = 10
	const queriesPerReviewer = 25

	var stopGC atomic.Bool
	var gcWg sync.WaitGroup
	gcWg.Add(1)
	go func() {
		defer gcWg.Done()
		for !stopGC.Load() {
			if _, err := db.GC(context.Background()); err != nil && err != ErrClosed {
				t.Errorf("parallel GC: %v", err)
				return
			}
			time.Sleep(2 * time.Millisecond)
		}
	}()

	var wg sync.WaitGroup
	var commitErr atomic.Int32
	var committedBatches atomic.Int64
	var swaps atomic.Int64

	// Six committers: each owns unique new batches and also swaps the shared
	// calibration chain (with rebinding of the shared raw frames).
	for p := 0; p < committers; p++ {
		wg.Add(1)
		go func(p int) {
			defer wg.Done()
			for i := 0; i < batchesPerCommitter; i++ {
				bid := BatchID(fmt.Sprintf("stress-batch-p%d-%03d", p, i))
				cam := CameraID(fmt.Sprintf("cam-p%d", p))
				r, err := db.RegisterBatch(BatchRegistration{
					BatchID:   bid,
					Committer: fmt.Sprintf("committer-%d", p),
					Sequences: []CameraSequence{{
						Camera: cam,
						Cal: &CalInput{
							Payload: []byte(fmt.Sprintf("stress-cal-%d-%d", p, i)),
							Params:  map[string]string{"p": fmt.Sprint(p), "i": fmt.Sprint(i)},
							Frames:  []FrameInput{{Seq: 1, Time: 1700000000000 + int64(i), Path: "cal.fits", SHA256: shaHex(p*1000 + i)}},
						},
						Raw: []FrameInput{
							{Seq: 1, Time: 1700000001000 + int64(i)*1000, Path: "r1.fits", Size: 10, SHA256: shaHex(10000 + p*100 + i)},
							{Seq: 2, Time: 1700000002000 + int64(i)*1000, Path: "r2.fits", Size: 11, SHA256: shaHex(20000 + p*100 + i)},
						},
					}},
				})
				if err != nil {
					commitErr.Add(1)
					t.Errorf("register %s: %v", bid, err)
					return
				}
				if err := db.VerifyReceipt(r); err != nil {
					commitErr.Add(1)
					t.Errorf("receipt %s: %v", bid, err)
					return
				}
				committedBatches.Add(1)
			}
			for j := 0; j < 4; j++ {
				_, err := db.ReplaceCalibration(CalSwap{
					Batch: "stress-shared", Camera: "cam-shared",
					Committer: fmt.Sprintf("committer-%d", p),
					Cal:       CalInput{Payload: []byte(fmt.Sprintf("shared-swap-%d-%d", p, j))},
					Rebind:    sharedIDs,
				})
				if err != nil {
					commitErr.Add(1)
					t.Errorf("shared swap p%d j%d: %v", p, j, err)
					return
				}
				swaps.Add(1)
			}
		}(p)
	}

	// Ten reviewers continuously open views and paginate.
	var reviewErr atomic.Int32
	for r := 0; r < reviewers; r++ {
		wg.Add(1)
		go func(r int) {
			defer wg.Done()
			cams := []CameraID{"cam-shared", CameraID(fmt.Sprintf("cam-p%d", r%committers))}
			for q := 0; q < queriesPerReviewer; q++ {
				var v *View
				if q%2 == 0 {
					v = db.OpenHeadView()
				} else {
					// Sign a fresh read version occasionally and read it back.
					rv, err := db.SignReadVersion(SignInput{Name: fmt.Sprintf("review-r%d-q%d", r, q), Signer: fmt.Sprintf("reviewer-%d", r)})
					if err != nil {
						reviewErr.Add(1)
						t.Errorf("sign: %v", err)
						return
					}
					v, err = db.OpenView(rv.ID)
					if err != nil {
						reviewErr.Add(1)
						t.Errorf("open rv %d: %v", rv.ID, err)
						return
					}
				}
				cam := cams[q%len(cams)]
				page, err := v.Query(Query{Camera: cam, Kind: FrameRaw, PageSize: 7})
				if err != nil {
					reviewErr.Add(1)
					t.Errorf("reviewer %d query %s: %v", r, cam, err)
					_ = v.Close()
					return
				}
				// Consume a second page with the cursor when available.
				if page.NextCursor != "" {
					p2, err := v.Query(Query{Camera: cam, Kind: FrameRaw, PageSize: 7, Cursor: page.NextCursor})
					if err != nil {
						reviewErr.Add(1)
						t.Errorf("reviewer %d page2: %v", r, err)
					} else {
						for _, it := range p2.Items {
							if it.Cal == nil {
								reviewErr.Add(1)
								t.Errorf("reviewer %d saw frame without cal", r)
							}
						}
					}
				}
				_ = v.Close()
			}
		}(r)
	}

	wg.Wait()
	stopGC.Store(true)
	gcWg.Wait()

	if commitErr.Load() != 0 || reviewErr.Load() != 0 {
		t.Fatalf("errors: commits=%d reviews=%d", commitErr.Load(), reviewErr.Load())
	}
	if got := committedBatches.Load(); got != committers*batchesPerCommitter {
		t.Fatalf("committed batches=%d want %d", got, committers*batchesPerCommitter)
	}
	proof, err := db.VerifyCalChain("stress-shared", "cam-shared")
	if err != nil || len(proof.Problems) != 0 {
		t.Fatalf("shared chain err=%v problems=%v", err, proof.Problems)
	}
	wantSwaps := committers * 4
	// seed cal + swaps; each swap rebinds the 20 shared frames.
	if len(proof.Chain) != 1+int(wantSwaps) {
		t.Fatalf("shared chain=%d want %d", len(proof.Chain), 1+wantSwaps)
	}
	rep, err := db.Verify()
	if err != nil || len(rep.Problems) != 0 {
		t.Fatalf("stress Verify err=%v problems=%v", err, rep.Problems)
	}

	// Reopen under the same concurrency state is not required here; the crash
	// and scale suites cover recovery. Time a plain reopen for sanity.
	start := time.Now()
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	t.Logf("stress reopen after %d batches/%d swaps took %v", committedBatches.Load(), swaps.Load(), time.Since(start))
	if rep2, err := db2.Verify(); err != nil || len(rep2.Problems) != 0 {
		t.Fatalf("post-stress reopen Verify err=%v problems=%v", err, rep2.Problems)
	}
}
