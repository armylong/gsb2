package docstore

import (
	"errors"
	"iter"
	"sort"
	"strings"
)

// Transactional errors.
var (
	ErrNotFound  = errors.New("docstore: document not found")
	ErrClosed    = errors.New("docstore: database is closed")
	ErrTxClosed  = errors.New("docstore: transaction has already ended")
	ErrReadOnly  = errors.New("docstore: read-only transaction")
	ErrEmptyKey  = errors.New("docstore: empty document key")
)

// pendingDoc is an uncommitted overlay entry. nil-deleted is expressed by
// pending.deleted rather than a nil pointer.
type pendingDoc struct {
	deleted bool
	body    []byte
	tags    []string
}

// Tx is one transaction. It pins an immutable MVCC snapshot at begin time;
// write transactions additionally buffer mutations and expose read-your-writes
// through an overlay. A Tx must end exactly once via Commit or Rollback.
type Tx struct {
	db      *DB
	state   *dbState
	tok     uint64
	mutable bool
	closed  bool

	muts    []dbMutation
	pending map[string]*pendingDoc
}

func (db *DB) begin(mutable bool) *Tx {
	s := db.state.Load()
	return &Tx{
		db:      db,
		state:   s,
		tok:     db.wm.acquire(s.seq),
		mutable: mutable,
		pending: make(map[string]*pendingDoc),
	}
}

func (tx *Tx) checkWrite() error {
	switch {
	case tx.closed:
		return ErrTxClosed
	case !tx.mutable:
		return ErrReadOnly
	case tx.db.isClosed():
		return ErrClosed
	}
	return nil
}

// effective resolves a document through the write overlay then the snapshot.
// Returned slices are copies and safe for the caller to retain.
func (tx *Tx) effective(key string) (body []byte, tags []string, ok bool) {
	if p, hit := tx.pending[key]; hit {
		if p.deleted {
			return nil, nil, false
		}
		return append([]byte(nil), p.body...), append([]string(nil), p.tags...), true
	}
	if rec, exists := tGet(tx.state.primary, key); exists {
		return append([]byte(nil), rec.body...), append([]string(nil), rec.tags...), true
	}
	return nil, nil, false
}

// Get returns a copy of the document body.
func (tx *Tx) Get(key string) ([]byte, bool, error) {
	if tx.closed {
		return nil, false, ErrTxClosed
	}
	body, _, ok := tx.effective(key)
	return body, ok, nil
}

// Put inserts or replaces a body, preserving any existing tag set.
func (tx *Tx) Put(key string, body []byte) error {
	if err := tx.checkWrite(); err != nil {
		return err
	}
	if key == "" {
		return ErrEmptyKey
	}
	_, tags, _ := tx.effective(key)
	tx.pending[key] = &pendingDoc{body: append([]byte(nil), body...), tags: tags}
	tx.muts = append(tx.muts, dbMutation{typ: framePut, key: key, body: append([]byte(nil), body...), newTags: tags})
	return nil
}

// PutWithTags inserts/replaces a body and sets the complete tag set.
func (tx *Tx) PutWithTags(key string, body []byte, tags []string) error {
	if err := tx.checkWrite(); err != nil {
		return err
	}
	if key == "" {
		return ErrEmptyKey
	}
	ts := normalizeTags(tags)
	tx.pending[key] = &pendingDoc{body: append([]byte(nil), body...), tags: ts}
	tx.muts = append(tx.muts, dbMutation{typ: framePut, key: key,
		body: append([]byte(nil), body...), newTags: append([]string(nil), ts...)})
	return nil
}

// Delete removes a document and all of its tag references. Deleting a missing
// document is a no-op.
func (tx *Tx) Delete(key string) error {
	if err := tx.checkWrite(); err != nil {
		return err
	}
	if _, _, ok := tx.effective(key); !ok {
		return nil
	}
	tx.pending[key] = &pendingDoc{deleted: true}
	tx.muts = append(tx.muts, dbMutation{typ: frameDelete, key: key})
	return nil
}

