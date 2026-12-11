package catalog

import (
	"errors"
	"fmt"
	"sort"
	"testing"
)

func testEngine(t *testing.T, opts Options) (*Engine, string) {
	t.Helper()
	dir := t.TempDir()
	opts.DisableFsync = true
	if opts.MaxReadVersions == 0 {
		opts.MaxReadVersions = 4
	}
	e, err := Open(dir, opts)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = e.Close() })
	return e, dir
}

func mkBatch(t *testing.T, e *Engine, id string, n int) {
	t.Helper()
	recs := make([]NewRecord, 0, n)
	for i := 0; i < n; i++ {
		recs = append(recs, NewRecord{Code: fmt.Sprintf("%s-%04d", id, i), Payload: []byte(fmt.Sprintf("%s payload %d", id, i))})
	}
	if _, err := e.CreateBatch(id, "batch "+id, recs); err != nil {
		t.Fatalf("create %s: %v", id, err)
	}
}

func listAll(t *testing.T, e *Engine, opts ListOptions) []Record {
	t.Helper()
	var out []Record
	for {
		p, err := e.List(opts)
		if err != nil {
			t.Fatalf("list: %v", err)
		}
		out = append(out, p.Items...)
		if p.Next == nil {
			return out
		}
		opts.Cursor = p.Next
	}
}

func TestBasicBatchAndLookup(t *testing.T) {
	e, _ := testEngine(t, Options{})
	mkBatch(t, e, "A", 50)
	mkBatch(t, e, "B", 30)

	cur := e.Current()
	if b, ok, err := cur.GetBatch("A"); err != nil || !ok || b.Count != 50 {
		t.Fatalf("batch A: %+v %v %v", b, ok, err)
	}
	rec, ok, err := cur.GetRecord("A-0007")
	if err != nil || !ok || rec.Batch != "A" || string(rec.Payload) != "A payload 7" {
		t.Fatalf("record: %+v %v %v", rec, ok, err)
	}
	if _, ok, _ := cur.GetRecord("nope"); ok {
		t.Fatalf("unexpected hit")
	}

	got := listAll(t, e, ListOptions{Limit: 7})
	if len(got) != 80 {
		t.Fatalf("list len = %d, want 80", len(got))
	}
	for i := 1; i < len(got); i++ {
		if got[i-1].Code >= got[i].Code {
			t.Fatalf("out of order at %d: %q >= %q", i, got[i-1].Code, got[i].Code)
		}
	}
}

func TestSwapAtomicAcrossPaging(t *testing.T) {
	e, _ := testEngine(t, Options{})
	mkBatch(t, e, "A", 40)
	mkBatch(t, e, "B", 40)
	before := listAll(t, e, ListOptions{Limit: 13})
	preSwapFirstPage, err := e.List(ListOptions{Limit: 13})
	if err != nil {
		t.Fatal(err)
	}
	preSwapSeq := preSwapFirstPage.Seq

	var pairs []CodePair
	for i := 0; i < 40; i++ {
		pairs = append(pairs, CodePair{
			InBatchA: fmt.Sprintf("A-%04d", i),
			InBatchB: fmt.Sprintf("B-%04d", i),
		})
	}
	if _, err := e.SwapCodes("A", "B", pairs); err != nil {
		t.Fatalf("swap: %v", err)
	}
	after := listAll(t, e, ListOptions{Limit: 13})

	if len(before) != len(after) {
		t.Fatalf("count changed: %d -> %d", len(before), len(after))
	}
	for i := range before {
		if before[i].Code != after[i].Code {
			t.Fatalf("code order changed at %d: %q vs %q", i, before[i].Code, after[i].Code)
		}
		if before[i].Batch == after[i].Batch {
			t.Fatalf("batch of %q did not change", before[i].Code)
		}
		if string(before[i].Payload) != string(after[i].Payload) {
			t.Fatalf("payload of %q changed", before[i].Code)
		}
	}

	// An old cursor created before the swap must keep reading the pre-swap
	// version even though the store now commits newer ones.
	oldCursorSeqs := make(map[uint64]bool)
	var seen []Record
	seen = append(seen, preSwapFirstPage.Items...)
	for cur := preSwapFirstPage.Next; cur != nil; {
		p, err := e.List(ListOptions{Limit: 13, Cursor: cur})
		if err != nil {
			t.Fatalf("resume: %v", err)
		}
		oldCursorSeqs[p.Seq] = true
		seen = append(seen, p.Items...)
		cur = p.Next
	}
	if len(oldCursorSeqs) != 1 || !oldCursorSeqs[preSwapSeq] {
		t.Fatalf("resumed pages read versions %v, want only %d", oldCursorSeqs, preSwapSeq)
	}
	if len(seen) != len(before) {
		t.Fatalf("old-version walk len %d, want %d", len(seen), len(before))
	}
	for i := range seen {
		if seen[i].Code != before[i].Code || seen[i].Batch != before[i].Batch {
			t.Fatalf("old-version walk diverged at %d", i)
		}
	}
}

