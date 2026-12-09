package docstore

// docRec is one document version in the primary treap.
type docRec struct {
	body []byte
	tags []string // sorted tag values currently on the document
}

// tagKey is the composite key of the outer secondary-index treap:
// (tag value, document key).
type tagKey struct {
	tag string
	key string
}

func lessTagKey(a, b tagKey) bool {
	if a.tag != b.tag {
		return a.tag < b.tag
	}
	return a.key < b.key
}

func lessString(a, b string) bool { return a < b }

// dbState is one immutable MVCC snapshot. Every commit builds a new state and
// publishes it atomically, so primary and secondary indexes can never be seen
// in mixed versions. nil treaps behave like empty maps.
type dbState struct {
	seq    uint64
	primary *treap[string, *docRec]
	tags    *treap[tagKey, struct{}]
	docs    int
}

// dbMutation is one logical change inside a transaction, already validated.
type dbMutation struct {
	typ     byte
	key     string
	body    []byte // put
	newTags []string // put: full replacement tag set
	tag     string   // tag add/remove
}

// applyMutations produces a new state from s plus the mutation list. Used by
// both the live commit path and WAL replay, which is the structural reason
// recovery cannot diverge from the online index.
func applyMutations(s *dbState, seq uint64, muts []dbMutation) *dbState {
	ns := &dbState{
		seq:     seq,
		primary: s.primary,
		tags:    s.tags,
		docs:    s.docs,
	}
	for _, m := range muts {
		switch m.typ {
		case framePut:
			if old, ok := tGet(ns.primary, m.key); ok {
				ns.tags = replaceTagRefs(ns.tags, m.key, old.tags, m.newTags)
			} else {
				ns.tags = replaceTagRefs(ns.tags, m.key, nil, m.newTags)
				ns.docs++
			}
			body := append([]byte(nil), m.body...)
			tags := append([]string(nil), m.newTags...)
			ns.primary = tUpsert(ns.primary, m.key,
				&docRec{body: body, tags: tags}, lessString)
		case frameDelete:
			if old, ok := tGet(ns.primary, m.key); ok {
				ns.tags = replaceTagRefs(ns.tags, m.key, old.tags, nil)
				ns.primary = tDelete(ns.primary, m.key)
				ns.docs--
			}
		case frameTagAdd:
			if rec, ok := tGet(ns.primary, m.key); ok {
				if !containsStr(rec.tags, m.tag) {
					nr := &docRec{body: rec.body, tags: append(append([]string(nil), rec.tags...), m.tag)}
					sortStrings(nr.tags)
					ns.primary = tUpsert(ns.primary, m.key, nr, lessString)
					ns.tags = tUpsert(ns.tags, tagKey{tag: m.tag, key: m.key},
						struct{}{}, lessTagKey)
				}
			}
		case frameTagRemove:
			if rec, ok := tGet(ns.primary, m.key); ok {
				if i := indexStr(rec.tags, m.tag); i >= 0 {
					newTags := append(append([]string(nil), rec.tags[:i]...), rec.tags[i+1:]...)
					nr := &docRec{body: rec.body, tags: newTags}
					ns.primary = tUpsert(ns.primary, m.key, nr, lessString)
					ns.tags = tDelete(ns.tags, tagKey{tag: m.tag, key: m.key})
				}
			}
		}
	}
	return ns
}

// replaceTagRefs adjusts the secondary treap from an old tag set to a new one,
// deleting outer entries whose (tag,key) mapping disappears entirely.
func replaceTagRefs(t *treap[tagKey, struct{}], key string, oldTags, newTags []string) *treap[tagKey, struct{}] {
	added, removed := diffSorted(oldTags, newTags)
	for _, tg := range removed {
		t = tDelete(t, tagKey{tag: tg, key: key})
	}
	for _, tg := range added {
		t = tUpsert(t, tagKey{tag: tg, key: key}, struct{}{}, lessTagKey)
	}
	return t
}

func containsStr(xs []string, x string) bool { return indexStr(xs, x) >= 0 }

func indexStr(xs []string, x string) int {
	for i, v := range xs {
		if v == x {
			return i
		}
	}
	return -1
}

// diffSorted returns the values in b not in a (added) and in a not in b
// (removed). Both slices are sorted; duplicates are treated as a set.
func diffSorted(a, b []string) (added, removed []string) {
	i, j := 0, 0
	for i < len(a) && j < len(b) {
		switch {
		case a[i] < b[j]:
			removed = append(removed, a[i])
			i++
		case a[i] > b[j]:
			added = append(added, b[j])
			j++
		default:
			i++
			j++
		}
	}
	removed = append(removed, a[i:]...)
	added = append(added, b[j:]...)
	return
}

func sortStrings(xs []string) {
	// insertion sort: tag sets are tiny; avoids pulling in sort package hot.
	for i := 1; i < len(xs); i++ {
		for j := i; j > 0 && xs[j-1] > xs[j]; j-- {
			xs[j-1], xs[j] = xs[j], xs[j-1]
		}
	}
}

// prefixRange returns [lo, hi] keys covering every string with prefix p.
// Strings are treated as byte sequences; the upper bound is the prefix with
// its final byte incremented, falling back to an open hi on carry.
func prefixRange(p string) (lo string, hi *string) {
	lo = p
	b := []byte(p)
	for i := len(b) - 1; i >= 0; i-- {
		if b[i] < 0xff {
			b[i]++
			h := string(b[:i+1])
			return lo, &h
		}
	}
	return lo, nil
}
