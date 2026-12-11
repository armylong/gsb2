package checklist

import (
	"context"
	"errors"
	"os"
	"testing"
)

var errCrashInjected = errors.New("crash injected by test")

// appendTornFrame appends a half-written frame for a void transaction to the
// data WAL, emulating a power loss mid-append.
func appendTornVoidFrame(t *testing.T, dir string) {
	t.Helper()
	var cells []Cell
	for f := int64(10); f <= 50; f++ {
		cells = append(cells, Cell{
			Key: FrameKey{Station: testStation, Date: testDate, Frame: f}.Canonical(),
			Seq: 2, BornSeq: 1, Op: 'v', Flags: cellFlagVoid,
			Reason:    "torn condensation",
			StatusSeq: 2, StatusGrp: "night", StatusReq: "torn-void",
		})
	}
	txn := dataTxn{RequestID: "torn-void", Group: "night", Kind: 'v', Cells: cells}
	frame := encodeFrame(frameKindData, 2, encodeDataTxn(txn))
	path := dataWALPath(dir)
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(frame[:len(frame)/2]); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestTornTailVoidIsAllOrNothing(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true})
	seedRange(t, s, "ingest", "add-1", 1, 60, &Focus{Score: 1, State: FocusSharp})
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	appendTornVoidFrame(t, dir)

	s2, err := Open(dir, Options{DisableFsync: true})
	if err != nil {
		t.Fatalf("reopen after torn tail: %v", err)
	}
	defer func() { _ = s2.Close() }()

	rep := s2.RecoveryReport()
	if len(rep.DataBoundaries) != 1 || !rep.DataBoundaries[0].Repaired {
		t.Fatalf("expected repaired data boundary, got %+v", rep.DataBoundaries)
	}
	if rep.DataBoundaries[0].LostBytes <= 0 {
		t.Fatalf("expected lost bytes reported: %+v", rep.DataBoundaries[0])
	}
	v, err := s2.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	all := pageAll(t, v, PageQuery{Limit: 64})
	if len(all) != 60 {
		t.Fatalf("recovered frames=%d want 60 (torn void must not apply)", len(all))
	}
	for f := int64(10); f <= 50; f++ {
		fr, err := s2.Get(v.ID(), FrameKey{Station: testStation, Date: testDate, Frame: f})
		if err != nil {
			t.Fatalf("frame %d missing: %v", f, err)
		}
		if fr.Status != StatusActive {
			t.Fatalf("torn void partially applied at frame %d: %s", f, fr.Status)
		}
	}
	// A new commit after recovery works and stays consistent.
	if _, err := s2.VoidRange(ctx, VoidRangeRequest{
		Group: "night", RequestID: "good-void",
		Range:  FrameRange{Station: testStation, Date: testDate, From: 10, To: 20},
		Reason: "real",
	}); err != nil {
		t.Fatal(err)
	}
	cur, _ := s2.CreateVersion()
	for f := int64(10); f <= 20; f++ {
		fr, err := s2.Get(cur.ID(), FrameKey{Station: testStation, Date: testDate, Frame: f})
		if err != nil || fr.Status != StatusVoid {
			t.Fatalf("post-recovery void frame %d: %+v err=%v", f, fr, err)
		}
	}
}