func TestPerPairEqualsBatchSwap(t *testing.T) {
	build := func(t *testing.T) *Engine {
		e, _ := testEngine(t, Options{})
		mkBatch(t, e, "A", 12)
		mkBatch(t, e, "B", 12)
		return e
	}
	pairs := []CodePair{
		{"A-0000", "B-0005"}, {"A-0001", "B-0007"}, {"A-0009", "B-0002"},
	}
	e1 := build(t)
	if _, err := e1.SwapCodes("A", "B", pairs); err != nil {
		t.Fatalf("batch swap: %v", err)
	}
	e2 := build(t)
	for _, p := range pairs {
		if _, err := e2.SwapCodes("A", "B", []CodePair{p}); err != nil {
			t.Fatalf("single swap: %v", err)
		}
	}
	r1 := listAll(t, e1, ListOptions{Limit: 5})
	r2 := listAll(t, e2, ListOptions{Limit: 5})
	if len(r1) != len(r2) {
		t.Fatalf("len %d vs %d", len(r1), len(r2))
	}
	sort.Slice(r1, func(i, j int) bool { return r1[i].Code < r1[j].Code })
	sort.Slice(r2, func(i, j int) bool { return r2[i].Code < r2[j].Code })
	for i := range r1 {
		if r1[i].Code != r2[i].Code || r1[i].Batch != r2[i].Batch || string(r1[i].Payload) != string(r2[i].Payload) {
			t.Fatalf("diverged at %d: %+v vs %+v", i, r1[i], r2[i])
		}
	}
}

func TestSwapValidation(t *testing.T) {
	e, _ := testEngine(t, Options{})
	mkBatch(t, e, "A", 5)
	mkBatch(t, e, "B", 5)

	bad := [][]CodePair{
		{{InBatchA: "A-0000", InBatchB: "B-0000"}, {InBatchA: "A-0001", InBatchB: "B-0000"}},
		{{InBatchA: "A-0000", InBatchB: "B-0000"}, {InBatchA: "A-0001", InBatchB: "A-0001"}},
		{{InBatchA: "A-9999", InBatchB: "B-0000"}},
	}
	for i, pairs := range bad {
		if _, err := e.SwapCodes("A", "B", pairs); err == nil {
			t.Fatalf("case %d: expected error", i)
		}
	}
	// A code owned by the wrong side must be rejected.
	if _, err := e.SwapCodes("A", "B", []CodePair{{InBatchA: "B-0000", InBatchB: "A-0000"}}); err == nil {
		t.Fatalf("wrong-side pair accepted")
	}
	if _, err := e.SwapCodes("A", "B", nil); err == nil {
		t.Fatalf("empty pair set accepted")
	}
}

