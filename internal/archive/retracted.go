package archive

import "sort"

type retractedSet struct {
	ids    map[int64]struct{}
	sorted []int64
}

func newRetractedSet() *retractedSet { return &retractedSet{ids: map[int64]struct{}{}} }

func newRetractedSetFrom(ids []int64) *retractedSet {
	r := newRetractedSet()
	for _, id := range ids {
		r.ids[id] = struct{}{}
	}
	r.sorted = append(r.sorted, ids...)
	sort.Slice(r.sorted, func(i, j int) bool { return r.sorted[i] < r.sorted[j] })
	return r
}

func (r *retractedSet) has(id int64) bool {
	_, ok := r.ids[id]
	return ok
}

func (r *retractedSet) empty() bool { return len(r.ids) == 0 }

func (r *retractedSet) list() []int64 {
	out := make([]int64, 0, len(r.ids))
	for id := range r.ids {
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// with returns a new set containing all ids. The receiver is not mutated so
// snapshots pinned by readers keep their own view.
func (r *retractedSet) with(ids []int64) *retractedSet {
	if len(ids) == 0 {
		return r
	}
	n := newRetractedSet()
	for id := range r.ids {
		n.ids[id] = struct{}{}
	}
	changed := false
	for _, id := range ids {
		if _, ok := n.ids[id]; !ok {
			n.ids[id] = struct{}{}
			changed = true
		}
	}
	if !changed {
		return r
	}
	n.sorted = n.list()
	return n
}
