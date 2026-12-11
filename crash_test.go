package filterreg

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"syscall"
	"testing"
	"time"

	"filterreg/internal/frame"
)

// runTestHelper re-executes the compiled test binary with one helper test
// selected. Helper tests act only when FILTERREG_HELPER matches.
func runTestHelper(t *testing.T, helper string, dir string, extra ...string) (string, error) {
	t.Helper()
	bin, err := os.Executable()
	if err != nil {
		return "", err
	}
	cmd := exec.Command(bin, "-test.run=^TestHelper"+helper+"$", "-test.v=false")
	env := append(os.Environ(),
		"FILTERREG_HELPER="+helper,
		"FILTERREG_DIR="+dir,
	)
	env = append(env, extra...)
	cmd.Env = env
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err = cmd.Run()
	return out.String(), err
}

// TestHelperCrashOpen is the subprocess entry point that opens a store and
// kills itself with SIGKILL at the requested recovery phase.
func TestHelperCrashOpen(t *testing.T) {
	if os.Getenv("FILTERREG_HELPER") != "CrashOpen" {
		return
	}
	dir := os.Getenv("FILTERREG_DIR")
	phase := os.Getenv("FILTERREG_CRASH_PHASE")
	opts := Options{
		LockTimeout: 60 * time.Second,
		recoveryHook: func(p string) {
			if p == phase {
				_ = syscall.Kill(os.Getpid(), syscall.SIGKILL)
			}
		},
	}
	db, err := Open(dir, opts)
	if err != nil {
		fmt.Fprintf(os.Stderr, "crash-helper open: %v\n", err)
		os.Exit(2)
	}
	_ = db.Close()
	os.Exit(0)
}