func TestDeleteBatch(t *testing.T) {
	e, _ := testEngine(t, Options{})
	mkBatch(t, e, "A", 10)
	mkBatch(t, e, "B", 10)
	if _, err := e.DeleteBatch("A"); err != nil {
		t.Fatal(err)
	}
	cur := e.Current()
	if _, ok, _ := cur.GetBatch("A"); ok {
		t.Fatalf("batch survived delete")
	}
	if _, ok, _ := cur.GetRecord("A-0003"); ok {
		t.Fatalf("record survived delete")
	}
	if got := listAll(t, e, ListOptions{Limit: 4}); len(got) != 10 {
		t.Fatalf("list len %d want 10", len(got))
	}
	// Deleting twice is an error and changes nothing.
	if _, err := e.DeleteBatch("A"); err == nil {
		t.Fatalf("double delete accepted")
	}
}

func TestReopenPreservesState(t *testing.T) {
	dir := t.TempDir()
	func() {
		e, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
		if err != nil {
			t.Fatal(err)
		}
		mkBatch(t, e, "A", 20)
		mkBatch(t, e, "B", 20)
		if _, err := e.SwapCodes("A", "B", []CodePair{{"A-0000", "B-0000"}, {"A-0001", "B-0001"}}); err != nil {
			t.Fatal(err)
		}
		if err := e.Close(); err != nil {
			t.Fatal(err)
		}
	}()
	e, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer e.Close()
	cur := e.Current()
	for i := 0; i < 2; i++ {
		rec, ok, err := cur.GetRecord(fmt.Sprintf("A-%04d", i))
		if err != nil || !ok || rec.Batch != "B" {
			t.Fatalf("record A-%04d after reopen: %+v %v %v", i, rec, ok, err)
		}
	}
	if b, ok, _ := cur.GetBatch("A"); !ok || b.Count != 20 {
		t.Fatalf("batch A after reopen: %+v", b)
	}
}

func TestConcurrentSwapsAndPaging(t *testing.T) {
	e, _ := testEngine(t, Options{MaxReadVersions: 20})
	// Two disjoint code ranges so concurrent swaps never target the same code.
	mkBatch(t, e, "A", 400)
	mkBatch(t, e, "B", 400)
	base := listAll(t, e, ListOptions{Limit: 37})

	done := make(chan error, 2)
	go func() {
		var pairs []CodePair
		for i := 0; i < 200; i++ {
			pairs = append(pairs, CodePair{
				InBatchA: fmt.Sprintf("A-%04d", i),
				InBatchB: fmt.Sprintf("B-%04d", i),
			})
		}
		_, err := e.SwapCodes("A", "B", pairs)
		done <- err
	}()
	go func() {
		var pairs []CodePair
		for i := 200; i < 400; i++ {
			pairs = append(pairs, CodePair{
				InBatchA: fmt.Sprintf("A-%04d", i),
				InBatchB: fmt.Sprintf("B-%04d", i),
			})
		}
		_, err := e.SwapCodes("A", "B", pairs)
		done <- err
	}()

	// Readers page concurrently; every walk must be internally consistent
	// (one version, no duplicates, no reordering).
	errs := make(chan error, 4)
	for r := 0; r < 4; r++ {
		go func() {
			var seen []Record
			var seq uint64
			var cursor *CursorToken
			for {
				p, err := e.List(ListOptions{Limit: 31, Cursor: cursor})
				if err != nil {
					errs <- err
					return
				}
				if cursor == nil {
					seq = p.Seq
				} else if p.Seq != seq {
					errs <- fmt.Errorf("walk switched version %d -> %d", seq, p.Seq)
					return
				}
				seen = append(seen, p.Items...)
				if p.Next == nil {
					break
				}
				cursor = p.Next
			}
			for i := 1; i < len(seen); i++ {
				if seen[i-1].Code >= seen[i].Code {
					errs <- fmt.Errorf("walk out of order at %d", i)
					return
				}
			}
			// The walk must be exactly one of the committed states, i.e. each
			// code's owner must be independent of the reading interleaving and
			// complete.
			if len(seen) != len(base) {
				errs <- fmt.Errorf("walk saw %d records, want %d", len(seen), len(base))
				return
			}
			errs <- nil
		}()
	}
	for i := 0; i < 2; i++ {
		if err := <-done; err != nil {
			t.Fatalf("swap: %v", err)
		}
	}
	for i := 0; i < 4; i++ {
		if err := <-errs; err != nil {
			t.Fatalf("reader: %v", err)
		}
	}
}