// TagAdd attaches a tag value to a document. The document must exist.
func (tx *Tx) TagAdd(key, tag string) error {
	if err := tx.checkWrite(); err != nil {
		return err
	}
	body, tags, ok := tx.effective(key)
	if !ok {
		return ErrNotFound
	}
	if containsStr(tags, tag) {
		return nil
	}
	tags = append(tags, tag)
	sortStrings(tags)
	tx.pending[key] = &pendingDoc{body: body, tags: tags}
	tx.muts = append(tx.muts, dbMutation{typ: frameTagAdd, key: key, tag: tag})
	return nil
}

// TagRemove detaches a tag value from a document. Removing an absent tag is a
// no-op; the document must still exist.
func (tx *Tx) TagRemove(key, tag string) error {
	if err := tx.checkWrite(); err != nil {
		return err
	}
	body, tags, ok := tx.effective(key)
	if !ok {
		return ErrNotFound
	}
	if !containsStr(tags, tag) {
		return nil
	}
	i := indexStr(tags, tag)
	tags = append(append([]string(nil), tags[:i]...), tags[i+1:]...)
	tx.pending[key] = &pendingDoc{body: body, tags: tags}
	tx.muts = append(tx.muts, dbMutation{typ: frameTagRemove, key: key, tag: tag})
	return nil
}

// ReplaceTags sets the exact tag set of an existing document.
func (tx *Tx) ReplaceTags(key string, tags []string) error {
	if err := tx.checkWrite(); err != nil {
		return err
	}
	body, old, ok := tx.effective(key)
	if !ok {
		return ErrNotFound
	}
	next := normalizeTags(tags)
	added, removed := diffSorted(old, next)
	for _, tg := range removed {
		tx.muts = append(tx.muts, dbMutation{typ: frameTagRemove, key: key, tag: tg})
	}
	for _, tg := range added {
		tx.muts = append(tx.muts, dbMutation{typ: frameTagAdd, key: key, tag: tg})
	}
	tx.pending[key] = &pendingDoc{body: body, tags: next}
	return nil
}

// TagsOf returns the (sorted) tag values attached to a document.
func (tx *Tx) TagsOf(key string) ([]string, bool, error) {
	if tx.closed {
		return nil, false, ErrTxClosed
	}
	_, tags, ok := tx.effective(key)
	if !ok {
		return nil, false, nil
	}
	return tags, true, nil
}

// Count returns the number of live documents visible to the transaction.
func (tx *Tx) Count() (int, error) {
	if tx.closed {
		return 0, ErrTxClosed
	}
	n := tx.state.docs
	for k, p := range tx.pending {
		_, existed := tGet(tx.state.primary, k)
		if p.deleted && existed {
			n--
		} else if !p.deleted && !existed {
			n++
		}
	}
	return n, nil
}

// All iterates every live document (key, body) in ascending key order.
func (tx *Tx) All() iter.Seq2[string, []byte] {
	return tx.Range("", "")
}

// Prefix iterates documents whose key starts with p.
func (tx *Tx) Prefix(p string) iter.Seq2[string, []byte] {
	if tx.closed {
		return func(yield func(string, []byte) bool) {}
	}
	lo, hi := prefixRange(p)
	return tx.iterateKeys(&lo, hi, true)
}

// Range iterates live documents with lo <= key <= hi. Empty bounds are open.
func (tx *Tx) Range(lo, hi string) iter.Seq2[string, []byte] {
	if tx.closed {
		return func(yield func(string, []byte) bool) {}
	}
	var loP, hiP *string
	if lo != "" {
		loP = &lo
	}
	if hi != "" {
		hiP = &hi
	}
	return tx.iterateKeys(loP, hiP, false)
}