// Requirement 3: a torn write at the end of the log plus a missing final
// segment must leave no half-committed reference, while acknowledged batches
// remain locatable.
func TestTornTailLeavesNoHalfReference(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	_, _ = seedBatch(t, db, "torn-batch-1", testCamera, 10, "a")                  // seq 1
	_, _ = seedBatch(t, db, "torn-batch-2", testCamera2, 10, "b")                 // seq 2
	rv, err := db.SignReadVersion(SignInput{Name: "rv-before-tear", Signer: "r"}) // seq 3
	if err != nil {
		t.Fatal(err)
	}
	walPath := db.wal.path
	lastSeq := db.lastSeq.Load()
	if lastSeq != 3 {
		t.Fatalf("lastSeq=%d want 3", lastSeq)
	}
	if err := db.crashClose(); err != nil {
		t.Fatal(err)
	}

	// Simulate the acquisition disk breaking while the final commit frame was
	// still being written: chop 13 bytes off the log tail.
	data, err := os.ReadFile(walPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(data) < 100 {
		t.Fatalf("wal too small: %d", len(data))
	}
	torn := data[:len(data)-13]
	if err := os.WriteFile(walPath, torn, 0o644); err != nil {
		t.Fatal(err)
	}
	// And the final transaction had not yet materialized its segment.
	if err := os.Remove(db.segmentPath(lastSeq)); err != nil {
		t.Fatal(err)
	}

	db2 := mustOpen(t, dir)
	defer db2.Close()

	batches := db2.ListBatches()
	ids := map[BatchID]bool{}
	for _, b := range batches {
		ids[b.ID] = true
	}
	if !ids["torn-batch-1"] || !ids["torn-batch-2"] {
		t.Fatalf("acknowledged batches lost after torn tail: %v", ids)
	}
	if _, err := db2.GetReadVersion(rv.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("torn sign rv %d should be absent, err=%v", rv.ID, err)
	}
	if _, err := os.Stat(db2.segmentPath(lastSeq)); !os.IsNotExist(err) {
		t.Fatalf("torn txn segment should not be rebuilt, stat err=%v", err)
	}
	// The intact batches still query with full calibration association.
	v := db2.OpenHeadView()
	defer v.Close()
	frs, err := v.AllFrames(Query{Camera: testCamera, Kind: FrameRaw})
	if err != nil || len(frs) != 10 {
		t.Fatalf("batch1 frames=%d err=%v", len(frs), err)
	}
	for _, f := range frs {
		if f.Cal == nil {
			t.Fatalf("frame %s lacks calibration association after recovery", f.Frame.ID)
		}
	}
	rep, err := db2.Verify()
	if err != nil || len(rep.Problems) != 0 {
		t.Fatalf("Verify after torn tail err=%v problems=%v", err, rep.Problems)
	}
}

// Requirement 3: the first part of the records physically lands after later
// frames. Reversing the exact frame blocks and rebuilding every segment from
// the WAL must recover the logical commit order and consistent associations.
func TestOutOfOrderLandingRecoveredBySequence(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	r1, idsA := seedBatch(t, db, "oo-batch-1", testCamera, 12, "a")     // seq1
	r2, idsB := seedBatch(t, db, "oo-batch-2", testCamera2, 12, "b")    // seq2
	rv1, err := db.SignReadVersion(SignInput{Name: "rv1", Signer: "r"}) // seq3 asOf2
	if err != nil {
		t.Fatal(err)
	}
	s4, err := db.ReplaceCalibration(CalSwap{
		Batch: "oo-batch-1", Camera: testCamera, Committer: "op",
		Cal: CalInput{Payload: []byte("oo-cam-a-v2")}, Rebind: idsA,
	})
	if err != nil {
		t.Fatal(err)
	}
	rv2, err := db.SignReadVersion(SignInput{Name: "rv2", Signer: "r"}) // seq5 asOf4
	if err != nil {
		t.Fatal(err)
	}
	_ = idsB

	walPath := db.wal.path
	if err := db.crashClose(); err != nil {
		t.Fatal(err)
	}

	blocks, err := frame.SplitBlocks(walPath)
	if err != nil {
		t.Fatal(err)
	}
	if len(blocks) < 10 {
		t.Fatalf("expected many frames, got %d", len(blocks))
	}
	// Fully reverse physical landing order: early txn frames now sit at tail.
	slices.Reverse(blocks)
	if err := frame.WriteBlocks(walPath, blocks); err != nil {
		t.Fatal(err)
	}
	// Force recovery to rebuild every indexed segment purely from the WAL.
	entries, err := os.ReadDir(filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if filepath.Ext(e.Name()) == ".sst" {
			if err := os.Remove(filepath.Join(dir, "data", e.Name())); err != nil {
				t.Fatal(err)
			}
		}
	}

	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("recover out-of-order log: %v", err)
	}
	defer db2.Close()

	if got := db2.ListBatches(); len(got) != 2 {
		t.Fatalf("batches=%d want 2", len(got))
	}
	if rvs := db2.ListReadVersions(); len(rvs) != 2 {
		t.Fatalf("rvs=%d want 2 (%+v)", len(rvs), rvs)
	}
	rep, err := db2.Verify()
	if err != nil || len(rep.Problems) != 0 {
		t.Fatalf("Verify after reorder err=%v problems=%v", err, rep.Problems)
	}

	// rv1 was signed before the cam-a swap: it must still see v1 bindings,
	// while rv2 sees the swapped v2; cam-b stays on its v1 in both.
	v1, err := db2.OpenView(rv1.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertViewBindings(t, v1, testCamera, 5, r1.CalIDs[0])
	assertViewBindings(t, v1, testCamera2, 5, r2.CalIDs[0])
	if err := v1.Close(); err != nil {
		t.Fatal(err)
	}
	v2, err := db2.OpenView(rv2.ID)
	if err != nil {
		t.Fatal(err)
	}
	assertViewBindings(t, v2, testCamera, 6, s4.CalID)
	assertViewBindings(t, v2, testCamera2, 6, r2.CalIDs[0])
	if err := v2.Close(); err != nil {
		t.Fatal(err)
	}
	proof, err := db2.VerifyCalChain("oo-batch-1", testCamera)
	if err != nil || len(proof.Problems) != 0 || proof.Head != s4.CalID {
		t.Fatalf("chain err=%v problems=%v head=%d want %d", err, proof.Problems, proof.Head, s4.CalID)
	}
}

// Requirement 3: power loss again in the middle of recovery (at two phases)
// must leave a state that a subsequent recovery completes without errors or
// half references.
func TestRecoveryInterruptedByPowerLossTwice(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	_, _ = seedBatch(t, db, "double-crash-batch", testCamera, 16, "a")
	rv, err := db.SignReadVersion(SignInput{Name: "rv", Signer: "r"})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.crashClose(); err != nil {
		t.Fatal(err)
	}

	for _, phase := range []string{"after-wal-scan", "after-wal-reconcile"} {
		out, herr := runTestHelper(t, "CrashOpen", dir, "FILTERREG_CRASH_PHASE="+phase)
		if herr == nil {
			t.Fatalf("helper did not die at phase %s; output:\n%s", phase, out)
		}
	}

	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("final recovery after double crash: %v", err)
	}
	defer db2.Close()
	if _, err := db2.GetReadVersion(rv.ID); err != nil {
		t.Fatalf("signed rv missing after double recovery: %v", err)
	}
	v, err := db2.OpenView(rv.ID)
	if err != nil {
		t.Fatal(err)
	}
	got := assertViewBindings(t, v, testCamera, 6, r0Cal(t, db2, "double-crash-batch", testCamera))
	if len(got) != 16 {
		t.Fatalf("frames=%d want 16", len(got))
	}
	_ = v.Close()
	rep, err := db2.Verify()
	if err != nil || len(rep.Problems) != 0 {
		t.Fatalf("Verify after double crash err=%v problems=%v", err, rep.Problems)
	}
}