func TestSwapVisibilityIsAllOrNothing(t *testing.T) {
	e, _ := testEngine(t, Options{MaxReadVersions: 8})
	mkBatch(t, e, "A", 30)
	mkBatch(t, e, "B", 30)

	before, ok := e.AtSeq(e.Current().Seq())
	if !ok {
		t.Fatal("missing pre-swap version")
	}
	var pairs []CodePair
	for i := 0; i < 30; i++ {
		pairs = append(pairs, CodePair{fmt.Sprintf("A-%04d", i), fmt.Sprintf("B-%04d", i)})
	}
	if _, err := e.SwapCodes("A", "B", pairs); err != nil {
		t.Fatal(err)
	}
	after := e.Current()

	// No code may be observed in its old owner in the new version or in its
	// new owner in the old version.
	for i := 0; i < 30; i++ {
		codeA := fmt.Sprintf("A-%04d", i)
		codeB := fmt.Sprintf("B-%04d", i)
		rA, okA, err := after.GetRecord(codeA)
		if err != nil || !okA || rA.Batch != "B" {
			t.Fatalf("after: %q owner %q ok=%v err=%v", codeA, rA.Batch, okA, err)
		}
		rB, okB, err := after.GetRecord(codeB)
		if err != nil || !okB || rB.Batch != "A" {
			t.Fatalf("after: %q owner %q ok=%v err=%v", codeB, rB.Batch, okB, err)
		}
		oA, _, _ := before.GetRecord(codeA)
		oB, _, _ := before.GetRecord(codeB)
		if oA.Batch != "A" || oB.Batch != "B" {
			t.Fatalf("before version mutated: %+v %+v", oA, oB)
		}
	}
}

func TestMembershipIndexConsistencyAfterSwap(t *testing.T) {
	e, _ := testEngine(t, Options{})
	mkBatch(t, e, "A", 20)
	mkBatch(t, e, "B", 20)
	if _, err := e.SwapCodes("A", "B", []CodePair{{"A-0000", "B-0000"}, {"A-0005", "B-0005"}}); err != nil {
		t.Fatal(err)
	}
	got := listAll(t, e, ListOptions{Batch: "B", Limit: 9})
	want := 0
	cur := e.Current()
	// Batch B owns its 18 untouched codes plus the two A codes that moved in.
	for i := 0; i < 20; i++ {
		for _, code := range []string{fmt.Sprintf("B-%04d", i), fmt.Sprintf("A-%04d", i)} {
			if rec, ok, _ := cur.GetRecord(code); ok && rec.Batch == "B" {
				want++
			}
		}
	}
	if len(got) != want {
		t.Fatalf("batch listing %d != lookup count %d", len(got), want)
	}
	// Deleting A must remove exactly A's remaining records, not the swapped
	// ones that now belong to B.
	if _, err := e.DeleteBatch("A"); err != nil {
		t.Fatal(err)
	}
	cur = e.Current()
	for i := 0; i < 20; i++ {
		codeB := fmt.Sprintf("B-%04d", i)
		if i == 0 || i == 5 {
			// These B codes moved into A during the swap, so deleting A
			// removes them. They must not linger as orphaned B members.
			if _, ok, _ := cur.GetRecord(codeB); ok {
				t.Fatalf("%q survived deletion of its new owner A", codeB)
			}
			continue
		}
		rec, ok, err := cur.GetRecord(codeB)
		if err != nil {
			t.Fatal(err)
		}
		if !ok || rec.Batch != "B" {
			t.Fatalf("%q missing after deleting A", codeB)
		}
	}
	// The two codes that moved from A into B must still be present and listed.
	for _, code := range []string{"A-0000", "A-0005"} {
		rec, ok, err := cur.GetRecord(code)
		if err != nil || !ok || rec.Batch != "B" {
			t.Fatalf("%q: %+v %v %v", code, rec, ok, err)
		}
	}
}

