package docstore

import (
	"fmt"
	"math/rand"
	"slices"
	"testing"
)

func TestTreapUpsertGetDelete(t *testing.T) {
	var root *treap[string, int]
	n := 2000
	keys := rand.Perm(n)
	for _, k := range keys {
		root = tUpsert(root, fmt.Sprintf("k%04d", k), k, lessString)
	}
	if got := tLen(root); got != n {
		t.Fatalf("len = %d, want %d", got, n)
	}
	for k := 0; k < n; k++ {
		v, ok := tGet(root, fmt.Sprintf("k%04d", k))
		if !ok || v != k {
			t.Fatalf("get k%04d = %d,%v", k, v, ok)
		}
	}
	// Persistence: a snapshot taken before deletes must stay unchanged.
	snap := root
	for k := 0; k < 1000; k++ {
		root = tDelete(root, fmt.Sprintf("k%04d", k))
	}
	if tLen(root) != 1000 || tLen(snap) != n {
		t.Fatalf("persistence broken: root=%d snap=%d", tLen(root), tLen(snap))
	}
	for k := 0; k < n; k++ {
		_, okSnap := tGet(snap, fmt.Sprintf("k%04d", k))
		_, okNow := tGet(root, fmt.Sprintf("k%04d", k))
		if !okSnap {
			t.Fatalf("snapshot lost k%04d", k)
		}
		if k < 1000 && okNow {
			t.Fatalf("deleted k%04d still present", k)
		}
		if k >= 1000 && !okNow {
			t.Fatalf("live k%04d missing", k)
		}
	}
}

func TestTreapAscendRangeAndPrefix(t *testing.T) {
	var root *treap[string, struct{}]
	for _, k := range []string{"a", "ab", "abc", "b", "ba", "bb", "c"} {
		root = tUpsert(root, k, struct{}{}, lessString)
	}
	lo, hi := prefixRange("a")
	var got []string
	for k := range tAscendExclusiveHi(root, &lo, hi) {
		got = append(got, k)
	}
	want := []string{"a", "ab", "abc"}
	if !slices.Equal(got, want) {
		t.Fatalf("prefix scan = %v, want %v", got, want)
	}

	loS, hiS := "b", "bb"
	got = got[:0]
	for k := range tAscend(root, &loS, &hiS) {
		got = append(got, k)
	}
	if !slices.Equal(got, []string{"b", "ba", "bb"}) {
		t.Fatalf("range scan = %v", got)
	}

	// Descending full scan.
	var desc []string
	for k := range tDescend(root, nil, nil) {
		desc = append(desc, k)
	}
	if !slices.Equal(desc, []string{"c", "bb", "ba", "b", "abc", "ab", "a"}) {
		t.Fatalf("desc scan = %v", desc)
	}
}

func TestTagKeyOrdering(t *testing.T) {
	var root *treap[tagKey, struct{}]
	root = tUpsert(root, tagKey{tag: "z", key: "1"}, struct{}{}, lessTagKey)
	root = tUpsert(root, tagKey{tag: "a", key: "9"}, struct{}{}, lessTagKey)
	root = tUpsert(root, tagKey{tag: "a", key: "1"}, struct{}{}, lessTagKey)
	var got []tagKey
	for k := range tAscend(root, nil, nil) {
		got = append(got, k)
	}
	want := []tagKey{{"a", "1"}, {"a", "9"}, {"z", "1"}}
	if !slices.Equal(got, want) {
		t.Fatalf("tag order = %v, want %v", got, want)
	}
}