// A crash while a missing segment is being rebuilt must be redo-safe.
func TestCrashDuringSegmentRebuildRedo(t *testing.T) {
	dir := t.TempDir()
	db := mustOpen(t, dir)
	r0, _ := seedBatch(t, db, "rebuild-batch", testCamera, 8, "a")
	rv, err := db.SignReadVersion(SignInput{Name: "rv", Signer: "r"}) // seq2
	if err != nil {
		t.Fatal(err)
	}
	if err := db.crashClose(); err != nil {
		t.Fatal(err)
	}
	// Remove the sign transaction's segment (seq 2) but keep its WAL frames.
	if err := os.Remove(db.segmentPath(rv.ID)); err != nil {
		t.Fatal(err)
	}
	out, herr := runTestHelper(t, "CrashOpen", dir, "FILTERREG_CRASH_PHASE=before-segment-rebuild")
	if herr == nil {
		t.Fatalf("rebuild helper did not crash; output:\n%s", out)
	}
	// The interrupted rebuild must not leave a usable half segment.
	if _, err := os.Stat(db.segmentPath(rv.ID)); !os.IsNotExist(err) {
		t.Fatalf("segment should not exist after pre-rebuild crash: %v", err)
	}
	db2, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("redo recovery: %v", err)
	}
	defer db2.Close()
	if _, err := db2.GetReadVersion(rv.ID); err != nil {
		t.Fatalf("rv not rebuilt: %v", err)
	}
	rep, err := db2.Verify()
	if err != nil || len(rep.Problems) != 0 {
		t.Fatalf("Verify after rebuild redo err=%v problems=%v", err, rep.Problems)
	}
	_ = r0
}

func r0Cal(t *testing.T, db *DB, batch BatchID, cam CameraID) uint64 {
	t.Helper()
	h, err := db.HeadCalibration(batch, cam)
	if err != nil {
		t.Fatal(err)
	}
	return h.ID
}
