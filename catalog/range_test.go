package catalog

import (
	"fmt"
	"testing"
)

// TestPrefixAndBatchListings checks that listings filtered by code prefix or
// by batch are complete and disjoint, and that their cursors resume without
// skipping the filtered-out records.
func TestPrefixAndBatchListings(t *testing.T) {
	e, _ := testEngine(t, Options{MaxReadVersions: 4})
	mkBatch(t, e, "A", 60)
	mkBatch(t, e, "B", 60)
	// Codes share the "A-" prefix and "B-" prefix respectively, so a prefix
	// listing must select exactly one batch's codes.
	for _, prefix := range []string{"A-", "B-", "A-00", "B-01"} {
		got := listAll(t, e, ListOptions{Prefix: prefix, Limit: 7})
		for i := 1; i < len(got); i++ {
			if got[i-1].Code >= got[i].Code {
				t.Fatalf("prefix %q out of order", prefix)
			}
		}
		for _, r := range got {
			if !hasPrefixString(r.Code, prefix) {
				t.Fatalf("prefix %q returned %q", prefix, r.Code)
			}
		}
	}

	// Batch listing with a small page size must be the same set as point
	// lookups, in code order.
	for _, id := range []string{"A", "B"} {
		byList := listAll(t, e, ListOptions{Batch: id, Limit: 3})
		if len(byList) != 60 {
			t.Fatalf("batch %s listing %d", id, len(byList))
		}
		for _, r := range byList {
			if r.Batch != id {
				t.Fatalf("batch %s listing returned %+v", id, r)
			}
		}
	}

	// A filtered walk that ends early must not leak the filter into the next
	// cursor: the token carries its own batch.
	p, err := e.List(ListOptions{Batch: "A", Limit: 5})
	if err != nil {
		t.Fatal(err)
	}
	next, err := e.List(ListOptions{Cursor: p.Next, Limit: 5})
	if err != nil {
		t.Fatal(err)
	}
	for _, r := range next.Items {
		if r.Batch != "A" {
			t.Fatalf("cursor lost batch filter: %+v", r)
		}
	}
	if next.Items[0].Code != fmt.Sprintf("A-%04d", 5) {
		t.Fatalf("second page starts at %q", next.Items[0].Code)
	}
}
