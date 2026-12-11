package catalog

import (
	"errors"
	"fmt"
	"testing"
)

func TestEmptyStoreOperations(t *testing.T) {
	e, _ := testEngine(t, Options{})
	if _, err := e.DeleteBatch("missing"); !errors.Is(err, ErrBatchAbsent) {
		t.Fatalf("delete missing: %v", err)
	}
	if p, err := e.List(ListOptions{Limit: 5}); err != nil || len(p.Items) != 0 || p.Next != nil {
		t.Fatalf("empty list: %+v %v", p, err)
	}
	if _, ok, err := e.Current().GetRecord("x"); err != nil || ok {
		t.Fatalf("empty get: %v %v", ok, err)
	}
	if err := e.Compact(); err != nil {
		t.Fatalf("compact empty: %v", err)
	}
	// First batch after an empty compaction still works.
	mkBatch(t, e, "A", 3)
	if got := listAll(t, e, ListOptions{Limit: 1}); len(got) != 3 {
		t.Fatalf("list after compact+create: %d", len(got))
	}
}

func TestCreateBatchIsAllOrNothing(t *testing.T) {
	e, _ := testEngine(t, Options{})
	mkBatch(t, e, "A", 5)
	before := e.Current().Seq()
	// One code collides with an existing record, so nothing may be inserted.
	_, err := e.CreateBatch("B", "shelf B", []NewRecord{
		{Code: "B-1", Payload: []byte("x")},
		{Code: "A-0000", Payload: []byte("y")},
	})
	if !errors.Is(err, ErrCodeExists) {
		t.Fatalf("expected ErrCodeExists, got %v", err)
	}
	if e.Current().Seq() != before {
		t.Fatalf("failed create advanced sequence")
	}
	if _, ok, _ := e.Current().GetRecord("B-1"); ok {
		t.Fatalf("partial batch insert survived")
	}
	if _, ok, _ := e.Current().GetBatch("B"); ok {
		t.Fatalf("failed batch metadata survived")
	}
	// Idempotent retry with unique codes succeeds.
	if _, err := e.CreateBatch("B", "shelf B", []NewRecord{{Code: "B-2", Payload: []byte("z")}}); err != nil {
		t.Fatal(err)
	}
}

func TestDeleteAllBatchesThenReuse(t *testing.T) {
	e, _ := testEngine(t, Options{})
	for i := 0; i < 4; i++ {
		mkBatch(t, e, fmt.Sprintf("T%d", i), 25)
	}
	for i := 0; i < 4; i++ {
		if _, err := e.DeleteBatch(fmt.Sprintf("T%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if got := listAll(t, e, ListOptions{Limit: 9}); len(got) != 0 {
		t.Fatalf("records survived deleting all batches: %d", len(got))
	}
	// Batch ids are reusable once deleted.
	mkBatch(t, e, "T0", 10)
	if b, ok, err := e.Current().GetBatch("T0"); err != nil || !ok || b.Count != 10 {
		t.Fatalf("recreated batch: %+v %v %v", b, ok, err)
	}
	if err := e.Compact(); err != nil {
		t.Fatal(err)
	}
	if got := listAll(t, e, ListOptions{Limit: 3}); len(got) != 10 {
		t.Fatalf("after compaction+delete: %d", len(got))
	}
}

func TestCloseIdempotentAndRejectsUse(t *testing.T) {
	dir := t.TempDir()
	e, err := Open(dir, Options{DisableFsync: true})
	if err != nil {
		t.Fatal(err)
	}
	mkBatch(t, e, "A", 4)
	if err := e.Close(); err != nil {
		t.Fatal(err)
	}
	if err := e.Close(); err != nil {
		t.Fatalf("second close: %v", err)
	}
	if _, err := e.List(ListOptions{}); !errors.Is(err, ErrClosed) {
		t.Fatalf("list after close: %v", err)
	}
	if _, err := e.CreateBatch("B", "x", nil); !errors.Is(err, ErrClosed) {
		t.Fatalf("create after close: %v", err)
	}
	// A second process-style open while a store is held must fail cleanly.
	e2, err := Open(dir, Options{DisableFsync: true})
	if err != nil {
		t.Fatalf("reopen after close: %v", err)
	}
	third, err := Open(dir, Options{DisableFsync: true})
	if err == nil {
		third.Close()
		t.Fatalf("concurrent writer lock was not enforced")
	}
	if err := e2.Close(); err != nil {
		t.Fatal(err)
	}
}
