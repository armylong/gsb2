package catalog

import (
	"bytes"
	"fmt"
	"sort"
)

// nodeRef is a published node plus the minimum key of its subtree. Internal
// pages store that minimum key so a search can route by comparing keys.
type nodeRef struct {
	id     uint64
	minKey []byte
}

// editOp is one logical change in a commit. Edits are applied by key, so the
// same edit list always produces the same tree bytes.
type editOp struct {
	key []byte
	val []byte // nil for deletes
	del bool
}

func setOp(key, val []byte) editOp { return editOp{key: key, val: val} }
func delOp(key []byte) editOp      { return editOp{key: key, del: true} }

func (v pageView) leafEntries() ([]leafEntry, error) {
	out := make([]leafEntry, 0, v.nkeys)
	for i := 0; i < int(v.nkeys); i++ {
		e, err := v.leafAt(i)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, nil
}

func (v pageView) internalEntries() ([]internalEntry, error) {
	out := make([]internalEntry, 0, v.nkeys)
	for i := 0; i < int(v.nkeys); i++ {
		e, err := v.internalAt(i)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, nil
}

// lookup returns the value for key in this leaf, if present.
func (v pageView) lookup(key []byte) ([]byte, bool, error) {
	i, ok, err := v.leafSearch(key)
	if err != nil || !ok {
		return nil, false, err
	}
	e, err := v.leafAt(i)
	if err != nil {
		return nil, false, err
	}
	return e.val, true, nil
}

// txn writes new pages for one commit. Pages are allocated strictly above the
// published allocator mark so no reachable page is overwritten.
type txn struct {
	e        *Engine
	fr       *fileRef
	gen      uint64
	next     uint64
	wrote    int // pages emitted
	replaced int // old pages copied into the new tree
}

func (t *txn) alloc() uint64 {
	id := t.next
	t.next++
	return id
}

func (t *txn) emit(raw []byte) (uint64, error) {
	id := t.alloc()
	if err := writePageAt(t.fr.f, id, raw); err != nil {
		return 0, err
	}
	// Newly written pages are deliberately not inserted into the read cache:
	// until the commit publishes, their ids may be reused by the next attempt
	// after an abort, and a cached stale image would be indistinguishable.
	t.wrote++
	return id, nil
}

// buildLeaves packs sorted entries into leaf pages, splitting only when the
// next entry does not fit.
func (t *txn) buildLeaves(entries []leafEntry) ([]nodeRef, error) {
	if len(entries) == 0 {
		return nil, nil
	}
	var refs []nodeRef
	b := newPageBuilder(kindLeaf, 0)
	first := entries[0].key
	flush := func() error {
		raw, err := b.emit()
		if err != nil {
			return err
		}
		id, err := t.emit(raw)
		if err != nil {
			return err
		}
		refs = append(refs, nodeRef{id: id, minKey: first})
		b = newPageBuilder(kindLeaf, 0)
		return nil
	}
	for _, en := range entries {
		size := leafEntrySize(len(en.key), len(en.val))
		if size+2 > pageCapacity() {
			return nil, ErrEntryTooLarge
		}
		if !b.fits(size) {
			if err := flush(); err != nil {
				return nil, err
			}
			first = en.key
		}
		if err := b.addLeaf(en); err != nil {
			return nil, err
		}
	}
	if b.nkeys() > 0 {
		if err := flush(); err != nil {
			return nil, err
		}
	}
	return refs, nil
}

// packLevel packs child refs into one or more pages at the given level and
// returns refs at that same level. When the children do not fit in one page,
// several sibling pages at one level are returned; the caller packs those into
// the level above. Keeping all returned refs at the requested level is what
// guarantees parent and child levels stay consistent.
func (t *txn) packLevel(refs []nodeRef, level uint8) ([]nodeRef, error) {
	if len(refs) == 0 {
		return nil, nil
	}
	var up []nodeRef
	b := newPageBuilder(kindInternal, level)
	first := refs[0].minKey
	flush := func() error {
		raw, err := b.emit()
		if err != nil {
			return err
		}
		id, err := t.emit(raw)
		if err != nil {
			return err
		}
		up = append(up, nodeRef{id: id, minKey: first})
		b = newPageBuilder(kindInternal, level)
		return nil
	}
	for _, r := range refs {
		if !b.fits(internalEntrySize(len(r.minKey))) {
			if err := flush(); err != nil {
				return nil, err
			}
			first = r.minKey
		}
		if err := b.addInternal(internalEntry{minKey: r.minKey, child: r.id}); err != nil {
			return nil, err
		}
	}
	if err := flush(); err != nil {
		return nil, err
	}
	return up, nil
}

// packToRoot promotes refs at level up a level at a time until a single root
// remains.
func (t *txn) packToRoot(refs []nodeRef, level uint8) (uint64, error) {
	for len(refs) > 1 {
		var err error
		refs, err = t.packLevel(refs, level)
		if err != nil {
			return 0, err
		}
		level++
	}
	if len(refs) == 0 {
		return 0, nil
	}
	return refs[0].id, nil
}

// mergeLeaf applies edits to an existing leaf and rebuilds its leaf run.
func (t *txn) mergeLeaf(pv pageView, edits []editOp) ([]nodeRef, error) {
	orig, err := pv.leafEntries()
	if err != nil {
		return nil, err
	}
	out := make([]leafEntry, 0, len(orig)+len(edits))
	i, j := 0, 0
	for i < len(orig) || j < len(edits) {
		switch {
		case j >= len(edits):
			out = append(out, orig[i])
			i++
		case i >= len(orig):
			if !edits[j].del {
				out = append(out, leafEntry{key: edits[j].key, val: edits[j].val})
			}
			j++
		default:
			c := bytes.Compare(orig[i].key, edits[j].key)
			switch {
			case c < 0:
				out = append(out, orig[i])
				i++
			case c > 0:
				if !edits[j].del {
					out = append(out, leafEntry{key: edits[j].key, val: edits[j].val})
				}
				j++
			default:
				if !edits[j].del {
					out = append(out, leafEntry{key: edits[j].key, val: edits[j].val})
				}
				i++
				j++
			}
		}
	}
	return t.buildLeaves(out)
}

// rewrite copies the subtree at nodeID, applying the edits routed into it.
func (t *txn) rewrite(v *Version, nodeID uint64, level uint8, edits []editOp) ([]nodeRef, error) {
	pv, err := v.page(nodeID)
	if err != nil {
		return nil, err
	}
	if pv.level != level {
		return nil, fmt.Errorf("catalog: routing level mismatch at page %d: caller %d, page %d", nodeID, level, pv.level)
	}
	t.replaced++
	if level == 0 {
		return t.mergeLeaf(pv, edits)
	}
	ents, err := pv.internalEntries()
	if err != nil {
		return nil, err
	}
	groups := make([][]editOp, len(ents))
	for _, op := range edits {
		ci, err := pv.internalChild(op.key)
		if err != nil {
			return nil, err
		}
		groups[ci] = append(groups[ci], op)
	}
	var refs []nodeRef
	for i, ent := range ents {
		if len(groups[i]) == 0 {
			refs = append(refs, nodeRef{id: ent.child, minKey: ent.minKey})
			continue
		}
		repl, err := t.rewrite(v, ent.child, level-1, groups[i])
		if err != nil {
			return nil, err
		}
		refs = append(refs, repl...)
	}
	return t.packLevel(refs, level)
}

// buildTree builds a complete tree from sorted edits.
func (t *txn) buildTree(edits []editOp) (uint64, error) {
	entries := make([]leafEntry, 0, len(edits))
	for _, op := range edits {
		if !op.del {
			entries = append(entries, leafEntry{key: op.key, val: op.val})
		}
	}
	refs, err := t.buildLeaves(entries)
	if err != nil {
		return 0, err
	}
	return t.packToRoot(refs, 1)
}

// applyEdits returns the root after applying sorted, duplicate-free edits.
func (t *txn) applyEdits(v *Version, edits []editOp) (uint64, error) {
	if len(edits) == 0 {
		return v.root, nil
	}
	if v.root == 0 {
		return t.buildTree(edits)
	}
	pv, err := v.page(v.root)
	if err != nil {
		return 0, err
	}
	refs, err := t.rewrite(v, v.root, pv.level, edits)
	if err != nil {
		return 0, err
	}
	return t.packToRoot(refs, pv.level+1)
}

// normalizeEdits sorts edits by key and rejects duplicate keys, so a commit's
// outcome never depends on the order its arguments were supplied.
func normalizeEdits(edits []editOp) error {
	sort.Slice(edits, func(i, j int) bool { return bytes.Compare(edits[i].key, edits[j].key) < 0 })
	for i := 1; i < len(edits); i++ {
		if bytes.Equal(edits[i].key, edits[i-1].key) {
			return fmt.Errorf("catalog: duplicate key in one commit: %q", edits[i].key)
		}
	}
	return nil
}

// searchLeafID descends from root to the leaf that would hold key. Zero means
// the tree is empty.
func (v *Version) searchLeafID(key []byte) (uint64, error) {
	id := v.root
	for id != 0 {
		pv, err := v.page(id)
		if err != nil {
			return 0, err
		}
		if pv.level == 0 {
			return id, nil
		}
		ci, err := pv.internalChild(key)
		if err != nil {
			return 0, err
		}
		ent, err := pv.internalAt(ci)
		if err != nil {
			return 0, err
		}
		id = ent.child
	}
	return 0, nil
}
