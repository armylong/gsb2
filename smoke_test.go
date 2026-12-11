package filterreg

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func testBatch(t *testing.T, db *DB, batch BatchID, cams []CameraID, framesPerCam int, committer string) *Receipt {
	t.Helper()
	reg := BatchRegistration{
		BatchID:     batch,
		Committer:   committer,
		Note:        "filter change night",
		Invalidates: []ReadingSetID{"prev-set-1"},
		ReadingSets: []ReadingSetInput{{ID: "prev-set-1", Label: "上一套读数"}},
	}
	base := time.UnixMilli(1_700_000_000_000)
	for ci, cam := range cams {
		seq := CameraSequence{Camera: cam}
		cal := &CalInput{
			Payload: []byte(fmt.Sprintf("cal-bundle-%s-%s-v1", batch, cam)),
			Params:  map[string]string{"gain": "1.0", "bias": "100"},
			Note:    "master calibration",
			Frames: []FrameInput{
				{Seq: 1, Time: base.Add(time.Duration(ci) * time.Minute).UnixMilli(), Path: fmt.Sprintf("/disk/cal/%s/bias.fits", cam), Size: 1024, SHA256: fmt.Sprintf("%064x", 1)},
				{Seq: 2, Time: base.Add(time.Duration(ci)*time.Minute + time.Second).UnixMilli(), Path: fmt.Sprintf("/disk/cal/%s/flat.fits", cam), Size: 2048, SHA256: fmt.Sprintf("%064x", 2)},
			},
		}
		seq.Cal = cal
		for i := 0; i < framesPerCam; i++ {
			seq.Raw = append(seq.Raw, FrameInput{
				Seq:    uint32(i + 1),
				Time:   base.Add(time.Duration(i) * time.Second).UnixMilli(),
				Path:   fmt.Sprintf("/disk/raw/%s/%04d.fits", cam, i+1),
				Size:   int64(4096 + i),
				SHA256: fmt.Sprintf("%064x", i+10),
			})
		}
		reg.Sequences = append(reg.Sequences, seq)
	}
	r, err := db.RegisterBatch(reg)
	if err != nil {
		t.Fatalf("RegisterBatch: %v", err)
	}
	if err := db.VerifyReceipt(r); err != nil {
		t.Fatalf("VerifyReceipt: %v", err)
	}
	return r
}

