package filterreg

import (
	"errors"
	"fmt"
	"sync"
	"testing"
)

const (
	testBatchID BatchID  = "batch-filter-night-71138"
	testCamera  CameraID = "cam-main"
	testCamera2 CameraID = "cam-side"
)

// Requirement 1 (in-process half): six committers concurrently swap the
// calibration of the same batch/camera. The serialized commits must form one
// linear chain; every version stays queryable and the final head is provable.
func TestConcurrentCalSwapsSameBatch(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	r0, _ := seedBatch(t, db, testBatchID, testCamera, 12, "seed")
	baseCal := r0.CalIDs[0]

	const committers = 6
	const perCommitter = 5
	var wg sync.WaitGroup
	errCh := make(chan error, committers*perCommitter)
	start := make(chan struct{})
	for p := 0; p < committers; p++ {
		wg.Add(1)
		go func(p int) {
			defer wg.Done()
			<-start
			for j := 0; j < perCommitter; j++ {
				_, err := db.ReplaceCalibration(CalSwap{
					Batch:     testBatchID,
					Camera:    testCamera,
					Committer: fmt.Sprintf("committer-%d", p),
					Cal:       CalInput{Payload: []byte(fmt.Sprintf("cal-p%d-%d", p, j)), Params: map[string]string{"p": fmt.Sprint(p)}},
				})
				if err != nil {
					errCh <- err
					return
				}
			}
		}(p)
	}
	close(start)
	wg.Wait()
	close(errCh)
	for err := range errCh {
		if err != nil {
			t.Fatalf("concurrent swap: %v", err)
		}
	}

	proof, err := db.VerifyCalChain(testBatchID, testCamera)
	if err != nil {
		t.Fatal(err)
	}
	if len(proof.Problems) != 0 {
		t.Fatalf("chain problems: %v", proof.Problems)
	}
	wantVersions := 1 + committers*perCommitter
	if len(proof.Chain) != wantVersions {
		t.Fatalf("chain versions=%d want %d", len(proof.Chain), wantVersions)
	}
	if proof.Chain[0].ID != baseCal {
		t.Fatalf("chain root=%d want seed cal %d", proof.Chain[0].ID, baseCal)
	}
	// Seq strictly increasing and contiguous commit sequence for this chain.
	for i := 1; i < len(proof.Chain); i++ {
		if proof.Chain[i-1].Seq >= proof.Chain[i].Seq {
			t.Fatalf("chain seq not increasing at %d", i)
		}
		if proof.Chain[i].Parent != proof.Chain[i-1].ID {
			t.Fatalf("chain link broken at %d: parent %d != prev %d", i, proof.Chain[i].Parent, proof.Chain[i-1].ID)
		}
	}
	head, err := db.HeadCalibration(testBatchID, testCamera)
	if err != nil {
		t.Fatal(err)
	}
	if head.ID != proof.Head || head.ID != proof.Chain[len(proof.Chain)-1].ID {
		t.Fatalf("head %d != proof head %d", head.ID, proof.Head)
	}
	// All six committers appear in the durable history.
	seenCommitters := map[string]bool{}
	for _, c := range proof.Chain {
		seenCommitters[c.Committer] = true
	}
	for p := 0; p < committers; p++ {
		if !seenCommitters[fmt.Sprintf("committer-%d", p)] {
			t.Fatalf("committer-%d missing from chain history", p)
		}
	}
	// The head receipt verifies and identifies the final queryable version.
	hr, err := db.Receipt(head.Seq)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.VerifyReceipt(hr); err != nil {
		t.Fatalf("VerifyReceipt head: %v", err)
	}
	if hr.CalID != head.ID || !hr.Head {
		t.Fatalf("head receipt does not prove head cal: %+v", hr)
	}

	// Reopen: the chain and the final head survive and remain provable.
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	proof2, err := db2.VerifyCalChain(testBatchID, testCamera)
	if err != nil {
		t.Fatal(err)
	}
	if len(proof2.Problems) != 0 || len(proof2.Chain) != wantVersions || proof2.Head != head.ID {
		t.Fatalf("after reopen proof problems=%v n=%d head=%d want %d", proof2.Problems, len(proof2.Chain), proof2.Head, head.ID)
	}
}

