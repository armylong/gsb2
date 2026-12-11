package checklist

import (
	"context"
	"errors"
	"testing"
)

const testStation = "AST"
const testDate = "2026-12-11"

func seedRange(t *testing.T, s *Store, group, reqID string, from, to int64, focus *Focus) {
	t.Helper()
	r := FrameRange{Station: testStation, Date: testDate, From: from, To: to}
	_, err := s.AddFrames(context.Background(), AddRequest{
		Group: group, RequestID: reqID, Range: &r, RangeFocus: focus,
	})
	if err != nil {
		t.Fatalf("seed range %d..%d: %v", from, to, err)
	}
}

func evidenceMap(rec *SignOffRecord) map[int64]KeyEvidence {
	m := make(map[int64]KeyEvidence, len(rec.Items))
	for _, e := range rec.Items {
		m[e.Key.Frame] = e
	}
	return m
}

// TestOverlapProvenanceOrderVoidThenCorrect checks the case where group A's
// range void commits first and group B's overlapping focus correction commits
// second. Each signed key must name the accurate winner per field.
func TestOverlapProvenanceOrderVoidThenCorrect(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, "", Options{DisableFsync: true, MaxVersions: 20})
	seedRange(t, s, "ingest", "add-1", 1, 120, &Focus{Score: 1, State: FocusSharp})
	if _, err := s.CreateVersion(); err != nil { // V-000001 at seq 1
		t.Fatal(err)
	}

	if _, err := s.VoidRange(ctx, VoidRangeRequest{
		Group: "day-A", RequestID: "void-A",
		Range:  FrameRange{Station: testStation, Date: testDate, From: 100, To: 110},
		Reason: "condensation-A",
	}); err != nil {
		t.Fatal(err) // seq 2
	}
	if _, err := s.CorrectFocus(ctx, CorrectFocusRequest{
		Group: "day-B", RequestID: "correct-B",
		Range:      &FrameRange{Station: testStation, Date: testDate, From: 105, To: 120},
		RangeFocus: &Focus{Score: 2, State: FocusCorrected},
	}); err != nil {
		t.Fatal(err) // seq 3
	}
	v, err := s.CreateVersion() // anchor seq 3
	if err != nil {
		t.Fatal(err)
	}
	rec, err := s.SignOff(ctx, SignOffRequest{
		Reviewer: "bai", RequestID: "so-overlap-1", VersionID: v.ID(),
		Start: &FrameKey{Station: testStation, Date: testDate, Frame: 100},
		Limit: 21, IncludeVoid: true,
	})
	if err != nil {
		t.Fatalf("signoff: %v", err)
	}
	if rec.ItemCount != 21 {
		t.Fatalf("signed %d items want 21", rec.ItemCount)
	}
	em := evidenceMap(rec)

	for f := int64(100); f <= 104; f++ {
		e := em[f]
		if e.Status != StatusVoid || e.StatusWinner.Group != "day-A" || e.StatusWinner.Seq != 2 {
			t.Fatalf("frame %d status proof wrong: %+v", f, e.StatusWinner)
		}
		if e.FocusWinner.Group != "ingest" || e.Focus.Score != 1 {
			t.Fatalf("frame %d focus should stay ingest: %+v", f, e.FocusWinner)
		}
	}
	for f := int64(105); f <= 110; f++ {
		e := em[f]
		if e.Status != StatusVoid || e.StatusWinner.Group != "day-A" {
			t.Fatalf("frame %d status winner must be A void: %+v", f, e.StatusWinner)
		}
		if e.FocusWinner.Group != "day-B" || e.FocusWinner.Seq != 3 || e.Focus.Score != 2 {
			t.Fatalf("frame %d focus winner must be B correct: %+v focus=%+v", f, e.FocusWinner, e.Focus)
		}
		if len(e.TouchChain) != 3 {
			t.Fatalf("frame %d touch chain len=%d want 3: %+v", f, len(e.TouchChain), e.TouchChain)
		}
		ops := []string{e.TouchChain[0].Op, e.TouchChain[1].Op, e.TouchChain[2].Op}
		if ops[0] != "add" || ops[1] != "void" || ops[2] != "correct" {
			t.Fatalf("frame %d chain ops %v", f, ops)
		}
	}
	for f := int64(111); f <= 120; f++ {
		e := em[f]
		if e.Status != StatusActive || e.FocusWinner.Group != "day-B" {
			t.Fatalf("frame %d should be active with B focus: %+v", f, e)
		}
	}
	wantGroups := []string{"day-A", "day-B", "ingest"}
	if len(rec.Groups) != 3 || rec.Groups[0] != wantGroups[0] || rec.Groups[1] != wantGroups[1] || rec.Groups[2] != wantGroups[2] {
		t.Fatalf("groups=%v want %v", rec.Groups, wantGroups)
	}
	ver, err := s.VerifySignOff(ctx, rec.ID)
	if err != nil || !ver.Matches {
		t.Fatalf("verify: %+v err=%v", ver, err)
	}

	// Default review page at the same version hides the revoked 100..110 and
	// pages the surviving 111..120 without overlap.
	p, err := v.Page(PageQuery{Start: &FrameKey{Station: testStation, Date: testDate, Frame: 100}, Limit: 100})
	if err != nil {
		t.Fatal(err)
	}
	if len(p.Items) != 10 {
		t.Fatalf("default page from 100 has %d items want 10", len(p.Items))
	}
	for i, it := range p.Items {
		if it.Key.Frame != int64(111+i) {
			t.Fatalf("page item %d frame %d want %d", i, it.Key.Frame, 111+i)
		}
	}
}