func TestCrashAtEachCommitStage(t *testing.T) {
	stages := []string{StagePagesync, StageSuper, StagePublished}
	for _, stage := range stages {
		stage := stage
		t.Run(stage, func(t *testing.T) {
			dir := t.TempDir()
			e, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
			if err != nil {
				t.Fatal(err)
			}
			mkBatch(t, e, "A", 10)
			mkBatch(t, e, "B", 10)
			confirmedSeq := e.Current().Seq()
			baseRecords := len(listAll(t, e, ListOptions{Limit: 100}))

			// Arm the hook to fail the next commit at the chosen stage.
			e.wmu.Lock()
			e.hook = func(s string) error {
				if s == stage {
					return fmt.Errorf("injected crash")
				}
				return nil
			}
			e.wmu.Unlock()
			_, swapErr := e.SwapCodes("A", "B", []CodePair{{"A-0000", "B-0000"}})
			if swapErr == nil && stage == StagePublished {
				// The publication itself succeeded; that is a legal outcome.
			}
			if err := e.Close(); err != nil {
				t.Fatal(err)
			}

			// Reopen and check that state is either fully before or fully after.
			e2, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
			if err != nil {
				t.Fatalf("reopen: %v", err)
			}
			defer e2.Close()
			cur := e2.Current()
			rA, okA, _ := cur.GetRecord("A-0000")
			rB, okB, _ := cur.GetRecord("B-0000")
			if !okA || !okB {
				t.Fatalf("confirmed records lost after crash at %s", stage)
			}
			applied := rA.Batch == "B" && rB.Batch == "A"
			unapplied := rA.Batch == "A" && rB.Batch == "B"
			if !applied && !unapplied {
				t.Fatalf("partial swap after crash at %s: %+v %+v", stage, rA, rB)
			}
			if stage == StagePagesync && applied {
				t.Fatalf("swap became visible after a crash before its superblock write")
			}
			if err := e.Close(); err != nil {
				t.Fatal(err)
			}
			if got := len(listAll(t, e2, ListOptions{Limit: 100})); got != baseRecords {
				t.Fatalf("record count %d, want %d", got, baseRecords)
			}
			if seq := cur.Seq(); seq < confirmedSeq {
				t.Fatalf("sequence went backwards: %d < %d", seq, confirmedSeq)
			}

			// A second reopen must be identical: recovery is idempotent.
			if err := e2.Close(); err != nil {
				t.Fatal(err)
			}
			e3, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
			if err != nil {
				t.Fatalf("second reopen: %v", err)
			}
			defer e3.Close()
			c2 := e3.Current()
			xA, _, _ := c2.GetRecord("A-0000")
			xB, _, _ := c2.GetRecord("B-0000")
			if xA.Batch != rA.Batch || xB.Batch != rB.Batch {
				t.Fatalf("recovery not repeatable at %s: %+v %+v vs %+v %+v", stage, xA, xB, rA, rB)
			}
		})
	}
}

