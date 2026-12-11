package catalog

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
)

// Iterator walks a version's keys in order. It keeps the path from the root
// to the current leaf: advancing past the last entry of a leaf moves to the
// next branch entry on the path instead of re-descending from the root. Pages
// are immutable inside a version, so the walk is stable no matter how many
// commits interleave.
type Iterator struct {
	v     *Version
	upper []byte // exclusive; nil means unbounded
	leaf  pageView
	idx   int
	path  []iterFrame
	done  bool
	err   error
}

// iterFrame is one internal page on the current descent path.
type iterFrame struct {
	pv  pageView
	pos int // index of the child currently descended into
}

// scan returns an iterator over keys in [lower, upper); upper may be nil.
func (v *Version) scan(lower, upper []byte) (*Iterator, error) {
	it := &Iterator{v: v, upper: upper}
	if err := it.seek(lower); err != nil {
		return nil, err
	}
	return it, nil
}

// seek positions at the first key >= lower; nil lower starts at the smallest
// key.
func (it *Iterator) seek(lower []byte) error {
	it.path = it.path[:0]
	id := it.v.root
	if id == 0 {
		it.done = true
		return nil
	}
	for {
		pv, err := it.v.page(id)
		if err != nil {
			return err
		}
		if pv.level == 0 {
			it.leaf = pv
			it.idx = 0
			if lower != nil {
				i, _, err := pv.leafSearch(lower)
				if err != nil {
					return err
				}
				it.idx = i
			}
			it.skipEmptyLeaf()
			return nil
		}
		ci := 0
		if lower != nil {
			ci, err = pv.internalChild(lower)
			if err != nil {
				return err
			}
		}
		ent, err := pv.internalAt(ci)
		if err != nil {
			return err
		}
		it.path = append(it.path, iterFrame{pv: pv, pos: ci})
		id = ent.child
	}
}

// skipEmptyLeaf advances past a leaf with no entries. Splits never create
// empty leaves; the guard keeps a malformed page from spinning.
func (it *Iterator) skipEmptyLeaf() {
	for !it.done && it.leaf.nkeys == 0 {
		it.advanceLeaf()
	}
}

// advanceLeaf moves to the next leaf in key order using the saved path.
func (it *Iterator) advanceLeaf() {
	for len(it.path) > 0 {
		top := &it.path[len(it.path)-1]
		if top.pos+1 < int(top.pv.nkeys) {
			top.pos++
			ent, err := top.pv.internalAt(top.pos)
			if err != nil {
				it.err = err
				it.done = true
				return
			}
			it.descend(ent.child)
			return
		}
		it.path = it.path[:len(it.path)-1]
	}
	it.done = true
}

// descend walks from an internal page id down its leftmost edge to a leaf.
func (it *Iterator) descend(id uint64) {
	for {
		pv, err := it.v.page(id)
		if err != nil {
			it.err = err
			it.done = true
			return
		}
		if pv.level == 0 {
			it.leaf = pv
			it.idx = 0
			it.skipEmptyLeaf()
			return
		}
		ent, err := pv.internalAt(0)
		if err != nil {
			it.err = err
			it.done = true
			return
		}
		it.path = append(it.path, iterFrame{pv: pv, pos: 0})
		id = ent.child
	}
}

// Next returns the next key and value. Slices alias cached page bytes and
// must not be mutated.
func (it *Iterator) Next() ([]byte, []byte, bool, error) {
	if it.err != nil {
		return nil, nil, false, it.err
	}
	for !it.done {
		if it.idx < int(it.leaf.nkeys) {
			e, err := it.leaf.leafAt(it.idx)
			if err != nil {
				it.err = err
				return nil, nil, false, err
			}
			if it.upper != nil && bytes.Compare(e.key, it.upper) >= 0 {
				it.done = true
				return nil, nil, false, nil
			}
			it.idx++
			return e.key, e.val, true, nil
		}
		it.advanceLeaf()
	}
	return nil, nil, false, nil
}

// ---- listing ----

// CursorToken is a serialisable paging position: the version it is pinned to
// and the last record code delivered.
type CursorToken struct {
	Seq     uint64 `json:"seq"`
	LastKey string `json:"last"`
	Prefix  string `json:"prefix,omitempty"`
	Batch   string `json:"batch,omitempty"`
}

// Encode renders the token as an opaque URL-safe string.
//
// Layout: sequence (8 bytes), batch length (4), prefix length (4), then the
// batch, prefix, and last-key bytes in that order.
func (c *CursorToken) Encode() string {
	raw := make([]byte, 16, 16+len(c.Batch)+len(c.Prefix)+len(c.LastKey))
	binary.LittleEndian.PutUint64(raw[0:8], c.Seq)
	binary.LittleEndian.PutUint32(raw[8:12], uint32(len(c.Batch)))
	binary.LittleEndian.PutUint32(raw[12:16], uint32(len(c.Prefix)))
	raw = append(raw, []byte(c.Batch)...)
	raw = append(raw, []byte(c.Prefix)...)
	raw = append(raw, []byte(c.LastKey)...)
	return base64.RawURLEncoding.EncodeToString(raw)
}