// TestOverlapProvenanceOrderCorrectThenVoid reverses the commit order: the
// later void wins the status field while the earlier correction wins focus.
func TestOverlapProvenanceOrderCorrectThenVoid(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, "", Options{DisableFsync: true})
	seedRange(t, s, "ingest", "add-1", 1, 120, &Focus{Score: 1, State: FocusSharp})

	if _, err := s.CorrectFocus(ctx, CorrectFocusRequest{
		Group: "day-B", RequestID: "correct-B",
		Range:      &FrameRange{Station: testStation, Date: testDate, From: 105, To: 120},
		RangeFocus: &Focus{Score: 2, State: FocusCorrected},
	}); err != nil {
		t.Fatal(err) // seq 2
	}
	if _, err := s.VoidRange(ctx, VoidRangeRequest{
		Group: "day-A", RequestID: "void-A",
		Range:  FrameRange{Station: testStation, Date: testDate, From: 100, To: 110},
		Reason: "condensation-A",
	}); err != nil {
		t.Fatal(err) // seq 3
	}
	v, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}
	rec, err := s.SignOff(ctx, SignOffRequest{
		Reviewer: "bai", RequestID: "so-overlap-2", VersionID: v.ID(),
		Start: &FrameKey{Station: testStation, Date: testDate, Frame: 105},
		Limit: 12, IncludeVoid: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	em := evidenceMap(rec)
	for f := int64(105); f <= 110; f++ {
		e := em[f]
		if e.Status != StatusVoid || e.StatusWinner.Group != "day-A" || e.StatusWinner.Seq != 3 {
			t.Fatalf("frame %d status winner wrong: %+v", f, e.StatusWinner)
		}
		if e.FocusWinner.Group != "day-B" || e.FocusWinner.Seq != 2 {
			t.Fatalf("frame %d focus winner wrong: %+v", f, e.FocusWinner)
		}
	}
	for f := int64(111); f <= 116; f++ {
		e := em[f]
		if e.Status != StatusActive || e.FocusWinner.Group != "day-B" {
			t.Fatalf("frame %d wrong: %+v", f, e)
		}
	}
}

// TestIdempotentRequests proves retries with the same RequestID do not apply
// twice and return the original sequence.
func TestIdempotentRequests(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, "", Options{DisableFsync: true})
	r := FrameRange{Station: testStation, Date: testDate, From: 1, To: 50}
	req := AddRequest{Group: "g", RequestID: "dup-add", Range: &r}
	r1, err := s.AddFrames(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	r2, err := s.AddFrames(ctx, req)
	if err != nil {
		t.Fatal(err)
	}
	if !r2.Replayed || r2.Seq != r1.Seq {
		t.Fatalf("duplicate add: %+v vs %+v", r2, r1)
	}
	v, _ := s.CreateVersion()
	all := pageAll(t, v, PageQuery{Limit: 100})
	if len(all) != 50 {
		t.Fatalf("after duplicate add count=%d want 50", len(all))
	}

	vr := VoidRangeRequest{Group: "night", RequestID: "dup-void", Range: FrameRange{Station: testStation, Date: testDate, From: 10, To: 20}}
	v1, err := s.VoidRange(ctx, vr)
	if err != nil {
		t.Fatal(err)
	}
	v2, err := s.VoidRange(ctx, vr)
	if err != nil {
		t.Fatal(err)
	}
	if !v2.Replayed || v2.Seq != v1.Seq {
		t.Fatalf("duplicate void: %+v vs %+v", v2, v1)
	}
	cur, _ := s.CreateVersion()
	voided := 0
	for f := int64(10); f <= 20; f++ {
		fr, err := s.Get(cur.ID(), FrameKey{Station: testStation, Date: testDate, Frame: f})
		if err != nil {
			t.Fatal(err)
		}
		if fr.Status != StatusVoid {
			voided++
		}
	}
	if voided != 0 {
		t.Fatalf("duplicate void changed state %d frames", voided)
	}
}

// TestCorrectMissingAtomic proves a correction naming a missing frame rejects
// the whole request and writes nothing.
func TestCorrectMissingAtomic(t *testing.T) {
	ctx := context.Background()
	s := openTestStore(t, "", Options{DisableFsync: true})
	seedRange(t, s, "g", "add", 1, 10, nil)
	before := s.Stats().DataSeq
	_, err := s.CorrectFocus(ctx, CorrectFocusRequest{
		Group: "g2", RequestID: "corr-missing",
		Items: []FocusItem{
			{Key: FrameKey{Station: testStation, Date: testDate, Frame: 3}, Focus: Focus{Score: 9, State: FocusCorrected}},
			{Key: FrameKey{Station: testStation, Date: testDate, Frame: 999}, Focus: Focus{Score: 9, State: FocusCorrected}},
		},
	})
	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("want ErrNotFound, got %v", err)
	}
	if s.Stats().DataSeq != before {
		t.Fatalf("failed correction advanced seq %d -> %d", before, s.Stats().DataSeq)
	}
	v, _ := s.CreateVersion()
	fr, err := s.Get(v.ID(), FrameKey{Station: testStation, Date: testDate, Frame: 3})
	if err != nil {
		t.Fatal(err)
	}
	if fr.Focus.State != FocusUnknown || fr.FocusWinner.Group != "" {
		t.Fatalf("atomic rejection leaked correction: %+v", fr.Focus)
	}
}