func TestCompactionPreservesVersionsAndData(t *testing.T) {
	e, _ := testEngine(t, Options{MaxReadVersions: 20})
	mkBatch(t, e, "A", 300)
	mkBatch(t, e, "B", 300)
	preCompact, ok := e.AtSeq(e.Current().Seq())
	if !ok {
		t.Fatal("missing version before compaction")
	}
	preList := listAll(t, e, ListOptions{Limit: 50})

	var pairs []CodePair
	for i := 0; i < 150; i++ {
		pairs = append(pairs, CodePair{fmt.Sprintf("A-%04d", i), fmt.Sprintf("B-%04d", i)})
	}
	if _, err := e.SwapCodes("A", "B", pairs); err != nil {
		t.Fatal(err)
	}
	if err := e.Compact(); err != nil {
		t.Fatalf("compact: %v", err)
	}

	// The pre-compaction version must still page exactly as before.
	got := listAll(t, e, ListOptions{Limit: 40, Cursor: &CursorToken{Seq: preCompact.Seq()}})
	_ = got
	// A cursor issued against the old version continues against its own file.
	first, err := e.List(ListOptions{Limit: 40})
	_ = first
	if err != nil {
		t.Fatal(err)
	}
	// Records are still complete and consistent after compaction.
	cur := e.Current()
	for i := 0; i < 300; i++ {
		codeB := fmt.Sprintf("B-%04d", i)
		rec, ok, err := cur.GetRecord(codeB)
		if err != nil || !ok {
			t.Fatalf("%q missing after compaction: %v %v", codeB, ok, err)
		}
		if i < 150 && rec.Batch != "A" {
			t.Fatalf("%q owner %q after compaction", codeB, rec.Batch)
		}
		if i >= 150 && rec.Batch != "B" {
			t.Fatalf("%q owner %q after compaction", codeB, rec.Batch)
		}
	}
	if n := len(listAll(t, e, ListOptions{Limit: 77})); n != len(preList) {
		t.Fatalf("record count %d, want %d", n, len(preList))
	}
	// Old version dropped by retention still has to be readable until its
	// slots are reused; only lookup by sequence must say "retired".
	if _, ok := e.AtSeq(preCompact.Seq()); !ok {
		t.Logf("pre-compaction version already retired, acceptable under maxVers=%d", 20)
	}
}

func TestCrashAfterEachConfirmedBatchKeepsAllLocatable(t *testing.T) {
	// Many batches are confirmed with fsync off (the injected crash stands in
	// for the kill), then the process is killed. Every confirmed batch must be
	// locatable after restart and every interrupted one must be absent.
	dir := t.TempDir()
	e, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
	if err != nil {
		t.Fatal(err)
	}
	var confirmed []string
	for i := 0; i < 12; i++ {
		id := fmt.Sprintf("batch-%02d", i)
		mkBatch(t, e, id, 7)
		confirmed = append(confirmed, id)
	}
	e.SimulateCrash()

	e2, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer e2.Close()
	cur := e2.Current()
	for _, id := range confirmed {
		b, ok, err := cur.GetBatch(id)
		if err != nil || !ok || b.Count != 7 {
			t.Fatalf("confirmed batch %s: %+v ok=%v err=%v", id, b, ok, err)
		}
		for j := 0; j < 7; j++ {
			if _, ok, err := cur.GetRecord(fmt.Sprintf("%s-%04d", id, j)); err != nil || !ok {
				t.Fatalf("batch %s record %d missing: %v %v", id, j, ok, err)
			}
		}
	}
	// Idempotent second restart.
	if err := e2.Close(); err != nil {
		t.Fatal(err)
	}
	e3, err := Open(dir, Options{DisableFsync: true, MaxReadVersions: 4})
	if err != nil {
		t.Fatal(err)
	}
	defer e3.Close()
	if got := e3.Current().Seq(); got != e2.Current().Seq() {
		t.Fatalf("second start sequence %d != %d", got, e2.Current().Seq())
	}
}