// iterateKeys walks the primary treap within [lo, hi] (or [lo, hi) when
// hiExclusive), merging in overlay-only keys.
func (tx *Tx) iterateKeys(lo, hi *string, hiExclusive bool) iter.Seq2[string, []byte] {
	return func(yield func(string, []byte) bool) {
		seen := make(map[string]struct{})
		scan := tAscend(tx.state.primary, lo, hi)
		if hiExclusive {
			scan = tAscendExclusiveHi(tx.state.primary, lo, hi)
		}
		for k := range scan {
			seen[k] = struct{}{}
			body, _, ok := tx.effective(k)
			if !ok {
				continue
			}
			if !yield(k, body) {
				return
			}
		}
		// Overlay-only keys (inserts not present in the snapshot).
		var extra []string
		for k := range tx.pending {
			if _, dup := seen[k]; dup {
				continue
			}
			if !inRange(k, lo, hi, hiExclusive) {
				continue
			}
			extra = append(extra, k)
		}
		sort.Strings(extra)
		for _, k := range extra {
			body, _, ok := tx.effective(k)
			if !ok {
				continue
			}
			if !yield(k, body) {
				return
			}
		}
	}
}

func inRange(k string, lo, hi *string, hiExclusive bool) bool {
	if lo != nil && k < *lo {
		return false
	}
	if hi != nil {
		if hiExclusive {
			if k >= *hi {
				return false
			}
		} else if k > *hi {
			return false
		}
	}
	return true
}

// TagDocs iterates (key, body) of every live document carrying the exact tag
// value. The secondary treap drives the scan; the write overlay only adjusts
// membership, so it stays index-assisted rather than table-scanning.
func (tx *Tx) TagDocs(tag string) iter.Seq2[string, []byte] {
	if tx.closed {
		return func(yield func(string, []byte) bool) {}
	}
	lo := tagKey{tag: tag, key: ""}
	var hiP *tagKey
	if _, hiTag := prefixRange(tag); hiTag != nil {
		h := tagKey{tag: *hiTag, key: ""}
		hiP = &h
	}
	return func(yield func(string, []byte) bool) {
		seen := make(map[string]struct{})
		for tk := range tAscendExclusiveHi(tx.state.tags, &lo, hiP) {
			if tk.tag != tag {
				return
			}
			seen[tk.key] = struct{}{}
			body, tags, ok := tx.effective(tk.key)
			if ok && containsStr(tags, tag) {
				if !yield(tk.key, body) {
					return
				}
			}
		}
		var extra []string
		for k, p := range tx.pending {
			if _, dup := seen[k]; dup {
				continue
			}
			if p.deleted {
				continue
			}
			if containsStr(p.tags, tag) {
				extra = append(extra, k)
			}
		}
		sort.Strings(extra)
		for _, k := range extra {
			body, tags, ok := tx.effective(k)
			if ok && containsStr(tags, tag) {
				if !yield(k, body) {
					return
				}
			}
		}
	}
}

// TagList lists distinct tag values with the given prefix, reflecting both the
// snapshot and the transaction's own tag changes.
func (tx *Tx) TagList(prefix string) iter.Seq[string] {
	if tx.closed {
		return func(yield func(string) bool) {}
	}
	return func(yield func(string) bool) {
		set := make(map[string]struct{})
		for k := range tx.All() {
			_, tags, ok := tx.effective(k)
			if !ok {
				continue
			}
			for _, tg := range tags {
				if strings.HasPrefix(tg, prefix) {
					set[tg] = struct{}{}
				}
			}
		}
		out := make([]string, 0, len(set))
		for tg := range set {
			out = append(out, tg)
		}
		sort.Strings(out)
		for _, tg := range out {
			if !yield(tg) {
				return
			}
		}
	}
}

// Commit atomically appends and publishes the buffered mutations. On error the
// transaction is still finished; its snapshot is released either way.
func (tx *Tx) Commit() error {
	if tx.closed {
		return ErrTxClosed
	}
	tx.closed = true
	defer tx.db.wm.release(tx.tok)
	if !tx.mutable {
		return nil
	}
	if len(tx.muts) == 0 {
		return nil
	}
	return tx.db.commit(tx)
}

// Rollback discards buffered mutations and releases the snapshot. Safe to call
// after Commit.
func (tx *Tx) Rollback() {
	if tx.closed {
		return
	}
	tx.closed = true
	tx.db.wm.release(tx.tok)
}

func normalizeTags(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	out := append([]string(nil), in...)
	sort.Strings(out)
	dedup := out[:0]
	for i, t := range out {
		if i > 0 && t == out[i-1] {
			continue
		}
		dedup = append(dedup, t)
	}
	return dedup
}
