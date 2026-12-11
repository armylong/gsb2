package filterreg

import (
	"fmt"
	"os"
	"strconv"
	"sync"
	"testing"
	"time"
)

const mpBatch BatchID = "mp-batch-71138"
const mpCamera CameraID = "cam-mp"

// TestHelperSwapCommit is the subprocess entry point used by
// TestSixProcessCommittersSameBatch.
func TestHelperSwapCommit(t *testing.T) {
	if os.Getenv("FILTERREG_HELPER") != "SwapCommit" {
		return
	}
	dir := os.Getenv("FILTERREG_DIR")
	worker := os.Getenv("FILTERREG_WORKER")
	n, _ := strconv.Atoi(os.Getenv("FILTERREG_SWAPS"))
	db, err := Open(dir, Options{LockTimeout: 120 * time.Second})
	if err != nil {
		fmt.Fprintf(os.Stderr, "swap helper open: %v\n", err)
		os.Exit(2)
	}
	for j := 0; j < n; j++ {
		_, err := db.ReplaceCalibration(CalSwap{
			Batch:     mpBatch,
			Camera:    mpCamera,
			Committer: "process-" + worker,
			Cal: CalInput{
				Payload: []byte(fmt.Sprintf("mp-cal-%s-%d", worker, j)),
				Params:  map[string]string{"worker": worker, "j": strconv.Itoa(j)},
			},
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "swap helper worker=%s j=%d: %v\n", worker, j, err)
			_ = db.Close()
			os.Exit(3)
		}
	}
	if err := db.Close(); err != nil {
		fmt.Fprintf(os.Stderr, "swap helper close: %v\n", err)
		os.Exit(4)
	}
	os.Exit(0)
}

// Requirement 1 across real OS processes: six processes concurrently swap the
// same batch/camera calibration. After all exit, a fresh opener must see one
// linear chain of 1 seed + 6*5 versions with no gaps and a provable head.
func TestSixProcessCommittersSameBatch(t *testing.T) {
	if testing.Short() {
		t.Skip("multi-process test skipped in -short mode")
	}
	dir := t.TempDir()
	setup := mustOpen(t, dir)
	r0, _ := seedBatch(t, setup, mpBatch, mpCamera, 8, "setup")
	seedCal := r0.CalIDs[0]
	if err := setup.Close(); err != nil {
		t.Fatal(err)
	}

	const procs = 6
	const swaps = 5
	var wg sync.WaitGroup
	errCh := make(chan string, procs)
	start := make(chan struct{})
	for p := 0; p < procs; p++ {
		wg.Add(1)
		go func(p int) {
			defer wg.Done()
			<-start
			out, err := runTestHelper(t, "SwapCommit", dir,
				"FILTERREG_WORKER="+strconv.Itoa(p),
				"FILTERREG_SWAPS="+strconv.Itoa(swaps),
			)
			if err != nil {
				errCh <- fmt.Sprintf("process %d: %v\noutput:\n%s", p, err, out)
			}
		}(p)
	}
	close(start)
	wg.Wait()
	close(errCh)
	for msg := range errCh {
		t.Fatal(msg)
	}

	db, err := Open(dir, Options{LockTimeout: 60 * time.Second})
	if err != nil {
		t.Fatalf("verify open: %v", err)
	}
	defer db.Close()

	proof, err := db.VerifyCalChain(mpBatch, mpCamera)
	if err != nil {
		t.Fatal(err)
	}
	if len(proof.Problems) != 0 {
		t.Fatalf("cross-process chain problems: %v", proof.Problems)
	}
	want := 1 + procs*swaps
	if len(proof.Chain) != want {
		t.Fatalf("cross-process chain length=%d want %d", len(proof.Chain), want)
	}
	if proof.Chain[0].ID != seedCal {
		t.Fatalf("chain root %d != seed %d", proof.Chain[0].ID, seedCal)
	}
	for i := 1; i < len(proof.Chain); i++ {
		if proof.Chain[i].Parent != proof.Chain[i-1].ID {
			t.Fatalf("cross-process fork/gap at %d: parent %d prev %d", i, proof.Chain[i].Parent, proof.Chain[i-1].ID)
		}
		if proof.Chain[i].Seq <= proof.Chain[i-1].Seq {
			t.Fatalf("seq not ordered at %d", i)
		}
	}
	committers := map[string]int{}
	for _, c := range proof.Chain[1:] {
		committers[c.Committer]++
	}
	for p := 0; p < procs; p++ {
		name := "process-" + strconv.Itoa(p)
		if committers[name] != swaps {
			t.Fatalf("%s committed %d swaps want %d (all versions must survive)", name, committers[name], swaps)
		}
	}
	head, err := db.HeadCalibration(mpBatch, mpCamera)
	if err != nil {
		t.Fatal(err)
	}
	if head.ID != proof.Head {
		t.Fatalf("head mismatch")
	}
	hr, err := db.Receipt(head.Seq)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.VerifyReceipt(hr); err != nil {
		t.Fatalf("head receipt proof: %v", err)
	}
	rep, err := db.Verify()
	if err != nil || len(rep.Problems) != 0 {
		t.Fatalf("full verify err=%v problems=%v", err, rep.Problems)
	}
}
