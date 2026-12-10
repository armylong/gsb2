package store_test

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"gsb50120/internal/store"
	"gsb50120/internal/workload"
)

func testConfig(dir string) store.Config {
	cfg := store.DefaultConfig(dir)
	cfg.BatchWait = time.Millisecond
	cfg.CompactEvery = 1_000_000 // tests trigger compaction explicitly where needed
	return cfg
}

func seedTestStore(t *testing.T, st *store.Store, locs []string, bal int64, biz string) {
	t.Helper()
	ops := make([]store.Op, 0, len(locs))
	for _, l := range locs {
		ops = append(ops, store.Op{Loc: l, Delta: bal})
	}
	if _, err := st.SeedLocations(context.Background(), biz, ops); err != nil {
		t.Fatalf("seed: %v", err)
	}
}

func TestTransferCommitAndIdempotentRetry(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(testConfig(dir))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	seedTestStore(t, st, []string{"A", "B"}, 1000, "seed")

	r1, err := st.Transfer(context.Background(), "T-1", "A", "B", 10)
	if err != nil {
		t.Fatal(err)
	}
	if r1.Sequence != 2 || r1.Replayed { // seed is seq 1
		t.Fatalf("unexpected first result: %+v", r1)
	}
	if b, _ := st.BalanceAt(st.LatestSeq(), "A"); b != 990 {
		t.Fatalf("A balance = %d, want 990", b)
	}
	if b, _ := st.BalanceAt(st.LatestSeq(), "B"); b != 1010 {
		t.Fatalf("B balance = %d, want 1010", b)
	}
	// Old view at seq 1 must still show seed balances.
	if b, _ := st.BalanceAt(1, "A"); b != 1000 {
		t.Fatalf("snapshot seq1 A = %d, want 1000", b)
	}

	// Same business id + same payload: exactly the same transaction.
	r2, err := st.Transfer(context.Background(), "T-1", "A", "B", 10)
	if err != nil {
		t.Fatal(err)
	}
	if !r2.Replayed || r2.Sequence != r1.Sequence {
		t.Fatalf("retry result = %+v, want replay of seq %d", r2, r1.Sequence)
	}
	if b, _ := st.BalanceAt(st.LatestSeq(), "A"); b != 990 {
		t.Fatalf("retry moved balances: A=%d", b)
	}
	if st.CommittedCount() != 2 {
		t.Fatalf("committed count = %d, want 2", st.CommittedCount())
	}

	// Same business id with different payload is a conflict.
	_, err = st.Transfer(context.Background(), "T-1", "A", "B", 11)
	if !errors.Is(err, store.ErrBizConflict) {
		t.Fatalf("want ErrBizConflict, got %v", err)
	}

	// Overdraft is rejected as a whole transaction.
	_, err = st.Transfer(context.Background(), "T-bad", "A", "B", 99999)
	if !errors.Is(err, store.ErrInsufficientBalance) {
		t.Fatalf("want ErrInsufficientBalance, got %v", err)
	}
	if st.CommittedCount() != 2 {
		t.Fatalf("rejected txn must not commit, count=%d", st.CommittedCount())
	}
}

func TestReversalCancelsTransfer(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(testConfig(dir))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTestStore(t, st, []string{"A", "B"}, 1000, "seed")

	if _, err := st.Transfer(context.Background(), "T-1", "A", "B", 30); err != nil {
		t.Fatal(err)
	}
	// Reversal of unknown reference.
	if _, err := st.Reverse(context.Background(), "R-x", "T-nope"); !errors.Is(err, store.ErrRefNotFound) {
		t.Fatalf("want ErrRefNotFound, got %v", err)
	}
	// Reversal applies the exact inverse derived from the original record.
	rr, err := st.Reverse(context.Background(), "R-1", "T-1")
	if err != nil {
		t.Fatal(err)
	}
	if rr.Kind != store.KindReversal {
		t.Fatalf("kind = %v", rr.Kind)
	}
	if b, _ := st.BalanceAt(st.LatestSeq(), "A"); b != 1000 {
		t.Fatalf("A=%d want 1000", b)
	}
	if b, _ := st.BalanceAt(st.LatestSeq(), "B"); b != 1000 {
		t.Fatalf("B=%d want 1000", b)
	}
	// Retry the reversal with the same business id.
	rr2, err := st.Reverse(context.Background(), "R-1", "T-1")
	if err != nil {
		t.Fatal(err)
	}
	if !rr2.Replayed || rr2.Sequence != rr.Sequence {
		t.Fatalf("reversal retry = %+v", rr2)
	}
	if b, _ := st.BalanceAt(st.LatestSeq(), "B"); b != 1000 {
		t.Fatalf("reversal retry double-applied: B=%d", b)
	}
}