// DecodeCursorToken parses a token produced by Encode.
func DecodeCursorToken(s string) (*CursorToken, error) {
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil || len(raw) < 16 {
		return nil, fmt.Errorf("catalog: malformed cursor token")
	}
	blen := int(binary.LittleEndian.Uint32(raw[8:12]))
	plen := int(binary.LittleEndian.Uint32(raw[12:16]))
	if blen < 0 || plen < 0 || blen > len(raw)-16 || plen > len(raw)-16-blen {
		return nil, fmt.Errorf("catalog: malformed cursor token")
	}
	return &CursorToken{
		Seq:     binary.LittleEndian.Uint64(raw[0:8]),
		Batch:   string(raw[16 : 16+blen]),
		Prefix:  string(raw[16+blen : 16+blen+plen]),
		LastKey: string(raw[16+blen+plen:]),
	}, nil
}

// Page is one page of a listing.
type Page struct {
	Items   []Record
	Next    *CursorToken // nil when the listing is exhausted
	Seq     uint64       // version the page was read from
	HasMore bool
}

// ListOptions selects a listing.
type ListOptions struct {
	// Prefix restricts the listing to record codes with this prefix.
	Prefix string
	// Batch restricts the listing to records owned by this batch.
	Batch string
	// Limit is the page size. Zero means 100; the maximum is 1000.
	Limit int
	// Cursor resumes an earlier listing against the version it pinned.
	Cursor *CursorToken
}

// List returns one page of records.
//
// A fresh listing pins the current version. A resumed listing pins the version
// named by its cursor; if that version has been retired it returns
// ErrVersionRetired instead of quietly switching to a newer version. This is
// what keeps a page turn from skipping, repeating, or mixing in records from a
// later batch exchange.
func (e *Engine) List(opts ListOptions) (*Page, error) {
	if err := e.closedErr(); err != nil {
		return nil, err
	}
	limit := opts.Limit
	if limit <= 0 {
		limit = 100
	}
	if limit > 1000 {
		limit = 1000
	}

	var v *Version
	prefix := opts.Prefix
	batch := opts.Batch
	lowerIsBound := false
	var lower []byte

	if opts.Cursor != nil {
		c := opts.Cursor
		v, _ = e.AtSeq(c.Seq)
		if v == nil {
			return nil, ErrVersionRetired
		}
		if prefix == "" {
			prefix = c.Prefix
		}
		if batch == "" {
			batch = c.Batch
		}
		lower = keySuccessor(recordKey(c.LastKey))
		lowerIsBound = true
	} else {
		v = e.Current()
	}
	if err := validateCode(prefix); prefix != "" && err != nil {
		return nil, err
	}

	var lo, hi []byte
	if prefix != "" {
		lo = recordKey(prefix)
		hi = prefixEnd(recordKey(prefix))
	} else {
		lo = recordPrefix()
		hi = prefixEnd(recordPrefix())
	}
	if lowerIsBound && bytes.Compare(lower, lo) > 0 {
		lo = lower
	}
	it, err := v.scan(lo, hi)
	if err != nil {
		return nil, err
	}

	p := &Page{Seq: v.seq}
	for len(p.Items) < limit {
		key, val, ok, err := it.Next()
		if err != nil {
			return nil, err
		}
		if !ok {
			break
		}
		if len(key) < 2 || key[0] != tagRecord {
			continue
		}
		code := string(key[1:])
		if prefix != "" && !hasPrefixString(code, prefix) {
			break
		}
		rec, err := decodeRecordVal(code, val)
		if err != nil {
			return nil, err
		}
		if batch != "" && rec.Batch != batch {
			continue
		}
		p.Items = append(p.Items, rec)
		p.Next = &CursorToken{Seq: v.seq, LastKey: code, Prefix: prefix, Batch: batch}
	}
	if len(p.Items) == limit {
		// Decide whether a further page exists using the same pinned iterator.
		if _, _, ok, err := it.Next(); err != nil {
			return nil, err
		} else if ok {
			p.HasMore = true
		} else {
			p.Next = nil
		}
	} else {
		p.Next = nil
	}
	if !p.HasMore {
		p.Next = nil
	}
	return p, nil
}

func hasPrefixString(s, prefix string) bool {
	return len(s) >= len(prefix) && s[:len(prefix)] == prefix
}
