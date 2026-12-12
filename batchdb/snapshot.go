package batchdb

import (
	"runtime"
	"sync"
)

// Snapshot is an immutable read view identified by a sequence number. It sees
// exactly the batches that were signed for when it was opened and never sees
// later writes.
//
// Snapshots do not pin table files. Instead, while a snapshot is open,
// compaction retains the one version of each sample this snapshot can see (its
// "floor"), so maintenance can rewrite tables and free everything else even
// though an old report is open. A snapshot reads through the current version
// with its sequence as a filter, which is what makes a report paged from start
// to end see a stable picture while other users keep committing.
type Snapshot struct {
	db    *DB
	snap  uint64
	base  uint64 // base sequence, registered in db.snapBase while open
	claim *snapClaim
}

// snapClaim owns one snapshot's registration in db.snapBase and releases it at
// most once.
type snapClaim struct {
	db    *DB
	base  uint64
	mu    sync.Mutex
	freed bool
}

func (c *snapClaim) release() {
	c.mu.Lock()
	if c.freed {
		c.mu.Unlock()
		return
	}
	c.freed = true
	c.mu.Unlock()
	db := c.db
	db.mu.Lock()
	if db.snapBase[c.base] <= 1 {
		delete(db.snapBase, c.base)
	} else {
		db.snapBase[c.base]--
	}
	db.snapEpoch++
	db.mu.Unlock()
}

// Snapshot opens a read view at the newest signed-for sequence.
func (db *DB) Snapshot() (*Snapshot, error) {
	db.mu.Lock()
	defer db.mu.Unlock()
	if db.closed {
		return nil, ErrClosed
	}
	if db.failed != nil {
		return nil, db.failed
	}
	base := db.published.Load()
	db.snapBase[base]++
	db.snapEpoch++
	claim := &snapClaim{db: db, base: base}
	sn := &Snapshot{db: db, snap: base<<seqShift | seqAll, base: base, claim: claim}
	// A snapshot dropped without Close would otherwise hold its floor forever.
	// The cleanup is a backstop; Close is the normal path and both go through
	// the claim so the floor is released exactly once.
	runtime.AddCleanup(sn, func(c *snapClaim) { c.release() }, claim)
	return sn, nil
}

// Seq is the newest base sequence visible in this snapshot.
func (sn *Snapshot) Seq() uint64 { return sn.base }

// Close releases the snapshot's floor claim. It is safe to call more than
// once.
func (sn *Snapshot) Close() { sn.claim.release() }

func (sn *Snapshot) alive() error {
	sn.claim.mu.Lock()
	defer sn.claim.mu.Unlock()
	if sn.claim.freed {
		return ErrClosed
	}
	return nil
}

// pinCurrent takes a read pin on every table of the current version for one
// read. A table that leaves the current version while pinned is unlinked only
// after its last pin is released, so the open-but-unlinked file stays readable.
func (db *DB) pinCurrent() ([]*table, []*memTable) {
	db.mu.Lock()
	defer db.mu.Unlock()
	tables := db.ver.tables()
	for _, t := range tables {
		t.refs++
	}
	mems := make([]*memTable, 0, 1+len(db.imm))
	mems = append(mems, db.imm...)
	mems = append(mems, db.mem)
	return tables, mems
}

func (db *DB) unpin(tables []*table) {
	db.mu.Lock()
	defer db.mu.Unlock()
	for _, t := range tables {
		t.refs--
		if t.refs == 0 && t.obsolete {
			db.destroyTableLocked(t)
		}
	}
}

func itersFor(tables []*table, mems []*memTable) []iterator {
	out := make([]iterator, 0, len(tables)+len(mems))
	for _, t := range tables {
		out = append(out, t.newIter())
	}
	for _, m := range mems {
		out = append(out, m.iter())
	}
	return out
}

// GetSample returns the newest visible version of one sample, or false if the
// sample does not exist (or was voided) in this snapshot.
func (sn *Snapshot) GetSample(id BatchID, no SampleNo) (Sample, bool, error) {
	if err := sn.alive(); err != nil {
		return Sample{}, false, err
	}
	tables, mems := sn.db.pinCurrent()
	defer sn.db.unpin(tables)
	it := newVisibleIter(newMergeIter(itersFor(tables, mems)), sn.snap)
	key := makeSampleKey(nil, id, no)
	it.SeekGE(key)
	if !it.Valid() || !sameBytes(it.Key(), key) {
		return Sample{}, false, nil
	}
	s := decodeSample(it.Key(), it.Value(), it.Seq())
	if s.Kind == KindVoided {
		return Sample{}, false, nil
	}
	return s, true, nil
}

// GetBatch returns a batch header.
func (sn *Snapshot) GetBatch(id BatchID) (BatchInfo, bool, error) {
	if err := sn.alive(); err != nil {
		return BatchInfo{}, false, err
	}
	tables, mems := sn.db.pinCurrent()
	defer sn.db.unpin(tables)
	it := newVisibleIter(newMergeIter(itersFor(tables, mems)), sn.snap)
	key := makeBatchKey(nil, id)
	it.SeekGE(key)
	if !it.Valid() || !sameBytes(it.Key(), key) {
		return BatchInfo{}, false, nil
	}
	_, _, at, ok := decodeValue(it.Value())
	if !ok {
		return BatchInfo{}, false, ErrCorrupt
	}
	return BatchInfo{ID: id, CreatedAt: at, Seq: it.Seq()}, true, nil
}