func TestConcurrentSameLocationNeverNegativeAndConserves(t *testing.T) {
	dir := t.TempDir()
	cfg := testConfig(dir)
	st, err := store.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	const nloc = 4
	locs := []string{"L0", "L1", "L2", "L3"}
	const seedBal = 500
	seedTestStore(t, st, locs, seedBal, "seed")
	seedTotal := int64(nloc * seedBal)

	const goroutines = 16
	const perG = 200
	var okCount atomic.Int64
	var rejectCount atomic.Int64
	var wg sync.WaitGroup
	for g := 0; g < goroutines; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < perG; i++ {
				from := locs[(g+i)%nloc]
				to := locs[(g+i+1)%nloc]
				biz := fmt.Sprintf("C-%d-%d", g, i)
				_, err := st.Transfer(context.Background(), biz, from, to, 1)
				switch {
				case err == nil:
					okCount.Add(1)
				case errors.Is(err, store.ErrInsufficientBalance):
					rejectCount.Add(1)
				default:
					t.Errorf("unexpected error: %v", err)
					return
				}
			}
		}(g)
	}
	wg.Wait()
	t.Logf("committed transfers=%d rejected overdrafts=%d", okCount.Load(), rejectCount.Load())
	if okCount.Load() == 0 {
		t.Fatal("expected some successful transfers")
	}

	// Every committed sequence is an all-or-nothing view: balances are
	// non-negative and the global sum is conserved at every single sequence.
	latest := st.LatestSeq()
	for seq := uint64(1); seq <= latest; seq++ {
		exp, err := st.ExportAt(seq)
		if err != nil {
			t.Fatalf("export seq %d: %v", seq, err)
		}
		var sum int64
		for _, l := range locs {
			b := exp[l]
			if b < 0 {
				t.Fatalf("negative balance at seq %d loc %s: %d", seq, l, b)
			}
			sum += b
		}
		if sum != seedTotal {
			t.Fatalf("total at seq %d = %d, want %d", seq, sum, seedTotal)
		}
	}
}

func TestConcurrentSameBusinessIDAppliesOnce(t *testing.T) {
	dir := t.TempDir()
	st, err := store.Open(testConfig(dir))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	seedTestStore(t, st, []string{"A", "B"}, 1_000_000, "seed")

	const n = 64
	var wg sync.WaitGroup
	seqs := make([]uint64, n)
	replayed := make([]bool, n)
	errs := make([]error, n)
	start := make(chan struct{})
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			r, err := st.Transfer(context.Background(), "DUP-1", "A", "B", 7)
			if err != nil {
				errs[i] = err
				return
			}
			seqs[i] = r.Sequence
			replayed[i] = r.Replayed
		}(i)
	}
	close(start)
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	first := seqs[0]
	nonReplay := 0
	for i := 0; i < n; i++ {
		if seqs[i] != first {
			t.Fatalf("goroutine %d got seq %d want %d", i, seqs[i], first)
		}
		if !replayed[i] {
			nonReplay++
		}
	}
	if nonReplay != 1 {
		t.Fatalf("expected exactly 1 non-replayed commit, got %d", nonReplay)
	}
	if b, _ := st.BalanceAt(st.LatestSeq(), "A"); b != 1_000_000-7 {
		t.Fatalf("duplicate concurrent biz applied %d times; A=%d", nonReplay, b)
	}
}

