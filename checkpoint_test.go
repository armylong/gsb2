package relib

import (
	"testing"

	"relib/internal/codes"
)

// Regression: a flush checkpoints (and rewrites) the WAL while a transaction
// is in flight. The transaction must still commit durably and survive a
// reopen even though its Begin frame was discarded by the checkpoint.
func TestCommitAfterFlushCheckpoint(t *testing.T) {
	dir := t.TempDir()
	s, _, err := Open(dir, Options{SyncCommit: true, MemtableFlushBytes: 4096})
	if err != nil {
		t.Fatal(err)
	}

	// Enough data to force several flushes/checkpoints.
	for i := 0; i < 40; i++ {
		commitOne(t, s, 1, Revision{
			Loc:  loc(1, 1, uint32(i), 0, codes.KindText),
			Text: "filler",
		})
	}
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}

	// Open a transaction AFTER the checkpoint; its Begin frame lands in the
	// rewritten WAL, then another flush rewrites it again before commit.
	tx, err := s.Begin(7)
	if err != nil {
		t.Fatal(err)
	}
	critical := loc(9, 9, 9, 9, codes.KindDamage)
	if err := s.Put(tx, Revision{Loc: critical, Text: "检查点之后确认"}); err != nil {
		t.Fatal(err)
	}
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	seq, err := s.Commit(tx)
	if err != nil {
		t.Fatal(err)
	}
	if seq == 0 {
		t.Fatal("commit returned zero seq")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s2, rep, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	e, err := s2.Get(critical)
	if err != nil {
		t.Fatalf("post-checkpoint committed data lost on reopen: %v (report=%+v)", err, rep)
	}
	if e.Text != "检查点之后确认" || e.Seq != seq {
		t.Fatalf("recovered value wrong: %+v want seq %d", e, seq)
	}
}