func TestSmokeNarrative(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	cams := []CameraID{"cam-a", "cam-b"}
	r1 := testBatch(t, db, "batch-71138-night", cams, 25, "committer-1")

	// Receipt should carry one new cal per camera.
	if len(r1.CalIDs) != 2 {
		t.Fatalf("cal ids = %v, want 2", r1.CalIDs)
	}

	// Sign read version 1 at the current head (binds v1 cals).
	rv1, err := db.SignReadVersion(SignInput{Name: "signed-v1", Signer: "reviewer-1"})
	if err != nil {
		t.Fatalf("SignRV1: %v", err)
	}
	if len(rv1.CalRefs) != 2 {
		t.Fatalf("rv1 cal refs = %v want 2", rv1.CalRefs)
	}

	// Collect cam-a raw frame ids through the head view.
	head := db.OpenHeadView()
	all, err := head.AllFrames(Query{Camera: "cam-a", Kind: FrameRaw, PageSize: 50})
	if err != nil {
		t.Fatalf("head AllFrames: %v", err)
	}
	if len(all) != 25 {
		t.Fatalf("cam-a frames = %d want 25", len(all))
	}
	var rebind []FrameID
	for _, fr := range all {
		if fr.Frame.Kind == FrameRaw {
			rebind = append(rebind, fr.Frame.ID)
			if fr.CalID != r1.CalIDs[0] {
				t.Fatalf("initial binding %d != cal %d", fr.CalID, r1.CalIDs[0])
			}
		}
	}
	head.Close()

	// Concurrent-style second calibration swap for cam-a, rebinding all raws.
	swap, err := db.ReplaceCalibration(CalSwap{
		Batch: "batch-71138-night", Camera: "cam-a", Committer: "committer-2",
		Cal:    CalInput{Payload: []byte("cal-bundle-cam-a-v2"), Params: map[string]string{"gain": "1.2"}},
		Rebind: rebind,
	})
	if err != nil {
		t.Fatalf("ReplaceCalibration: %v", err)
	}
	if swap.Parent != r1.CalIDs[0] {
		t.Fatalf("swap parent %d want %d", swap.Parent, r1.CalIDs[0])
	}
	if err := db.VerifyReceipt(swap); err != nil {
		t.Fatalf("VerifyReceipt swap: %v", err)
	}

	rv2, err := db.SignReadVersion(SignInput{Name: "signed-v2", Signer: "reviewer-2"})
	if err != nil {
		t.Fatalf("SignRV2: %v", err)
	}

	// Alternate the two signed versions with fresh views and pagination.
	for round := 0; round < 3; round++ {
		v1, err := db.OpenView(rv1.ID)
		if err != nil {
			t.Fatalf("OpenView rv1: %v", err)
		}
		got1, err := v1.AllFrames(Query{Camera: "cam-a", Kind: FrameRaw, PageSize: 7})
		if err != nil {
			t.Fatalf("v1 AllFrames round %d: %v", round, err)
		}
		if len(got1) != 25 {
			t.Fatalf("v1 round %d frames=%d", round, len(got1))
		}
		for _, fr := range got1 {
			if fr.CalID != r1.CalIDs[0] {
				t.Fatalf("v1 round %d frame %s bound to %d want v1 %d", round, fr.Frame.ID, fr.CalID, r1.CalIDs[0])
			}
		}
		if err := v1.Close(); err != nil {
			t.Fatal(err)
		}

		v2, err := db.OpenView(rv2.ID)
		if err != nil {
			t.Fatalf("OpenView rv2: %v", err)
		}
		got2, err := v2.AllFrames(Query{Camera: "cam-a", Kind: FrameRaw, PageSize: 7})
		if err != nil {
			t.Fatalf("v2 AllFrames round %d: %v", round, err)
		}
		if len(got2) != 25 {
			t.Fatalf("v2 round %d frames=%d", round, len(got2))
		}
		for _, fr := range got2 {
			if fr.CalID != swap.CalID {
				t.Fatalf("v2 round %d frame %s bound to %d want v2 %d", round, fr.Frame.ID, fr.CalID, swap.CalID)
			}
		}
		if err := v2.Close(); err != nil {
			t.Fatal(err)
		}
	}

	// GC must keep both v1 (rv1) and v2 (rv2 + head) payloads.
	rep, err := db.GC(context.Background())
	if err != nil {
		t.Fatalf("GC: %v", err)
	}
	if rep.DeletedBlobs != 0 {
		t.Fatalf("GC deleted %d blobs, want 0 (all pinned/head)", rep.DeletedBlobs)
	}
	if _, err := db.CalibrationPayload(r1.CalIDs[0]); err != nil {
		t.Fatalf("v1 payload after GC: %v", err)
	}
	if _, err := db.CalibrationPayload(swap.CalID); err != nil {
		t.Fatalf("v2 payload after GC: %v", err)
	}

	// Invalidation recorded atomically with the batch.
	st, err := db.ReadingSet("prev-set-1")
	if err != nil {
		t.Fatalf("ReadingSet: %v", err)
	}
	if !st.Invalid || st.InvalidatedBy != "batch-71138-night" {
		t.Fatalf("invalidation not recorded: %+v", st)
	}

	if err := db.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	// Reopen: signed versions and chain survive.
	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer db2.Close()
	proof, err := db2.VerifyCalChain("batch-71138-night", "cam-a")
	if err != nil {
		t.Fatalf("VerifyCalChain: %v", err)
	}
	if len(proof.Problems) != 0 {
		t.Fatalf("chain problems: %v", proof.Problems)
	}
	if len(proof.Chain) != 2 || proof.Head != swap.CalID {
		t.Fatalf("chain = %d versions head=%d want 2 head=%d", len(proof.Chain), proof.Head, swap.CalID)
	}
	rvs := db2.ListReadVersions()
	if len(rvs) != 2 {
		t.Fatalf("read versions after reopen = %d want 2", len(rvs))
	}
	v1, err := db2.OpenView(rv1.ID)
	if err != nil {
		t.Fatalf("reopen OpenView rv1: %v", err)
	}
	defer v1.Close()
	page, err := v1.Query(Query{Camera: "cam-a", PageSize: 10})
	if err != nil {
		t.Fatalf("reopen query: %v", err)
	}
	if len(page.Items) != 10 || page.NextCursor == "" {
		t.Fatalf("first page items=%d cursor=%q", len(page.Items), page.NextCursor)
	}
	page2, err := v1.Query(Query{Camera: "cam-a", PageSize: 10, Cursor: page.NextCursor})
	if err != nil {
		t.Fatalf("page2: %v", err)
	}
	if len(page2.Items) != 10 {
		t.Fatalf("page2 items=%d want 10", len(page2.Items))
	}
	// No overlap and stable order.
	seen := map[FrameID]bool{}
	for _, p := range []*Page{page, page2} {
		for _, it := range p.Items {
			if seen[it.Frame.ID] {
				t.Fatalf("duplicate frame across pages %s", it.Frame.ID)
			}
			seen[it.Frame.ID] = true
		}
	}
	if rep2, err := db2.Verify(); err != nil || len(rep2.Problems) != 0 {
		t.Fatalf("Verify after reopen err=%v problems=%v", err, rep2.Problems)
	}
}