func sameBytes(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func decodeSample(key, value []byte, seq uint64) Sample {
	id, no, _ := parseSampleKey(key)
	kind, weight, at, _ := decodeValue(value)
	return Sample{Batch: id, No: no, Weight: weight, Kind: kind, At: at, Seq: seq}
}

// SampleKey addresses one sample globally: batches ascending, then sample
// numbers ascending.
type SampleKey struct {
	Batch BatchID
	No    SampleNo
}

// Samples returns a cursor over the visible samples of one batch in sample
// number order. A cursor pins its tables until it is exhausted or closed.
func (sn *Snapshot) Samples(id BatchID) *SampleCursor {
	start := makeSampleKey(nil, id, 0)
	end := makeSampleKey(nil, id+1, 0)
	return sn.cursor(start, end, false)
}

// AllSamples returns a cursor over every visible sample, ordered by batch and
// sample number.
func (sn *Snapshot) AllSamples() *SampleCursor {
	return sn.cursor([]byte{prefixSample}, []byte{prefixSample + 1}, true)
}

// ScanSamples returns up to limit visible samples starting at from (inclusive)
// and whether more remain after the returned page.
func (sn *Snapshot) ScanSamples(from SampleKey, limit int) ([]Sample, bool, error) {
	if limit <= 0 {
		return nil, false, ErrInvalid
	}
	cur := sn.cursor(makeSampleKey(nil, from.Batch, from.No), []byte{prefixSample + 1}, false)
	defer cur.Close()
	out := make([]Sample, 0, limit)
	for len(out) < limit {
		s, ok := cur.Next()
		if !ok {
			break
		}
		out = append(out, s)
	}
	if err := cur.Err(); err != nil {
		return nil, false, err
	}
	return out, cur.Peek(), nil
}

func (sn *Snapshot) cursor(start, end []byte, prefix bool) *SampleCursor {
	tables, mems := sn.db.pinCurrent()
	it := newVisibleIter(newMergeIter(itersFor(tables, mems)), sn.snap)
	if prefix {
		it.SeekPrefix(start)
	} else {
		it.SeekGE(start)
	}
	c := &SampleCursor{sn: sn, it: it, tables: tables, end: end}
	// Backstop: a cursor abandoned before exhaustion still releases its pins
	// once collected. The pin set is tracked separately so an explicit Close
	// and the cleanup can never both unpin.
	pins := &cursorPins{tables: tables, db: sn.db}
	c.pins = pins
	runtime.AddCleanup(c, func(p *cursorPins) { p.release() }, pins)
	return c
}

// SampleCursor walks visible samples in key order. It skips voided samples
// unless IncludeVoided was called. Call Close when abandoning a cursor before
// it is exhausted.
// cursorPins owns one cursor's table pins and releases them at most once.
type cursorPins struct {
	db     *DB
	tables []*table
	mu     sync.Mutex
	freed  bool
}

func (p *cursorPins) release() {
	p.mu.Lock()
	if p.freed {
		p.mu.Unlock()
		return
	}
	p.freed = true
	p.mu.Unlock()
	p.db.unpin(p.tables)
}

type SampleCursor struct {
	sn            *Snapshot
	it            *visibleIter
	tables        []*table
	pins          *cursorPins
	end           []byte
	includeVoided bool
	cur           Sample
	has           bool
	peeked        bool
	err           error
	done          bool
}

// IncludeVoided makes the cursor yield voided samples too. Call before Next.
func (c *SampleCursor) IncludeVoided() *SampleCursor {
	c.includeVoided = true
	c.peeked = false
	return c
}

// Close releases the cursor's pins early. It is safe to call more than once.
func (c *SampleCursor) Close() {
	if c.pins != nil {
		c.pins.release()
		c.pins = nil
	}
}

// Next returns the next sample in the cursor's range.
func (c *SampleCursor) Next() (Sample, bool) {
	if c.done || c.err != nil {
		return Sample{}, false
	}
	if c.peeked {
		c.peeked = false
		return c.cur, true
	}
	c.cur, c.has = c.advance()
	return c.cur, c.has
}

// Peek reports whether another sample is available without consuming it.
func (c *SampleCursor) Peek() bool {
	if c.done || c.err != nil {
		return false
	}
	if c.peeked {
		return c.has
	}
	c.cur, c.has = c.advance()
	c.peeked = true
	return c.has
}

// Sample returns the last yielded sample.
func (c *SampleCursor) Sample() Sample { return c.cur }

func (c *SampleCursor) advance() (Sample, bool) {
	for {
		if !c.it.Valid() {
			c.done = true
			c.Close()
			return Sample{}, false
		}
		key := c.it.Key()
		if compareKey(key, c.end) >= 0 || len(key) != sampleKeyLen {
			c.done = true
			c.Close()
			return Sample{}, false
		}
		s := decodeSample(key, c.it.Value(), c.it.Seq())
		c.it.Next()
		if s.Kind == KindVoided && !c.includeVoided {
			continue
		}
		return s, true
	}
}

func compareKey(a, b []byte) int {
	n := len(a)
	if len(b) < n {
		n = len(b)
	}
	for i := 0; i < n; i++ {
		if a[i] != b[i] {
			if a[i] < b[i] {
				return -1
			}
			return 1
		}
	}
	switch {
	case len(a) < len(b):
		return -1
	case len(a) > len(b):
		return 1
	}
	return 0
}

// Err reports the first iteration error, if any (a corrupt block, say).
func (c *SampleCursor) Err() error {
	if c.err != nil {
		return c.err
	}
	if c.it == nil {
		return nil
	}
	if mi, ok := c.it.src.(*mergeIter); ok {
		for _, child := range mi.iters {
			if e, ok := child.(interface{ Err() error }); ok {
				if err := e.Err(); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