// TestCorruptMiddleReportsExactBoundary verifies requirement 3's "point at
// where trusted records were lost": a bad frame in the middle truncates the
// log at the previous good frame, the report names the offset, and versions
// anchored past the boundary are marked invalid.
func TestCorruptMiddleReportsExactBoundary(t *testing.T) {
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true})
	seedRange(t, s, "ingest", "add-1", 1, 10, nil)
	seedRange(t, s, "ingest", "add-2", 11, 20, nil)
	v, err := s.CreateVersion() // anchor seq 2
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	walPath := dataWALPath(dir)
	f, err := os.Open(walPath)
	if err != nil {
		t.Fatal(err)
	}
	fr1, err := readFrameAt(f, 0)
	if err != nil {
		t.Fatal(err)
	}
	fr2, err := readFrameAt(f, fr1.end)
	if err != nil {
		t.Fatal(err)
	}
	f.Close()

	raw, err := os.ReadFile(walPath)
	if err != nil {
		t.Fatal(err)
	}
	// Corrupt a payload byte of the second frame.
	raw[fr2.offset+frameHeaderLen+4] ^= 0xff
	if err := os.WriteFile(walPath, raw, 0o644); err != nil {
		t.Fatal(err)
	}

	s2, err := Open(dir, Options{DisableFsync: true})
	if err != nil {
		t.Fatalf("open with corrupt suffix should still recover prefix: %v", err)
	}
	defer func() { _ = s2.Close() }()
	rep := s2.RecoveryReport()
	if len(rep.DataBoundaries) != 1 {
		t.Fatalf("boundaries=%+v", rep.DataBoundaries)
	}
	b := rep.DataBoundaries[0]
	if b.BadOffset != fr2.offset {
		t.Fatalf("BadOffset=%d want %d", b.BadOffset, fr2.offset)
	}
	if b.GoodOffset != fr1.end || !b.Repaired {
		t.Fatalf("boundary good=%d repaired=%v want good=%d repaired=true", b.GoodOffset, b.Repaired, fr1.end)
	}
	if len(rep.InvalidVersions) != 1 || rep.InvalidVersions[0] != v.ID() {
		t.Fatalf("invalid versions=%v want [%s]", rep.InvalidVersions, v.ID())
	}
	info := s2.ListVersions()
	var found *VersionInfo
	for i := range info {
		if info[i].ID == v.ID() {
			found = &info[i]
		}
	}
	if found == nil || found.State != VersionInvalid || found.Reason == "" {
		t.Fatalf("version not explicitly invalid: %+v", found)
	}
	if _, err := s2.Page(PageQuery{VersionID: v.ID(), Limit: 1}); !errors.Is(err, ErrVersionInvalid) {
		t.Fatalf("page gapped version: %v", err)
	}
	cur, err := s2.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s2.Get(cur.ID(), FrameKey{Station: testStation, Date: testDate, Frame: 15}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("frames from lost frame should be absent, got %v", err)
	}
	if fr, err := s2.Get(cur.ID(), FrameKey{Station: testStation, Date: testDate, Frame: 5}); err != nil || fr.Key.Frame != 5 {
		t.Fatalf("trusted prefix frame 5 missing: %+v err=%v", fr, err)
	}
}

// TestRecoveryInterruptedTwice ensures a recovery that is aborted (here via the
// recovery hook returning an error) leaves the directory in a state where the
// next recovery reaches the same result as a single clean recovery.
func TestRecoveryInterruptedTwice(t *testing.T) {
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{DisableFsync: true})
	seedRange(t, s, "ingest", "add-1", 1, 40, nil)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	appendTornVoidFrame(t, dir)

	// First recovery aborts at the recovery milestone (after repair work).
	_, err := Open(dir, Options{DisableFsync: true, CrashHook: func(stage string) error {
		if stage == StageRecovery {
			return errCrashInjected
		}
		return nil
	}})
	if !errors.Is(err, errCrashInjected) {
		t.Fatalf("first open err=%v want injected crash", err)
	}

	// Second recovery runs to completion.
	s2, err := Open(dir, Options{DisableFsync: true})
	if err != nil {
		t.Fatalf("second recovery: %v", err)
	}
	defer func() { _ = s2.Close() }()
	v, _ := s2.CreateVersion()
	all := pageAll(t, v, PageQuery{Limit: 30})
	if len(all) != 40 {
		t.Fatalf("after double recovery frames=%d want 40", len(all))
	}
	for f := int64(10); f <= 40; f++ {
		fr, err := s2.Get(v.ID(), FrameKey{Station: testStation, Date: testDate, Frame: f})
		if err != nil || fr.Status != StatusActive {
			t.Fatalf("frame %d inconsistent after double recovery: %+v err=%v", f, fr, err)
		}
	}
}

