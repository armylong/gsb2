// Package docstore is a local, embedded, crash-safe document store with a
// primary index and multiple secondary tag indexes, supporting MVCC snapshot
// reads, atomic multi-tag transactions, and non-blocking background compaction.
package docstore

import (
	"iter"
	"math/rand/v2"
)

// treap is a node of a persistent (immutable), min-heap treap ordered by K.
// All mutation operations return new nodes; receivers are never modified, so
// old snapshots remain valid and GC-able independently. Ordering is injected,
// so any comparable key type works. Priorities come from a per-tree random
// source — never from a key hash — which keeps the expected height O(log n)
// under arbitrary insert/delete sequences.
type treap[K any, V any] struct {
	key   K
	val   V
	prio  uint64
	left  *treap[K, V]
	right *treap[K, V]
	less  func(a, b K) bool
}

// treapRand is the shared priority source. Treap priorities need only be
// pseudo-random within a process; the on-disk format never stores them.
var treapRand = rand.New(rand.NewPCG(0x9e3779b97f4a7c15, 0xbf58476d1ce4e5b9))

// tGet returns the value for key and whether it exists.
func tGet[K any, V any](t *treap[K, V], key K) (V, bool) {
	for t != nil {
		switch {
		case t.less(key, t.key):
			t = t.left
		case t.less(t.key, key):
			t = t.right
		default:
			return t.val, true
		}
	}
	var zero V
	return zero, false
}

// tUpsert inserts or replaces a key, returning the new root. Equal keys keep
// the existing node's priority so the tree shape does not change on updates.
func tUpsert[K any, V any](t *treap[K, V], key K, val V,
	less func(a, b K) bool) *treap[K, V] {
	if t == nil {
		return &treap[K, V]{key: key, val: val, prio: treapRand.Uint64(), less: less}
	}
	switch {
	case less(key, t.key):
		nl := tUpsert(t.left, key, val, less)
		n := t.clone()
		n.left = nl
		if nl.prio < n.prio {
			return rotateRight(n)
		}
		return n
	case less(t.key, key):
		nr := tUpsert(t.right, key, val, less)
		n := t.clone()
		n.right = nr
		if nr.prio < n.prio {
			return rotateLeft(n)
		}
		return n
	default:
		n := t.clone()
		n.val = val
		return n
	}
}

// tDelete removes a key; deleting a missing key returns the same root.
func tDelete[K any, V any](t *treap[K, V], key K) *treap[K, V] {
	if t == nil {
		return nil
	}
	switch {
	case t.less(key, t.key):
		if t.left == nil {
			return t
		}
		n := t.clone()
		n.left = tDelete(t.left, key)
		return n
	case t.less(t.key, key):
		if t.right == nil {
			return t
		}
		n := t.clone()
		n.right = tDelete(t.right, key)
		return n
	default:
		return merge(t.left, t.right, t.less)
	}
}

func merge[K any, V any](l, r *treap[K, V], less func(a, b K) bool) *treap[K, V] {
	if l == nil {
		return r
	}
	if r == nil {
		return l
	}
	// Tie toward the left root so equal priorities cannot pile every merge
	// onto one side and degrade the tree into a chain.
	if l.prio <= r.prio {
		n := l.clone()
		n.right = merge(l.right, r, less)
		return n
	}
	n := r.clone()
	n.left = merge(l, r.left, less)
	return n
}

func rotateLeft[K any, V any](x *treap[K, V]) *treap[K, V] {
	y := x.right.clone()
	xr := x.clone()
	xr.right = y.left
	y.left = xr
	return y
}

func rotateRight[K any, V any](x *treap[K, V]) *treap[K, V] {
	y := x.left.clone()
	xl := x.clone()
	xl.left = y.right
	y.right = xl
	return y
}

func (t *treap[K, V]) clone() *treap[K, V] {
	c := *t
	return &c
}

// tAscend yields every (key, value) with lo <= key <= hi in ascending order.
// Nil bounds mean open.
func tAscend[K any, V any](t *treap[K, V], lo, hi *K) iter.Seq2[K, V] {
	return func(yield func(K, V) bool) {
		walk(t, lo, hi, false, yield, false)
	}
}

// tAscendExclusiveHi yields keys with lo <= key < hi. Used by prefix scans,
// whose upper bound is an exclusive one-past marker.
func tAscendExclusiveHi[K any, V any](t *treap[K, V], lo, hi *K) iter.Seq2[K, V] {
	return func(yield func(K, V) bool) {
		walk(t, lo, hi, true, yield, false)
	}
}

// tDescend yields every (key, value) with lo <= key <= hi in descending order.
func tDescend[K any, V any](t *treap[K, V], lo, hi *K) iter.Seq2[K, V] {
	return func(yield func(K, V) bool) {
		walk(t, lo, hi, false, yield, true)
	}
}

func walk[K any, V any](t *treap[K, V], lo, hi *K, hiExclusive bool,
	yield func(K, V) bool, desc bool) bool {
	if t == nil {
		return true
	}
	// All comparisons go through the injected less function, keeping the tree
	// generic over non-ordered (struct) key types.
	belowLo := lo != nil && t.less(t.key, *lo) // key < lo
	var aboveHi bool
	if hi != nil {
		if hiExclusive {
			aboveHi = !t.less(t.key, *hi) // key >= hi
		} else {
			aboveHi = t.less(*hi, t.key) // key > hi
		}
	}
	inRange := !belowLo && !aboveHi

	if !desc {
		// Ascending: left subtree (smaller keys), node, right subtree.
		if !belowLo {
			if !walk(t.left, lo, hi, hiExclusive, yield, desc) {
				return false
			}
		}
		if inRange {
			if !yield(t.key, t.val) {
				return false
			}
		}
		if !aboveHi {
			if !walk(t.right, lo, hi, hiExclusive, yield, desc) {
				return false
			}
		}
	} else {
		// Descending: right subtree (larger keys), node, left subtree.
		if !aboveHi {
			if !walk(t.right, lo, hi, hiExclusive, yield, desc) {
				return false
			}
		}
		if inRange {
			if !yield(t.key, t.val) {
				return false
			}
		}
		if !belowLo {
			if !walk(t.left, lo, hi, hiExclusive, yield, desc) {
				return false
			}
		}
	}
	return true
}

// tLen counts nodes (O(n)); used by tests.
func tLen[K any, V any](t *treap[K, V]) int {
	if t == nil {
		return 0
	}
	return 1 + tLen(t.left) + tLen(t.right)
}