// TestCompactionAndReopenOldSnapshotParity exercises requirement 4 in one
// process: an old pinned view survives background compaction and a full
// close/reopen, full-table and point queries agree, and new writes work.
func TestCompactionAndReopenOldSnapshotParity(t *testing.T) {
	dir := t.TempDir()
	cfg := testConfig(dir)
	cfg.CompactEvery = 250
	st, err := store.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	const nloc = 50
	locs := make([]string, nloc)
	for i := range locs {
		locs[i] = fmt.Sprintf("L%05d", i)
	}
	const bal = int64(1_000_000)
	seedTestStore(t, st, locs, bal, "seed")

	oldSnap, err := st.OpenSnapshot("old-inventory-reader")
	if err != nil {
		t.Fatal(err)
	}
	if oldSnap.Seq != 1 {
		t.Fatalf("old snapshot seq = %d, want 1", oldSnap.Seq)
	}

	plan := workload.Generate(workload.Config{
		Seed: 4242, Locations: nloc, InitialBal: bal, Pairs: 1200, Prefix: "A-", QtyMax: 80,
	})
	if _, err := workload.RunPairs(context.Background(), plan, 8, libOp{st: st}, nil); err != nil {
		t.Fatal(err)
	}
	// Give the asynchronous compaction trigger time, then force one.
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if st.Stats().Compactions > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if err := st.CompactNow(); err != nil {
		t.Fatalf("compact: %v", err)
	}
	if st.Stats().Compactions == 0 {
		t.Fatal("expected compactions to run")
	}

	assertViewParity(t, st, oldSnap.ID, locs, bal, "before-reopen")

	// Idempotent retry of an existing business after all the compaction.
	pr := plan.Pairs[10]
	r, err := st.Transfer(context.Background(), pr.TransferBiz, pr.From, pr.To, pr.Quantity)
	if err != nil || !r.Replayed {
		t.Fatalf("retry after compaction: res=%+v err=%v", r, err)
	}

	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen: persisted snapshot lease must be back and usable.
	st2, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	gotSnap, err := st2.GetSnapshot(oldSnap.ID)
	if err != nil {
		t.Fatalf("old snapshot lost after reopen: %v", err)
	}
	if gotSnap.Seq != oldSnap.Seq {
		t.Fatalf("snapshot seq changed: %d vs %d", gotSnap.Seq, oldSnap.Seq)
	}
	assertViewParity(t, st2, oldSnap.ID, locs, bal, "after-reopen-1")

	// The committed business index must survive a checkpoint+WAL-reclaim
	// restart: old transactions are queryable and their business ids remain
	// idempotent keys.
	oldPr := plan.Pairs[10]
	oldRec, ok := st2.GetTxn(oldPr.TransferBiz)
	if !ok {
		t.Fatalf("committed txn %s missing after checkpoint reopen", oldPr.TransferBiz)
	}
	rr, err := st2.Transfer(context.Background(), oldPr.TransferBiz, oldPr.From, oldPr.To, oldPr.Quantity)
	if err != nil || !rr.Replayed || rr.Sequence != oldRec.Seq {
		t.Fatalf("cross-checkpoint retry: res=%+v err=%v oldSeq=%d", rr, err, oldRec.Seq)
	}
	if st2.CommittedCount() != st.CommittedCount() {
		t.Fatalf("committed count mismatch after reopen: %d vs %d", st2.CommittedCount(), st.CommittedCount())
	}

	// More writes + another compaction + another reopen.
	plan2 := workload.Generate(workload.Config{
		Seed: 777, Locations: nloc, InitialBal: bal, Pairs: 300, Prefix: "B-", QtyMax: 40,
	})
	if _, err := workload.RunPairs(context.Background(), plan2, 8, libOp{st: st2}, nil); err != nil {
		t.Fatal(err)
	}
	if err := st2.CompactNow(); err != nil {
		t.Fatal(err)
	}
	assertViewParity(t, st2, oldSnap.ID, locs, bal, "after-reopen-2-compact")
	if err := st2.Close(); err != nil {
		t.Fatal(err)
	}
	st3, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("reopen 2: %v", err)
	}
	defer st3.Close()
	assertViewParity(t, st3, oldSnap.ID, locs, bal, "after-reopen-3")

	// A brand-new reader snapshot is internally consistent and new business
	// can be processed.
	fresh, err := st3.OpenSnapshot("fresh-reader")
	if err != nil {
		t.Fatal(err)
	}
	full, _, err := st3.ExportSnapshot(fresh.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, l := range locs {
		p, _, err := st3.BalanceSnapshot(fresh.ID, l)
		if err != nil {
			t.Fatal(err)
		}
		if p != full[l] {
			t.Fatalf("fresh view full/point mismatch %s", l)
		}
	}
	if _, err := st3.Transfer(context.Background(), "NEW-AFTER-REOPEN", "L00000", "L00001", 5); err != nil {
		t.Fatalf("new write after reopen: %v", err)
	}
	b, _ := st3.BalanceAt(st3.LatestSeq(), "L00000")
	if b != bal-5 { // all prior pairs netted to seed
		t.Fatalf("new transfer effect wrong: L00000=%d want %d", b, bal-5)
	}
}

func assertViewParity(t *testing.T, st *store.Store, snapID uint64, locs []string, seedBal int64, phase string) {
	t.Helper()
	full, sn, err := st.ExportSnapshot(snapID)
	if err != nil {
		t.Fatalf("[%s] export snapshot %d: %v", phase, snapID, err)
	}
	for _, l := range locs {
		p, _, err := st.BalanceSnapshot(snapID, l)
		if err != nil {
			t.Fatalf("[%s] point %s: %v", phase, l, err)
		}
		if p != full[l] {
			t.Fatalf("[%s] full/point mismatch %s: full=%d point=%d seq=%d", phase, l, full[l], p, sn.Seq)
		}
		if p != seedBal {
			t.Fatalf("[%s] pinned old view drifted %s: got %d want seed %d", phase, l, p, seedBal)
		}
	}
}

