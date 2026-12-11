package relib

import (
	"errors"
	"fmt"
	"path/filepath"
	"testing"

	"relib/internal/codes"
	"relib/internal/wal"
)

func testStore(t *testing.T, opts ...Options) (*Store, string) {
	t.Helper()
	dir := t.TempDir()
	o := Options{SyncCommit: true}
	if len(opts) > 0 {
		o = opts[0]
	}
	s, _, err := Open(dir, o)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	return s, dir
}

func loc(book uint64, vol, page, slot uint32, kind byte) Location {
	return Location{BookID: book, VolumeID: vol, Page: page, Slot: slot, Kind: kind}
}

func commitOne(t *testing.T, s *Store, author uint64, revs ...Revision) uint64 {
	t.Helper()
	id, err := s.Begin(author)
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	for _, r := range revs {
		if err := s.Put(id, r); err != nil {
			t.Fatalf("put: %v", err)
		}
	}
	seq, err := s.Commit(id)
	if err != nil {
		t.Fatalf("commit: %v", err)
	}
	return seq
}

// Requirement 1: one confirmation updates several positions; overlapping
// revisions have an explainable order and an attributed cancellation.
func TestTransactionMultiKeyAndConflict(t *testing.T) {
	s, _ := testStore(t)
	defer s.Close()

	l1 := loc(1, 1, 10, 0, codes.KindText)
	l2 := loc(1, 1, 10, 1, codes.KindDamage)
	l3 := loc(1, 1, 11, 0, codes.KindText)

	seq1 := commitOne(t, s, 7,
		Revision{Loc: l1, Text: "修订A", Revision: 1},
		Revision{Loc: l2, Text: "缺损标记A", Revision: 1},
	)

	// Two repairers open overlapping work.
	txA, err := s.Begin(11)
	if err != nil {
		t.Fatal(err)
	}
	txB, err := s.Begin(12)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Put(txA, Revision{Loc: l1, Text: "修订A-2", Revision: 2}); err != nil {
		t.Fatal(err)
	}
	if err := s.Put(txB, Revision{Loc: l1, Text: "修订A-3", Revision: 3}); err != nil {
		t.Fatal(err)
	}
	// A non-overlapping key in B still commits.
	if err := s.Put(txB, Revision{Loc: l3, Text: "新页修订", Revision: 1}); err != nil {
		t.Fatal(err)
	}

	seqA, err := s.Commit(txA)
	if err != nil {
		t.Fatalf("A should win: %v", err)
	}
	if seqA <= seq1 {
		t.Fatalf("commit order not monotonic: %d <= %d", seqA, seq1)
	}
	_, err = s.Commit(txB)
	if !errors.Is(err, ErrConflict) {
		t.Fatalf("B must lose the overlap, got %v", err)
	}

	e, err := s.Get(l1)
	if err != nil {
		t.Fatal(err)
	}
	if e.Text != "修订A-2" || e.AuthorID != 11 {
		t.Fatalf("winner content wrong: %+v", e)
	}
	// B's non-conflicting key was never published because the whole txn lost.
	if _, err := s.Get(l3); !errors.Is(err, ErrNoSuchEntry) {
		t.Fatalf("atomicity violated, l3 visible after losing txn: %v", err)
	}
}

