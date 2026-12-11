package filterreg

import (
	"testing"
)

// A long-lived handle must be able to discover segments and metadata committed
// by another process via Refresh (the per-commit discovery inside runTxn
// already keeps its own chains linear; Refresh is the explicit read refresh).
func TestRefreshSeesAnotherProcessCommit(t *testing.T) {
	if testing.Short() {
		t.Skip("subprocess test skipped in -short mode")
	}
	dir := t.TempDir()
	parent := mustOpen(t, dir)
	r0, _ := seedBatch(t, parent, mpBatch, mpCamera, 4, "parent-seed")
	seedCal := r0.CalIDs[0]

	out, err := runTestHelper(t, "SwapCommit", dir,
		"FILTERREG_WORKER=refresh",
		"FILTERREG_SWAPS=1",
	)
	if err != nil {
		t.Fatalf("helper swap failed: %v\noutput:\n%s", err, out)
	}

	if err := parent.Refresh(); err != nil {
		t.Fatalf("Refresh: %v", err)
	}
	hist := parent.CalHistory(mpBatch, mpCamera)
	if len(hist) != 2 {
		t.Fatalf("history after refresh = %d versions want 2: %+v", len(hist), hist)
	}
	if hist[0].ID != seedCal || hist[1].Parent != seedCal {
		t.Fatalf("chain not linked: %+v %+v", hist[0], hist[1])
	}
	if hist[1].Committer != "process-refresh" {
		t.Fatalf("new head committer=%q want process-refresh", hist[1].Committer)
	}
	proof, err := parent.VerifyCalChain(mpBatch, mpCamera)
	if err != nil || len(proof.Problems) != 0 {
		t.Fatalf("chain after refresh err=%v problems=%v", err, proof.Problems)
	}
	// The refreshed handle can also open a head view and see the seed frames.
	v := parent.OpenHeadView()
	defer v.Close()
	frs, err := v.AllFrames(Query{Camera: mpCamera, Kind: FrameRaw})
	if err != nil {
		t.Fatal(err)
	}
	if len(frs) != 4 {
		t.Fatalf("frames=%d want 4", len(frs))
	}
}
