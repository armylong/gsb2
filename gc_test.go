package filterreg

import (
	"context"
	"errors"
	"testing"
	"time"
)

// Requirement 4: old calibrations are reclaimed, but a version referenced by
// raw frames inside a retained signed read version stays retrievable.
func TestGCReclaimsOnlyUnreferencedCalibrations(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	r0, ids := seedBatch(t, db, "gc-batch", testCamera, 20, "seed")
	v1 := r0.CalIDs[0]

	rvA, err := db.SignReadVersion(SignInput{Name: "pin-v1", Signer: "rev-a"})
	if err != nil {
		t.Fatal(err)
	}

	s2, err := db.ReplaceCalibration(CalSwap{
		Batch: "gc-batch", Camera: testCamera, Committer: "op",
		Cal: CalInput{Payload: []byte("gc-v2-bundle")}, Rebind: ids,
	})
	if err != nil {
		t.Fatal(err)
	}
	v2 := s2.CalID
	rvB, err := db.SignReadVersion(SignInput{Name: "pin-v2", Signer: "rev-b"})
	if err != nil {
		t.Fatal(err)
	}

	s3, err := db.ReplaceCalibration(CalSwap{
		Batch: "gc-batch", Camera: testCamera, Committer: "op",
		Cal: CalInput{Payload: []byte("gc-v3-bundle")}, Rebind: ids,
	})
	if err != nil {
		t.Fatal(err)
	}
	v3 := s3.CalID

	// Everything is reachable: rvA pins v1, rvB pins v2, head/latest bind v3.
	rep, err := db.GC(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.DeletedBlobs != 0 {
		t.Fatalf("first GC deleted %d blobs (%v)", rep.DeletedBlobs, rep.DeletedHashes)
	}
	for _, id := range []uint64{v1, v2, v3} {
		if _, err := db.CalibrationPayload(id); err != nil {
			t.Fatalf("cal %d payload missing while pinned/head: %v", id, err)
		}
	}

	// Release rvB: v2 becomes unreachable (rvA keeps v1, head keeps v3).
	if err := db.ReleaseReadVersion(rvB.ID, "rev-b"); err != nil {
		t.Fatal(err)
	}
	rep, err = db.GC(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.DeletedBlobs != 1 {
		t.Fatalf("second GC deleted=%d want 1 report=%+v", rep.DeletedBlobs, rep)
	}
	if !containsHash(rep.DeletedHashes, shaOf(t, db, v2)) {
		t.Fatalf("deleted hashes %v do not include v2 hash %s", rep.DeletedHashes, shaOf(t, db, v2))
	}
	// Metadata chain record remains, but the blob is explicitly reclaimed.
	if _, err := db.GetCalibration(v2); err != nil {
		t.Fatalf("cal metadata should remain: %v", err)
	}
	if _, err := db.CalibrationPayload(v2); !errors.Is(err, ErrCalibrationReclaimed) {
		t.Fatalf("v2 payload err=%v want ErrCalibrationReclaimed", err)
	}
	// v1 is still recoverable because rvA is retained.
	p1, err := db.CalibrationPayload(v1)
	if err != nil {
		t.Fatalf("v1 must remain findable via retained rvA: %v", err)
	}
	if string(p1) != "cal-gc-batch-cam-main-v1" {
		t.Fatalf("v1 payload bytes=%q", p1)
	}
	if err := db.VerifyCalibrationPayload(v1); err != nil {
		t.Fatalf("v1 checksum: %v", err)
	}
	if _, err := db.CalibrationPayload(v3); err != nil {
		t.Fatalf("v3 head payload: %v", err)
	}

	// Reopen: the retained RV and its calibration survive restart + another GC.
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if _, err := db2.CalibrationPayload(v1); err != nil {
		t.Fatalf("v1 not recoverable after reopen: %v", err)
	}
	rep2, err := db2.GC(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep2.DeletedBlobs != 0 {
		t.Fatalf("post-reopen GC deleted %d unexpected", rep2.DeletedBlobs)
	}
	if rvs := db2.ListReadVersions(); len(rvs) != 1 || rvs[0].ID != rvA.ID {
		t.Fatalf("retained RVs after reopen = %+v want only rvA %d", rvs, rvA.ID)
	}
	if repV, err := db2.Verify(); err != nil || len(repV.Problems) != 0 {
		t.Fatalf("Verify after GC/reopen err=%v problems=%v", err, repV.Problems)
	}

	// Release the last pin: v1 is now reclaimable; v3 (head) stays.
	if err := db2.ReleaseReadVersion(rvA.ID, "rev-a"); err != nil {
		t.Fatal(err)
	}
	rep3, err := db2.GC(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep3.DeletedBlobs != 1 {
		t.Fatalf("final GC deleted=%d want 1 (v1) report=%+v", rep3.DeletedBlobs, rep3)
	}
	if _, err := db2.CalibrationPayload(v1); !errors.Is(err, ErrCalibrationReclaimed) {
		t.Fatalf("v1 after release err=%v want reclaimed", err)
	}
	if _, err := db2.CalibrationPayload(v3); err != nil {
		t.Fatalf("head v3 must survive GC: %v", err)
	}
}

// Regression for the sibling-task failure: a View that stays open across GC
// (even after its signed version is released) must keep paginating the same
// records and calibration association to the last page.
func TestOpenViewPaginationAcrossGC(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	r0, ids := seedBatch(t, db, "open-view-batch", testCamera, 40, "seed")
	v1cal := r0.CalIDs[0]

	rv1, err := db.SignReadVersion(SignInput{Name: "held", Signer: "reviewer"})
	if err != nil {
		t.Fatal(err)
	}
	view, err := db.OpenView(rv1.ID)
	if err != nil {
		t.Fatal(err)
	}

	s2, err := db.ReplaceCalibration(CalSwap{
		Batch: "open-view-batch", Camera: testCamera, Committer: "op",
		Cal: CalInput{Payload: []byte("open-view-v2")}, Rebind: ids,
	})
	if err != nil {
		t.Fatal(err)
	}
	// Release the signed version while the view is still alive.
	if err := db.ReleaseReadVersion(rv1.ID, "reviewer"); err != nil {
		t.Fatal(err)
	}

	// Reclaim aggressively while the old view is mid-pagination.
	cursor := ""
	var total int
	seen := map[FrameID]bool{}
	for page := 0; ; page++ {
		p, err := view.Query(Query{Camera: testCamera, Kind: FrameRaw, PageSize: 8, Cursor: cursor})
		if err != nil {
			t.Fatalf("page %d across GC: %v", page, err)
		}
		for _, it := range p.Items {
			if seen[it.Frame.ID] {
				t.Fatalf("duplicate %s", it.Frame.ID)
			}
			seen[it.Frame.ID] = true
			if it.CalID != v1cal {
				t.Fatalf("old view saw cal %d want %d (new head is %d)", it.CalID, v1cal, s2.CalID)
			}
		}
		total += len(p.Items)
		// Run GC between pages; the open view's pin must protect v1.
		if _, err := db.GC(context.Background()); err != nil {
			t.Fatalf("GC during open view: %v", err)
		}
		if p.NextCursor == "" {
			break
		}
		cursor = p.NextCursor
	}
	if total != 40 {
		t.Fatalf("paginated total=%d want 40", total)
	}
	if _, err := db.CalibrationPayload(v1cal); err != nil {
		t.Fatalf("open view did not pin v1 blob across GC: %v", err)
	}
	if err := view.Close(); err != nil {
		t.Fatal(err)
	}
	// After the view closes, the now-unpinned v1 can be reclaimed.
	rep, err := db.GC(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rep.DeletedBlobs != 1 {
		t.Fatalf("GC after view close deleted=%d want 1 report=%+v", rep.DeletedBlobs, rep)
	}
	if _, err := db.CalibrationPayload(v1cal); !errors.Is(err, ErrCalibrationReclaimed) {
		t.Fatalf("v1 err=%v want reclaimed after view close", err)
	}
}

// Requirement 4 liveness: a parallel GC sweep parked on a candidate blob must
// not slow or block a process claiming a brand-new batch.
func TestGCDoesNotDrainNewBatchClaims(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	r0, ids := seedBatch(t, db, "liveness-batch", testCamera, 10, "seed")
	v1 := r0.CalIDs[0]
	rv, err := db.SignReadVersion(SignInput{Name: "pin", Signer: "r"})
	if err != nil {
		t.Fatal(err)
	}
	s2, err := db.ReplaceCalibration(CalSwap{
		Batch: "liveness-batch", Camera: testCamera, Committer: "op",
		Cal: CalInput{Payload: []byte("liveness-v2")}, Rebind: ids,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.ReleaseReadVersion(rv.ID, "r"); err != nil {
		t.Fatal(err)
	}
	v1SHA := shaOf(t, db, v1)

	entered := make(chan struct{}, 1)
	releaseHook := make(chan struct{})
	oldHook := gcBeforeRemove
	gcBeforeRemove = func(hash string) {
		if hash == v1SHA {
			select {
			case entered <- struct{}{}:
			default:
			}
			<-releaseHook
		}
	}
	t.Cleanup(func() { gcBeforeRemove = oldHook })

	gcErr := make(chan error, 1)
	go func() {
		_, gerr := db.GC(context.Background())
		gcErr <- gerr
	}()
	select {
	case <-entered:
	case <-time.After(10 * time.Second):
		t.Fatal("GC never reached deletion of candidate")
	}

	// GC is now parked inside the deletion worker. Claim a new batch in the
	// same process (the path six committers would take).
	start := time.Now()
	newR, err := db.RegisterBatch(BatchRegistration{
		BatchID:   "liveness-new-batch",
		Committer: "new-claim",
		Sequences: []CameraSequence{{
			Camera: "cam-new",
			Cal:    &CalInput{Payload: []byte("brand-new-cal-payload")},
			Raw:    []FrameInput{{Seq: 1, Time: 1700000100000, Path: "new.fits", SHA256: shaHex(999)}},
		}},
	})
	claimDur := time.Since(start)
	if err != nil {
		t.Fatalf("new batch claim while GC parked: %v", err)
	}
	if claimDur > 3*time.Second {
		t.Fatalf("new batch claim took %v while GC running (GC must not drain claims)", claimDur)
	}
	if err := db.VerifyReceipt(newR); err != nil {
		t.Fatal(err)
	}

	close(releaseHook)
	select {
	case gerr := <-gcErr:
		if gerr != nil {
			t.Fatalf("parked GC: %v", gerr)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("GC did not finish after hook release")
	}

	// The new batch and its calibration are intact and queryable.
	if _, err := db.Batch("liveness-new-batch"); err != nil {
		t.Fatalf("new batch lost: %v", err)
	}
	if _, err := db.CalibrationPayload(newR.CalIDs[0]); err != nil {
		t.Fatalf("new cal payload: %v", err)
	}
	if rep, err := db.Verify(); err != nil || len(rep.Problems) != 0 {
		t.Fatalf("Verify after GC/claim err=%v problems=%v", err, rep.Problems)
	}
	_ = s2
}

func shaOf(t *testing.T, db *DB, calID uint64) string {
	t.Helper()
	c, err := db.GetCalibration(calID)
	if err != nil {
		t.Fatal(err)
	}
	return c.PayloadSHA
}

func containsHash(list []string, h string) bool {
	for _, x := range list {
		if x == h {
			return true
		}
	}
	return false
}