func TestStoreReopenReplaysWALWithoutCheckpoint(t *testing.T) {
	dir := t.TempDir()
	cfg := testConfig(dir)
	cfg.CompactEvery = 0 // no compaction/checkpoint: recovery must come from WAL
	st, err := store.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	seedTestStore(t, st, []string{"A", "B", "C"}, 1000, "seed")
	if _, err := st.Transfer(context.Background(), "T-1", "A", "B", 10); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Reverse(context.Background(), "R-1", "T-1"); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Transfer(context.Background(), "T-2", "A", "C", 25); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	st2, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	if st2.CommittedCount() != 4 { // seed + T1 + R1 + T2
		t.Fatalf("committed after reopen = %d, want 4", st2.CommittedCount())
	}
	want := map[string]int64{"A": 975, "B": 1000, "C": 1025}
	got, err := st2.ExportAt(st2.LatestSeq())
	if err != nil {
		t.Fatal(err)
	}
	for l, w := range want {
		if got[l] != w {
			t.Fatalf("after reopen %s = %d want %d (full=%v)", l, got[l], w, got)
		}
	}
	// Idempotent retry across restart.
	r, err := st2.Transfer(context.Background(), "T-2", "A", "C", 25)
	if err != nil || !r.Replayed || r.Sequence != 4 {
		t.Fatalf("cross-restart retry: res=%+v err=%v", r, err)
	}
	if st2.CommittedCount() != 4 {
		t.Fatalf("retry after restart created a record: count=%d", st2.CommittedCount())
	}
	// New transaction after reopen works.
	if _, err := st2.Transfer(context.Background(), "T-3", "C", "A", 5); err != nil {
		t.Fatal(err)
	}
	if b, _ := st2.BalanceAt(st2.LatestSeq(), "A"); b != 980 {
		t.Fatalf("new txn after reopen A=%d want 980", b)
	}
}

// TestCompactionRotationDoesNotLoseWALTail is a regression test for the WAL
// segment numbering bug where the first Rotate reused seg-000000001.log's
// name (the initial segment had not advanced the counter), so ReclaimBefore
// unlinked a path still backing the active segment. Records written after the
// first compaction then vanished on reopen even though the checkpoint was
// older than them.
func TestCompactionRotationDoesNotLoseWALTail(t *testing.T) {
	dir := t.TempDir()
	cfg := testConfig(dir)
	cfg.CompactEvery = 0 // compaction only via explicit CompactNow
	st, err := store.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	seedTestStore(t, st, []string{"A", "B"}, 1_000_000, "seed")

	const before = 230
	for i := 0; i < before; i++ {
		if _, err := st.Transfer(context.Background(), fmt.Sprintf("PRE-%05d", i), "A", "B", 1); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.CompactNow(); err != nil {
		t.Fatalf("compact #1: %v", err)
	}
	const after = 30
	for i := 0; i < after; i++ {
		if _, err := st.Transfer(context.Background(), fmt.Sprintf("POST-%05d", i), "A", "B", 1); err != nil {
			t.Fatal(err)
		}
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	st2, err := store.Open(cfg)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer st2.Close()
	wantCount := uint64(1 + before + after)
	if st2.CommittedCount() != wantCount {
		t.Fatalf("committed after reopen = %d, want %d (post-compaction WAL tail lost)", st2.CommittedCount(), wantCount)
	}
	if rec, ok := st2.GetTxn("POST-00029"); !ok || rec.Seq == 0 {
		t.Fatalf("post-compaction txn POST-00029 missing after reopen: ok=%v", ok)
	}
	if b, _ := st2.BalanceAt(st2.LatestSeq(), "A"); b != 1_000_000-int64(before+after) {
		t.Fatalf("A=%d want %d", b, 1_000_000-(before+after))
	}
	if b, _ := st2.BalanceAt(st2.LatestSeq(), "B"); b != 1_000_000+int64(before+after) {
		t.Fatalf("B=%d want %d", b, 1_000_000+(before+after))
	}
}

// libOp adapts *store.Store to workload.Operator in tests.
type libOp struct{ st *store.Store }

func (o libOp) Transfer(ctx context.Context, biz, from, to string, qty int64) error {
	_, err := o.st.Transfer(ctx, biz, from, to, qty)
	return err
}
func (o libOp) Reverse(ctx context.Context, biz, ref string) error {
	_, err := o.st.Reverse(ctx, biz, ref)
	return err
}
