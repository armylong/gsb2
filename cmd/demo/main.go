// Command demo walks the filter-change-night narrative against a fresh local
// registry: one atomic multi-camera batch (raw + calibration plates + the
// invalidated previous reading set), two signed read versions straddling a
// calibration swap, alternating paginated reads, GC, restart and chain proof.
//
//	go run ./cmd/demo -dir /tmp/filterreg-demo
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	filterreg "filterreg"
)

func check(err error) {
	if err != nil {
		fmt.Fprintf(os.Stderr, "ERROR: %v\n", err)
		os.Exit(1)
	}
}

func main() {
	dir := flag.String("dir", "", "registry directory (default: temp dir)")
	keep := flag.Bool("keep", false, "keep the data directory after the demo")
	flag.Parse()
	if *dir == "" {
		d, err := os.MkdirTemp("", "filterreg-demo-")
		check(err)
		*dir = d
		if !*keep {
			defer os.RemoveAll(*dir)
		}
	}
	fmt.Printf("registry: %s\n", *dir)

	db, err := filterreg.Open(*dir, filterreg.Options{})
	check(err)

	batchID := filterreg.BatchID("2026-12-11-filter-A")
	camA, camB := filterreg.CameraID("cam-wide"), filterreg.CameraID("cam-narrow")

	reg := filterreg.BatchRegistration{
		BatchID:     batchID,
		Committer:   "night-operator-1",
		Note:        "换滤光片当晚扫描批",
		Invalidates: []filterreg.ReadingSetID{"reading-set-prev-night"},
		ReadingSets: []filterreg.ReadingSetInput{
			{ID: "reading-set-prev-night", Label: "换片前上一套读数"},
		},
	}
	for _, cam := range []filterreg.CameraID{camA, camB} {
		seq := filterreg.CameraSequence{Camera: cam}
		seq.Cal = &filterreg.CalInput{
			Payload: []byte(fmt.Sprintf("cal-v1-%s", cam)),
			Params:  map[string]string{"gain": "1.0", "filter": "A"},
			Frames: []filterreg.FrameInput{
				{Seq: 1, Time: 1765400000000, Path: filepath.Join("/disk", string(cam), "bias.fits"), Size: 1 << 20, SHA256: fmt.Sprintf("%064x", 1)},
				{Seq: 2, Time: 1765400001000, Path: filepath.Join("/disk", string(cam), "flat.fits"), Size: 1 << 20, SHA256: fmt.Sprintf("%064x", 2)},
			},
		}
		for i := 0; i < 24; i++ {
			seq.Raw = append(seq.Raw, filterreg.FrameInput{
				Seq:    uint32(i + 1),
				Time:   1765400000000 + int64(i)*1000,
				Path:   filepath.Join("/disk", string(cam), fmt.Sprintf("raw-%04d.fits", i+1)),
				Size:   4096 + int64(i),
				SHA256: fmt.Sprintf("%064x", i+10),
			})
		}
		reg.Sequences = append(reg.Sequences, seq)
	}
	receipt, err := db.RegisterBatch(reg)
	check(err)
	fmt.Printf("registered batch %s at seq=%d cal versions=%v hash=%s\n", batchID, receipt.Seq, receipt.CalIDs, receipt.Hash[:16])
	check(db.VerifyReceipt(receipt))

	rv1, err := db.SignReadVersion(filterreg.SignInput{Name: "签收-换片初版", Signer: "reviewer-lin"})
	check(err)
	fmt.Printf("signed read version #%d asOf=%d refs=%d cals\n", rv1.ID, rv1.AsOfSeq, len(rv1.CalRefs))

	// Collect camA raw ids and swap its calibration, rebinding the sequence.
	head := db.OpenHeadView()
	raws, err := head.AllFrames(filterreg.Query{Camera: camA, Kind: filterreg.FrameRaw, PageSize: 64})
	check(err)
	check(head.Close())
	ids := make([]filterreg.FrameID, len(raws))
	for i, f := range raws {
		ids[i] = f.Frame.ID
	}
	swap, err := db.ReplaceCalibration(filterreg.CalSwap{
		Batch: batchID, Camera: camA, Committer: "cal-engineer",
		Cal:    filterreg.CalInput{Payload: []byte("cal-v2-cam-wide-refined"), Params: map[string]string{"gain": "1.15"}},
		Rebind: ids,
	})
	check(err)
	fmt.Printf("calibration swap cam-%s: seq=%d cal=%d parent=%d\n", camA, swap.Seq, swap.CalID, swap.Parent)
	check(db.VerifyReceipt(swap))

	rv2, err := db.SignReadVersion(filterreg.SignInput{Name: "签收-复核后版", Signer: "reviewer-zhou"})
	check(err)
	fmt.Printf("signed read version #%d asOf=%d refs=%d cals\n", rv2.ID, rv2.AsOfSeq, len(rv2.CalRefs))

	// Alternate the two signed versions with paged reads.
	for _, rv := range []*filterreg.ReadVersion{rv1, rv2} {
		v, err := db.OpenView(rv.ID)
		check(err)
		page, err := v.Query(filterreg.Query{Camera: camA, Kind: filterreg.FrameRaw, PageSize: 7})
		check(err)
		calID := page.Items[0].CalID
		fmt.Printf("RV #%d page1: %d frames, first=%s cal=%d; cursor=%d chars; next=%v\n",
			rv.ID, len(page.Items), page.Items[0].Frame.ID, calID, len(page.NextCursor), page.NextCursor != "")
		all, err := v.AllFrames(filterreg.Query{Camera: camA, Kind: filterreg.FrameRaw, PageSize: 7})
		check(err)
		mismatch := 0
		for _, f := range all {
			if f.CalID != calID {
				mismatch++
			}
		}
		fmt.Printf("  full paged traversal: %d raw frames, %d binding mismatches (all bound to cal %d)\n", len(all), mismatch, calID)
		check(v.Close())
	}

	st, err := db.ReadingSet("reading-set-prev-night")
	check(err)
	fmt.Printf("previous reading set invalidated by %s at seq=%d: %v\n", st.InvalidatedBy, st.InvalidSeq, st.Invalid)

	gcRep, err := db.GC(context.Background())
	check(err)
	fmt.Printf("GC: reachable cals=%d deleted blobs=%d (pinned versions retained)\n", gcRep.ReachableCals, gcRep.DeletedBlobs)

	check(db.Close())

	// Sudden-restart recovery: reopen and prove the chain.
	db2, err := filterreg.Open(*dir, filterreg.Options{})
	check(err)
	defer db2.Close()
	proof, err := db2.VerifyCalChain(batchID, camA)
	check(err)
	if len(proof.Problems) != 0 {
		fmt.Fprintf(os.Stderr, "chain problems: %v\n", proof.Problems)
		os.Exit(1)
	}
	fmt.Printf("after reopen chain for %s/%s: %d versions, head cal=%d, problems=0\n", batchID, camA, len(proof.Chain), proof.Head)
	rep, err := db2.Verify()
	check(err)
	if len(rep.Problems) != 0 {
		fmt.Fprintf(os.Stderr, "integrity problems: %v\n", rep.Problems)
		os.Exit(1)
	}
	fmt.Printf("integrity OK: segments=%d entries=%d frames=%d cals=%d rvs=%d\n",
		rep.Segments, rep.EntriesChecked, rep.Frames, rep.Calibrations, rep.ReadVersions)
	fmt.Println("demo complete")
}