// TestCrashAtCommitStagesReopen checks that killing/aborting around each commit
// milestone never leaves a half void: after reopen the disputed range is
// uniformly voided or uniformly active.
func TestCrashAtCommitStagesReopen(t *testing.T) {
	stages := []string{StageDataWritten, StageDataSynced, StageMemApplied, StageLedger}
	for _, stage := range stages {
		t.Run(stage, func(t *testing.T) {
			dir := t.TempDir()
			armed := false
			s, err := Open(dir, Options{DisableFsync: true, CrashHook: func(st string) error {
				if armed && st == stage {
					return errCrashInjected
				}
				return nil
			}})
			if err != nil {
				t.Fatal(err)
			}
			seedRange(t, s, "ingest", "add-1", 1, 100, nil)
			// Arm only for the crash-target void commit.
			armed = true
			_, _ = s.VoidRange(context.Background(), VoidRangeRequest{
				Group: "night", RequestID: "crash-void",
				Range: FrameRange{Station: testStation, Date: testDate, From: 30, To: 70},
			})
			s.SimulateCrash()

			s2, err := Open(dir, Options{DisableFsync: true})
			if err != nil {
				t.Fatalf("reopen: %v", err)
			}
			defer func() { _ = s2.Close() }()
			v, _ := s2.CreateVersion()
			voided, active := 0, 0
			for f := int64(30); f <= 70; f++ {
				fr, gerr := s2.Get(v.ID(), FrameKey{Station: testStation, Date: testDate, Frame: f})
				if gerr != nil {
					t.Fatalf("frame %d: %v", f, gerr)
				}
				if fr.Status == StatusVoid {
					voided++
				} else {
					active++
				}
			}
			if voided != 0 && voided != 41 {
				t.Fatalf("half void: %d voided, %d active in 30..70", voided, active)
			}
		})
	}
}

// TestDurableFSyncReopen exercises the real sync path with compaction and
// sign-offs across a close/reopen.
func TestDurableFSyncReopen(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	s := openTestStore(t, dir, Options{MaxVersions: 10}) // fsync enabled
	for b := 0; b < 5; b++ {
		var frames []FrameInput
		for f := int64(1); f <= 100; f++ {
			frames = append(frames, FrameInput{Key: FrameKey{Station: testStation, Date: testDate, Frame: int64(b*100) + f}})
		}
		if _, err := s.AddFrames(ctx, AddRequest{Group: "ingest", RequestID: "batch-" + itoaTest(b), Frames: frames}); err != nil {
			t.Fatal(err)
		}
	}
	v1, _ := s.CreateVersion()
	if _, err := s.VoidRange(ctx, VoidRangeRequest{
		Group: "night", RequestID: "void",
		Range: FrameRange{Station: testStation, Date: testDate, From: 200, To: 260},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Compact(ctx); err != nil {
		t.Fatal(err)
	}
	so, err := s.SignOff(ctx, SignOffRequest{Reviewer: "bai", RequestID: "so", VersionID: v1.ID(), Limit: 500})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s2 := openTestStore(t, dir, Options{MaxVersions: 10})
	metas := s2.ListSignOffs("", 0)
	if len(metas) != 1 || metas[0].ID != so.ID {
		t.Fatalf("signoffs after durable reopen: %+v", metas)
	}
	ver, err := s2.VerifySignOff(ctx, so.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("verify durable: %+v err=%v", ver, err)
	}
	cur, _ := s2.CreateVersion()
	n := 0
	for f := int64(1); f <= 500; f++ {
		fr, err := s2.Get(cur.ID(), FrameKey{Station: testStation, Date: testDate, Frame: f})
		if err != nil {
			t.Fatalf("frame %d: %v", f, err)
		}
		if f >= 200 && f <= 260 {
			if fr.Status != StatusVoid {
				t.Fatalf("frame %d not void after reopen", f)
			}
		} else if fr.Status != StatusActive {
			t.Fatalf("frame %d unexpectedly void", f)
		}
		n++
	}
	if n != 500 {
		t.Fatalf("count %d", n)
	}
}

func itoaTest(i int) string {
	return string(rune('a' + i))
}