// Optimistic CAS: a stale expected parent is rejected; a fresh one succeeds.
func TestCalSwapCompareAndSwap(t *testing.T) {
	db := mustOpen(t, t.TempDir())
	r0, ids := seedBatch(t, db, "cas-batch", testCamera, 8, "c")
	v1 := r0.CalIDs[0]

	s2, err := db.ReplaceCalibration(CalSwap{
		Batch: "cas-batch", Camera: testCamera, Committer: "a",
		ExpectParent: v1, Cal: CalInput{Payload: []byte("cas-v2")}, Rebind: ids,
	})
	if err != nil {
		t.Fatal(err)
	}
	if s2.Parent != v1 {
		t.Fatalf("parent=%d want %d", s2.Parent, v1)
	}
	_, err = db.ReplaceCalibration(CalSwap{
		Batch: "cas-batch", Camera: testCamera, Committer: "b",
		ExpectParent: v1, Cal: CalInput{Payload: []byte("cas-stale")},
	})
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("stale CAS err=%v want ErrConflict", err)
	}
	s3, err := db.ReplaceCalibration(CalSwap{
		Batch: "cas-batch", Camera: testCamera, Committer: "b",
		ExpectParent: s2.CalID, Cal: CalInput{Payload: []byte("cas-v3")},
	})
	if err != nil {
		t.Fatalf("fresh CAS: %v", err)
	}
	proof, err := db.VerifyCalChain("cas-batch", testCamera)
	if err != nil || len(proof.Problems) != 0 {
		t.Fatalf("chain err=%v problems=%v", err, proof.Problems)
	}
	if len(proof.Chain) != 3 || proof.Head != s3.CalID {
		t.Fatalf("chain n=%d head=%d want 3/%d", len(proof.Chain), proof.Head, s3.CalID)
	}
}