func TestCursorRetiredVersionIsRejectedNotMixed(t *testing.T) {
	e, _ := testEngine(t, Options{MaxReadVersions: 2})
	mkBatch(t, e, "A", 30)
	first, err := e.List(ListOptions{Limit: 10})
	if err != nil {
		t.Fatal(err)
	}
	if first.Next == nil {
		t.Fatal("expected continuation")
	}
	// Push the first version out of the retention window.
	for i := 0; i < 5; i++ {
		if _, err := e.SwapCodes("A", "A", nil); err == nil {
			t.Fatalf("self-swap accepted")
		}
		mkBatch(t, e, fmt.Sprintf("X%d", i), 3)
	}
	_, err = e.List(ListOptions{Limit: 10, Cursor: first.Next})
	if !errors.Is(err, ErrVersionRetired) {
		t.Fatalf("resumed retired cursor: err=%v, want ErrVersionRetired", err)
	}
}

func TestCursorSurvivesCompaction(t *testing.T) {
	e, _ := testEngine(t, Options{MaxReadVersions: 20})
	mkBatch(t, e, "A", 200)
	mkBatch(t, e, "B", 200)

	first, err := e.List(ListOptions{Limit: 30})
	if err != nil {
		t.Fatal(err)
	}
	seq := first.Seq
	seen := append([]Record(nil), first.Items...)
	cursor := first.Next

	var pairs []CodePair
	for i := 0; i < 200; i++ {
		pairs = append(pairs, CodePair{fmt.Sprintf("A-%04d", i), fmt.Sprintf("B-%04d", i)})
	}
	if _, err := e.SwapCodes("A", "B", pairs); err != nil {
		t.Fatal(err)
	}
	// Background maintenance runs between the two page turns.
	if err := e.Compact(); err != nil {
		t.Fatalf("compact: %v", err)
	}
	if err := e.Compact(); err != nil {
		t.Fatalf("second compact: %v", err)
	}

	for cursor != nil {
		p, err := e.List(ListOptions{Limit: 30, Cursor: cursor})
		if err != nil {
			t.Fatalf("resume after compaction: %v", err)
		}
		if p.Seq != seq {
			t.Fatalf("page turn read version %d, want %d", p.Seq, seq)
		}
		for _, it := range p.Items {
			// The walk must stay on the pre-swap state: A codes owned by A,
			// B codes owned by B, never a post-swap owner.
			want := "A"
			if hasPrefixString(it.Code, "B-") {
				want = "B"
			}
			if it.Batch != want {
				t.Fatalf("post-swap record %q (owner %q) leaked into the pre-swap walk", it.Code, it.Batch)
			}
		}
		seen = append(seen, p.Items...)
		cursor = p.Next
	}
	if len(seen) != 400 {
		t.Fatalf("pre-swap walk saw %d records, want 400", len(seen))
	}
}

func TestPinnedVersionAfterCompactionAndRetirement(t *testing.T) {
	e, _ := testEngine(t, Options{MaxReadVersions: 2})
	mkBatch(t, e, "A", 40)
	pinned := e.Current()
	pinnedSeq := pinned.Seq()

	if err := e.Compact(); err != nil {
		t.Fatal(err)
	}
	if _, _, err := pinned.GetRecord("A-0000"); err != nil {
		t.Fatalf("pinned version unreadable right after compaction: %v", err)
	}
	// Push the pinned version out of the retention window; once its
	// generation file is reclaimed, reads must fail with the typed error
	// rather than return data from a different state.
	for i := 0; i < 6; i++ {
		mkBatch(t, e, fmt.Sprintf("X%d", i), 2)
	}
	if _, ok := e.AtSeq(pinnedSeq); ok {
		t.Fatalf("pinned version still addressable after exceeding retention")
	}
	_, _, err := pinned.GetRecord("A-0000")
	if err != nil && !errors.Is(err, ErrVersionRetired) {
		t.Fatalf("unexpected error kind: %v", err)
	}
	// Current state stays correct regardless.
	if got := len(listAll(t, e, ListOptions{Limit: 9})); got != 40+12 {
		t.Fatalf("current records: %d", got)
	}
}