// Requirement 1: Abort leaves no trace and can be retried.
func TestAbortAndRetry(t *testing.T) {
	s, _ := testStore(t)
	defer s.Close()
	l := loc(1, 1, 1, 0, codes.KindDamage)

	id, err := s.Begin(3)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Put(id, Revision{Loc: l, Text: "半路取消"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Abort(id, "repairer-cancelled"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Get(l); !errors.Is(err, ErrNoSuchEntry) {
		t.Fatalf("aborted revision visible: %v", err)
	}
	// Same logical work can be retried in a fresh transaction.
	commitOne(t, s, 3, Revision{Loc: l, Text: "重新提交"})
	e, err := s.Get(l)
	if err != nil || e.Text != "重新提交" {
		t.Fatalf("retry failed: %v %+v", err, e)
	}
}

// Requirement 1: a revision can revoke (tombstone) a stale mark in the same
// confirmation as other edits.
func TestTombstoneRevocation(t *testing.T) {
	s, _ := testStore(t)
	defer s.Close()
	l := loc(2, 1, 5, 2, codes.KindDamage)
	commitOne(t, s, 1, Revision{Loc: l, Text: "旧缺损"})
	commitOne(t, s, 1, Revision{Loc: l, Delete: true, Note: "标记失效撤销"})
	e, err := s.Get(l)
	if err != nil {
		t.Fatalf("tombstone version must still be readable for history: %v", err)
	}
	if !e.Deleted {
		t.Fatalf("expected Deleted marker, got %+v", e)
	}
	if got, err := s.Range(l, l); err != nil || len(got) != 0 {
		t.Fatalf("range reads must hide revoked entries, got %d (err=%v)", len(got), err)
	}
}

// Requirement 2: a reader pinned at an old snapshot never sees later pending or
// committed content, and can jump book/volume with its bookmark.
func TestSnapshotIsolationAndJump(t *testing.T) {
	s, _ := testStore(t)
	defer s.Close()
	b1 := loc(1, 1, 1, 0, codes.KindText)
	b2 := loc(2, 3, 9, 4, codes.KindDamage)

	commitOne(t, s, 1, Revision{Loc: b1, Text: "v1"})
	snap, err := s.SaveSnapshot("读者甲", b2)
	if err != nil {
		t.Fatal(err)
	}
	r, err := s.OpenReader("读者甲")
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if r.Seq() != snap.Seq {
		t.Fatalf("reader seq %d != snapshot %d", r.Seq(), snap.Seq)
	}
	j := r.Jump()
	if j.BookID != 2 || j.VolumeID != 3 || j.Page != 9 || j.Slot != 4 || j.Kind != codes.KindDamage {
		t.Fatalf("bookmark lost: %+v", j)
	}

	// Committed after the snapshot must stay invisible to this reader.
	commitOne(t, s, 2, Revision{Loc: b1, Text: "v2"})
	e, err := r.Get(b1)
	if err != nil || e.Text != "v1" {
		t.Fatalf("snapshot reader saw new content: %v %+v", err, e)
	}
	eNow, err := s.Get(b1)
	if err != nil || eNow.Text != "v2" {
		t.Fatalf("freshest read wrong: %v %+v", err, eNow)
	}

	// A second, concurrent named reading view coexists.
	if _, err := s.SaveSnapshot("读者乙", b1); err != nil {
		t.Fatal(err)
	}
	if names := s.ListSnapshots(); len(names) != 2 {
		t.Fatalf("want 2 snapshots, got %d", len(names))
	}
}

// Requirement 2: range reads respect snapshot boundaries and don't leak
// uncommitted staged revisions.
func TestRangeDoesNotLeakPending(t *testing.T) {
	s, _ := testStore(t)
	defer s.Close()
	start := loc(1, 1, 10, 0, codes.KindText)
	end := loc(1, 1, 10, 9, codes.KindText)
	commitOne(t, s, 1,
		Revision{Loc: loc(1, 1, 10, 1, codes.KindText), Text: "a"},
		Revision{Loc: loc(1, 1, 10, 2, codes.KindText), Text: "b"},
	)
	tx, _ := s.Begin(9)
	if err := s.Put(tx, Revision{Loc: loc(1, 1, 10, 3, codes.KindText), Text: "pending"}); err != nil {
		t.Fatal(err)
	}
	got, err := s.Range(start, end)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("pending revision leaked into range: %d entries", len(got))
	}
}

// Requirement 3: recovery applies only committed txns, ignores aborted/dangling
// ones, and reports a clear trusted boundary.
func TestRecoveryCommittedOnly(t *testing.T) {
	dir := t.TempDir()
	s, rep, err := Open(dir, Options{SyncCommit: true})
	if err != nil {
		t.Fatal(err)
	}
	l := loc(1, 1, 1, 0, codes.KindText)
	commitOne(t, s, 1, Revision{Loc: l, Text: "已确认"})

	// Aborted txn.
	a, _ := s.Begin(2)
	if err := s.Put(a, Revision{Loc: loc(1, 1, 2, 0, codes.KindText), Text: "取消"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Abort(a, "cancel"); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Simulate a crash mid-transaction: durable Begin + Put frames with no
	// Commit frame. On reopen the dangling change must be discarded.
	walPath := filepath.Join(dir, "wal.log")
	ww, err := wal.Open(walPath)
	if err != nil {
		t.Fatal(err)
	}
	danglingKey := codes.UserKey{BookID: 1, VolumeID: 1, Page: 3, Slot: 0, Kind: codes.KindText}
	danglingVal := codes.EncodeValue(codes.Value{AuthorID: 3, Text: "断电未确认"})
	if err := ww.Append(wal.Frame{Type: wal.TypeBegin, TxnID: 999}); err != nil {
		t.Fatal(err)
	}
	if err := ww.Append(wal.Frame{Type: wal.TypePut, TxnID: 999, Seq: 500,
		Payload: append(codes.EncodeUserKey(danglingKey, nil), danglingVal...)}); err != nil {
		t.Fatal(err)
	}
	if err := ww.Sync(); err != nil {
		t.Fatal(err)
	}
	if err := ww.Close(); err != nil {
		t.Fatal(err)
	}

	s2, rep2, err := Open(dir, Options{SyncCommit: true})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	if rep2.CommittedTxns != 1 || rep2.AppliedVersions != 1 {
		t.Fatalf("recovery report wrong: %+v", rep2)
	}
	if rep2.DiscardedTxns < 1 {
		t.Fatalf("dangling txn not discarded: %+v", rep2)
	}
	if e, err := s2.Get(l); err != nil || e.Text != "已确认" {
		t.Fatalf("committed data lost: %v %+v", err, e)
	}
	if _, err := s2.Get(loc(1, 1, 2, 0, codes.KindText)); !errors.Is(err, ErrNoSuchEntry) {
		t.Fatalf("aborted data reappeared: %v", err)
	}
	if _, err := s2.Get(loc(1, 1, 3, 0, codes.KindText)); !errors.Is(err, ErrNoSuchEntry) {
		t.Fatalf("dangling uncommitted data reappeared: %v", err)
	}
	_ = rep
}

// Requirement 3: a torn WAL tail and a zero-filled final page are detected,
// the good prefix stays trustworthy, and explicit discard truncates them.
func TestTornTailRecovery(t *testing.T) {
	dir := t.TempDir()
	s, _, err := Open(dir, Options{SyncCommit: true})
	if err != nil {
		t.Fatal(err)
	}
	l := loc(1, 1, 1, 0, codes.KindText)
	commitOne(t, s, 1, Revision{Loc: l, Text: "停电前确认"})
	walPath := filepath.Join(dir, "wal.log")
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Simulate a half-appended frame followed by a zero-filled page.
	f, err := openAppend(walPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write([]byte{'R', 'L', 'W', 'F', wal.TypePut, 0, 0}); err != nil {
		t.Fatal(err)
	}
	zeros := make([]byte, 4096)
	if _, err := f.Write(zeros); err != nil {
		t.Fatal(err)
	}
	if err := f.Sync(); err != nil {
		t.Fatal(err)
	}
	f.Close()

	s2, rep, err := Open(dir, Options{SyncCommit: true})
	if err != nil {
		t.Fatal(err)
	}
	if rep.TornTail == nil {
		t.Fatal("expected torn tail report")
	}
	if e, err := s2.Get(l); err != nil || e.Text != "停电前确认" {
		t.Fatalf("trusted prefix lost: %v %+v", err, e)
	}
	if err := s2.DiscardTornTail(); err != nil {
		t.Fatalf("discard: %v", err)
	}
	if s2.TornTail() != nil {
		t.Fatal("tail not cleared after discard")
	}
	if err := s2.Close(); err != nil {
		t.Fatal(err)
	}
	// Reopening a clean log yields no torn tail.
	s3, rep3, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer s3.Close()
	if rep3.TornTail != nil {
		t.Fatalf("clean reopen reported tear: %+v", rep3.TornTail)
	}
}

// Requirement 4: long-open readers pin the watermark; GC reclaims superseded
// versions without breaking live readers, and the ledger records where old
// versions expired.
func TestGCWithLongOpenReader(t *testing.T) {
	dir := t.TempDir()
	s, _, err := Open(dir, Options{SyncCommit: true})
	if err != nil {
		t.Fatal(err)
	}
	l := loc(1, 1, 1, 0, codes.KindText)
	other := loc(1, 1, 2, 0, codes.KindText)
	commitOne(t, s, 1, Revision{Loc: l, Text: "v1"})
	commitOne(t, s, 1, Revision{Loc: l, Text: "v2", Revision: 2})
	// An unrelated entry with multiple versions; no reader ever pins it, so
	// its superseded versions are below the watermark and must be reclaimed.
	commitOne(t, s, 1, Revision{Loc: other, Text: "o1"})
	commitOne(t, s, 1, Revision{Loc: other, Text: "o2", Revision: 2})
	// Long-open reader pins at v2; l's v1 and other's o1 are both below the
	// watermark, but l's v1 is the oldest reader's visible value and is kept.
	snap, _ := s.SaveSnapshot("长期读者", l)
	reader, err := s.OpenReader("长期读者")
	if err != nil {
		t.Fatal(err)
	}

	for i := 3; i <= 5; i++ {
		commitOne(t, s, 1, Revision{Loc: l, Text: fmt.Sprintf("v%d", i), Revision: uint64(i)})
	}
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	wm := s.GCWatermark()
	if wm != snap.Seq {
		t.Fatalf("long-open reader should pin watermark at %d, got %d", snap.Seq, wm)
	}
	res, err := s.CollectGarbage()
	if err != nil {
		t.Fatal(err)
	}
	if res.VersionsRemoved == 0 {
		t.Fatal("expected superseded versions to be reclaimed")
	}
	// Pinned reader still reads its view's value (v2).
	if e, err := reader.Get(l); err != nil || e.Text != "v2" {
		t.Fatalf("pinned reader broken after GC: %v %+v", err, e)
	}
	// The unpinned entry's newest value survives, old version was reclaimed.
	if e, err := s.Get(other); err != nil || e.Text != "o2" {
		t.Fatalf("live value lost after GC: %v %+v", err, e)
	}
	if err := reader.Close(); err != nil {
		t.Fatal(err)
	}
	hist := s.GCHistory()
	if len(hist) != 1 || hist[0].Watermark != snap.Seq {
		t.Fatalf("GC ledger wrong: %+v", hist)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	// Reopen and confirm the ledger survives and old versions stay gone.
	s2, _, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	if h := s2.GCHistory(); len(h) != 1 {
		t.Fatalf("GC history lost across reopen: %+v", h)
	}
	if e, err := s2.Get(l); err != nil || e.Text != "v5" {
		t.Fatalf("newest value wrong after recovery: %v %+v", err, e)
	}
}

// Requirement 4: after recovery a reader can confirm where an old version
// expired: an invalidated snapshot reports its GC watermark, even across a
// reopen.
func TestSnapshotInvalidationPersists(t *testing.T) {
	dir := t.TempDir()
	s, _, _ := Open(dir, Options{SyncCommit: true})
	l := loc(1, 1, 1, 0, codes.KindText)
	commitOne(t, s, 1, Revision{Loc: l, Text: "v1"})
	snap, _ := s.SaveSnapshot("老版本", l)
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := s.InvalidateSnapshot("老版本", snap.Seq+10); err != nil {
		t.Fatal(err)
	}
	if _, err := s.OpenReader("老版本"); err == nil {
		t.Fatal("invalidated snapshot should not open")
	} else {
		var sie *SnapshotInvalidError
		if !errors.As(err, &sie) || sie.Watermark != snap.Seq+10 {
			t.Fatalf("wrong invalidation error: %v", err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s2, _, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	_, err = s2.OpenReader("老版本")
	var sie *SnapshotInvalidError
	if !errors.As(err, &sie) {
		t.Fatalf("invalidation did not survive reopen: %v", err)
	}
	if sie.Seq != snap.Seq || sie.Watermark != snap.Seq+10 {
		t.Fatalf("expiry location wrong after reopen: %+v", sie)
	}
	if h := s2.GCHistory(); len(h) == 0 || h[len(h)-1].Watermark != snap.Seq+10 {
		t.Fatalf("GC ledger missing expiry record: %+v", h)
	}
}

// Requirement 3/4: freeze + reopen never replays collected/aborted work.
func TestReopenIdempotent(t *testing.T) {
	dir := t.TempDir()
	s, _, _ := Open(dir, Options{SyncCommit: true})
	l := loc(1, 1, 1, 0, codes.KindText)
	commitOne(t, s, 1, Revision{Loc: l, Text: "v1"})
	commitOne(t, s, 1, Revision{Loc: l, Text: "v2"})
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CollectGarbage(); err != nil {
		t.Fatal(err)
	}
	before := s.CurrentSeq()
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		s2, rep, err := Open(dir, Options{})
		if err != nil {
			t.Fatal(err)
		}
		if s2.CurrentSeq() != before {
			t.Fatalf("seq changed on reopen #%d: %d -> %d", i, before, s2.CurrentSeq())
		}
		if rep.AppliedVersions != 0 {
			t.Fatalf("checkpointed frames re-applied: %+v", rep)
		}
		if e, _ := s2.Get(l); e.Text != "v2" {
			t.Fatalf("value wrong on reopen #%d: %+v", i, e)
		}
		if err := s2.Close(); err != nil {
			t.Fatal(err)
		}
	}
}