// Requirement 2: two signed read versions are alternately opened, closed and
// re-paginated; their records and calibration associations never mix. The
// cursor also survives closing the view and reopening the whole database.
func TestAlternatingReadVersionsPagination(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	r0, ids := seedBatch(t, db, testBatchID, testCamera, 53, "night")
	v1cal := r0.CalIDs[0]

	rv1, err := db.SignReadVersion(SignInput{Name: "morning-signed", Signer: "reviewer-1"})
	if err != nil {
		t.Fatal(err)
	}
	s2, err := db.ReplaceCalibration(CalSwap{
		Batch: testBatchID, Camera: testCamera, Committer: "filter-op",
		Cal: CalInput{Payload: []byte("main-cam-v2")}, Rebind: ids,
	})
	if err != nil {
		t.Fatal(err)
	}
	v2cal := s2.CalID
	rv2, err := db.SignReadVersion(SignInput{Name: "evening-signed", Signer: "reviewer-2"})
	if err != nil {
		t.Fatal(err)
	}

	checkRound := func(db *DB, round int) {
		t.Helper()
		v1, err := db.OpenView(rv1.ID)
		if err != nil {
			t.Fatalf("round %d open rv1: %v", round, err)
		}
		got1 := assertViewBindings(t, v1, testCamera, 7, v1cal)
		if len(got1) != 53 {
			t.Fatalf("round %d rv1 frames=%d", round, len(got1))
		}
		if err := v1.Close(); err != nil {
			t.Fatal(err)
		}

		v2, err := db.OpenView(rv2.ID)
		if err != nil {
			t.Fatalf("round %d open rv2: %v", round, err)
		}
		got2 := assertViewBindings(t, v2, testCamera, 11, v2cal)
		if len(got2) != 53 {
			t.Fatalf("round %d rv2 frames=%d", round, len(got2))
		}
		if err := v2.Close(); err != nil {
			t.Fatal(err)
		}
	}

	for round := 0; round < 3; round++ {
		checkRound(db, round)
	}

	// Close and reopen the whole registry, then alternate again.
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	checkRound(db, 4)
	checkRound(db, 5)

	// A pagination cursor from before restart continues correctly after reopen.
	v1, err := db.OpenView(rv1.ID)
	if err != nil {
		t.Fatal(err)
	}
	first, err := v1.Query(Query{Camera: testCamera, Kind: FrameRaw, PageSize: 10})
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Items) != 10 || first.NextCursor == "" {
		t.Fatalf("first page len=%d cursor=%q", len(first.Items), first.NextCursor)
	}
	lastFirst := first.Items[len(first.Items)-1].Frame.ID
	if err := v1.Close(); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db, err = Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	v1b, err := db.OpenView(rv1.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer v1b.Close()
	second, err := v1b.Query(Query{Camera: testCamera, Kind: FrameRaw, PageSize: 10, Cursor: first.NextCursor})
	if err != nil {
		t.Fatal(err)
	}
	if len(second.Items) != 10 {
		t.Fatalf("resumed page len=%d want 10", len(second.Items))
	}
	for _, it := range second.Items {
		if it.Frame.ID == lastFirst {
			t.Fatal("cursor re-delivered the last frame of the previous page")
		}
		if it.CalID != v1cal {
			t.Fatalf("post-restart cursor binding %d want %d", it.CalID, v1cal)
		}
	}

	// Cursor from one read version is rejected by another view.
	v2, err := db.OpenView(rv2.ID)
	if err != nil {
		t.Fatal(err)
	}
	defer v2.Close()
	if _, err := v2.Query(Query{Camera: testCamera, Kind: FrameRaw, PageSize: 10, Cursor: first.NextCursor}); !errors.Is(err, ErrValidation) {
		t.Fatalf("cross-version cursor err=%v want ErrValidation", err)
	}
}

// Camera/time filtering isolates cameras and time windows inside a snapshot.
func TestCameraAndTimeRangeFilter(t *testing.T) {
	db := mustOpen(t, t.TempDir())
	_, idsA := seedBatch(t, db, "range-batch", testCamera, 10, "a")
	_, idsB := seedBatch(t, db, "range-batch", testCamera2, 10, "b")
	if len(idsA) != 10 || len(idsB) != 10 {
		t.Fatal("seed ids")
	}
	v := db.OpenHeadView()
	defer v.Close()

	allA, err := v.AllFrames(Query{Camera: testCamera, Kind: FrameRaw})
	if err != nil || len(allA) != 10 {
		t.Fatalf("cam A all=%d err=%v", len(allA), err)
	}
	allB, err := v.AllFrames(Query{Camera: testCamera2, Kind: FrameRaw})
	if err != nil || len(allB) != 10 {
		t.Fatalf("cam B all=%d err=%v", len(allB), err)
	}
	// The seeded times start at 1700000000000 with 1s spacing.
	mid := int64(1700000000000 + 4*1000)
	window, err := v.AllFrames(Query{Camera: testCamera, Kind: FrameRaw, StartMS: mid, EndMS: mid + 2000})
	if err != nil {
		t.Fatal(err)
	}
	// Times i=4,5,6 → offsets 4000,5000,6000; inclusive [4000,6000] → 3.
	if len(window) != 3 {
		t.Fatalf("window frames=%d want 3", len(window))
	}
	for _, f := range window {
		if f.Frame.Camera != testCamera {
			t.Fatal("camera leak")
		}
	}
	// Calibration plates are visible when Kind is unset and excluded by Raw.
	allKinds, err := v.AllFrames(Query{Camera: testCamera})
	if err != nil {
		t.Fatal(err)
	}
	if len(allKinds) != 12 { // 10 raw + 2 cal plates
		t.Fatalf("all kinds=%d want 12", len(allKinds))
	}
}
