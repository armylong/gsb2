package catalog

import (
	"bytes"
	"fmt"
)

// commit applies a set of edits as one atomic publication. The caller holds
// wmu.
//
// The new pages are written above the published allocator mark (so no page a
// retained version can reach is touched), synced, then the new superblock
// goes into the inactive slot and is synced. The version only becomes
// addressable after that second sync.
func (e *Engine) commit(edits []editOp, recordsDelta, batchesDelta int64) (uint64, error) {
	if err := normalizeEdits(edits); err != nil {
		return 0, err
	}
	for _, op := range edits {
		if len(op.key) > MaxKeySize {
			return 0, fmt.Errorf("%w: key length %d", ErrBadKey, len(op.key))
		}
		if len(op.val) > MaxValueSize {
			return 0, ErrEntryTooLarge
		}
	}

	cur := e.versions[len(e.versions)-1]
	gen := e.cur.gen
	fr := e.files[gen]
	if fr == nil {
		return 0, fmt.Errorf("catalog: generation %d file is missing", gen)
	}
	t := &txn{e: e, fr: fr, gen: gen, next: e.cur.nextPage}
	root, err := t.applyEdits(cur, edits)
	if err != nil {
		return 0, err
	}

	if !e.noSync {
		if err := fr.f.Sync(); err != nil {
			return 0, err
		}
	}
	if err := e.hit(StagePagesync); err != nil {
		return 0, err
	}

	// Page accounting: new pages written minus pages that the old tree
	// referenced and the new tree does not. t.wrote counts only new pages;
	// reachable count is recomputed on compaction, and tracked incrementally
	// here for the stats view.
	rec := superRecord{
		seq:      e.cur.seq + 1,
		root:     root,
		nextPage: t.next,
		pages:    addSat(e.cur.pages, int64(t.wrote-t.replaced)),
		records:  addSat(e.cur.records, recordsDelta),
		batches:  addSat(e.cur.batches, batchesDelta),
		opID:     e.cur.opID + 1,
		gen:      gen,
	}
	// The new superblock goes into the slot that is not current, so the old
	// state stays readable until the flip is durable. CrashHook fires after
	// the write but before the in-memory view changes; a real crash here
	// would leave whichever slot reached the disk, and the higher valid
	// sequence wins uniformly on reopen.
	slot := 1 - e.supSlot
	if err := writeSuperAt(fr.f, slot, rec); err != nil {
		return 0, err
	}
	if err := e.hit(StageSuper); err != nil {
		return 0, err
	}
	if !e.noSync {
		if err := fr.f.Sync(); err != nil {
			return 0, err
		}
	}

	e.cur = rec
	e.supSlot = slot
	e.rmu.Lock()
	e.installVersionLocked()
	e.rmu.Unlock()
	if err := e.hit(StagePublished); err != nil {
		return 0, err
	}
	e.maybeCompactLocked()
	return rec.seq, nil
}

func (e *Engine) hit(stage string) error {
	if e.hook == nil {
		return nil
	}
	return e.hook(stage)
}

func addSat(v uint64, d int64) uint64 {
	if d >= 0 {
		return v + uint64(d)
	}
	u := uint64(-d)
	if u > v {
		return 0
	}
	return v - u
}

// ---- operations ----

// CreateBatch registers a batch and inserts all its records in one commit. If
// any code already exists, nothing is created and no existing record changes.
func (e *Engine) CreateBatch(id, name string, recs []NewRecord) (uint64, error) {
	if err := validateBatchID(id); err != nil {
		return 0, err
	}
	if len(name) > maxBatchName {
		return 0, fmt.Errorf("%w: name longer than %d bytes", ErrBadBatch, maxBatchName)
	}
	e.wmu.Lock()
	defer e.wmu.Unlock()
	if err := e.closedErr(); err != nil {
		return 0, err
	}
	cur := e.versions[len(e.versions)-1]
	if _, ok, err := cur.get(batchKey(id)); err != nil {
		return 0, err
	} else if ok {
		return 0, ErrBatchExists
	}

	seen := make(map[string]struct{}, len(recs))
	edits := make([]editOp, 0, 2*len(recs)+1)
	for _, r := range recs {
		if err := validateCode(r.Code); err != nil {
			return 0, err
		}
		if len(r.Payload) > MaxValueSize-2-len(id) {
			return 0, fmt.Errorf("%w: payload for %q", ErrEntryTooLarge, r.Code)
		}
		if _, dup := seen[r.Code]; dup {
			return 0, fmt.Errorf("%w: %q repeated in the batch", ErrCodeExists, r.Code)
		}
		seen[r.Code] = struct{}{}
		if _, ok, err := cur.get(recordKey(r.Code)); err != nil {
			return 0, err
		} else if ok {
			return 0, fmt.Errorf("%w: %q", ErrCodeExists, r.Code)
		}
		edits = append(edits,
			setOp(recordKey(r.Code), encodeRecordVal(id, r.Payload)),
			setOp(membershipKey(id, r.Code), nil),
		)
	}
	seq := e.cur.seq + 1
	edits = append(edits, setOp(batchKey(id), encodeBatchVal(Batch{ID: id, Name: name, Count: len(recs), CreatedSeq: seq})))
	return e.commit(edits, int64(len(recs)), 1)
}

// SwapCodes exchanges the ownership of the named codes between two batches.
//
// Each pair names a code currently owned by batch A and a code currently owned
// by batch B. The whole set is validated before anything changes and applied
// in one commit, so a reader sees either none of the exchange or all of it,
// and a batch-wide exchange gives exactly the same result as performing each
// pair in a separate call on an otherwise idle store.
func (e *Engine) SwapCodes(batchA, batchB string, pairs []CodePair) (uint64, error) {
	if err := validateBatchID(batchA); err != nil {
		return 0, err
	}
	if err := validateBatchID(batchB); err != nil {
		return 0, err
	}
	if batchA == batchB {
		return 0, fmt.Errorf("%w: both sides name batch %q", ErrBadSwap, batchA)
	}
	if len(pairs) == 0 {
		return 0, fmt.Errorf("%w: no pairs", ErrBadSwap)
	}
	e.wmu.Lock()
	defer e.wmu.Unlock()
	if err := e.closedErr(); err != nil {
		return 0, err
	}
	cur := e.versions[len(e.versions)-1]
	for _, id := range []string{batchA, batchB} {
		if _, ok, err := cur.get(batchKey(id)); err != nil {
			return 0, err
		} else if !ok {
			return 0, fmt.Errorf("%w: %q", ErrBatchAbsent, id)
		}
	}

	// Read and validate everything before emitting any edit.
	type entry struct {
		codeA, codeB       string
		payloadA, payloadB []byte
	}
	entries := make([]entry, 0, len(pairs))
	seen := make(map[string]struct{}, 2*len(pairs))
	for _, p := range pairs {
		if err := validateCode(p.InBatchA); err != nil {
			return 0, err
		}
		if err := validateCode(p.InBatchB); err != nil {
			return 0, err
		}
		if p.InBatchA == p.InBatchB {
			return 0, fmt.Errorf("%w: code %q appears on both sides", ErrBadSwap, p.InBatchA)
		}
		for _, c := range []string{p.InBatchA, p.InBatchB} {
			if _, dup := seen[c]; dup {
				return 0, fmt.Errorf("%w: code %q named more than once", ErrBadSwap, c)
			}
			seen[c] = struct{}{}
		}
		recA, ok, err := cur.GetRecord(p.InBatchA)
		if err != nil {
			return 0, err
		}
		if !ok {
			return 0, fmt.Errorf("%w: code %q does not exist", ErrBadSwap, p.InBatchA)
		}
		if recA.Batch != batchA {
			return 0, fmt.Errorf("%w: code %q is owned by %q, not %q", ErrBadSwap, p.InBatchA, recA.Batch, batchA)
		}
		recB, ok, err := cur.GetRecord(p.InBatchB)
		if err != nil {
			return 0, err
		}
		if !ok {
			return 0, fmt.Errorf("%w: code %q does not exist", ErrBadSwap, p.InBatchB)
		}
		if recB.Batch != batchB {
			return 0, fmt.Errorf("%w: code %q is owned by %q, not %q", ErrBadSwap, p.InBatchB, recB.Batch, batchB)
		}
		entries = append(entries, entry{
			codeA: p.InBatchA, codeB: p.InBatchB,
			payloadA: append([]byte(nil), recA.Payload...),
			payloadB: append([]byte(nil), recB.Payload...),
		})
	}

	edits := make([]editOp, 0, 6*len(entries))
	for _, en := range entries {
		edits = append(edits,
			setOp(recordKey(en.codeA), encodeRecordVal(batchB, en.payloadA)),
			setOp(recordKey(en.codeB), encodeRecordVal(batchA, en.payloadB)),
			delOp(membershipKey(batchA, en.codeA)),
			delOp(membershipKey(batchB, en.codeB)),
			setOp(membershipKey(batchB, en.codeA), nil),
			setOp(membershipKey(batchA, en.codeB), nil),
		)
	}
	return e.commit(edits, 0, 0)
}

// DeleteBatch removes a batch, all of its records, and its membership index
// in one commit.
func (e *Engine) DeleteBatch(id string) (uint64, error) {
	if err := validateBatchID(id); err != nil {
		return 0, err
	}
	e.wmu.Lock()
	defer e.wmu.Unlock()
	if err := e.closedErr(); err != nil {
		return 0, err
	}
	cur := e.versions[len(e.versions)-1]
	val, ok, err := cur.get(batchKey(id))
	if err != nil {
		return 0, err
	}
	if !ok {
		return 0, fmt.Errorf("%w: %q", ErrBatchAbsent, id)
	}
	if _, err := decodeBatchVal(id, val); err != nil {
		return 0, err
	}

	prefix := membershipPrefix(id)
	it, err := cur.scan(prefix, prefixEnd(prefix))
	if err != nil {
		return 0, err
	}
	var codes []string
	for {
		key, _, ok, err := it.Next()
		if err != nil {
			return 0, err
		}
		if !ok || !bytes.HasPrefix(key, prefix) {
			break
		}
		codes = append(codes, string(key[len(prefix):]))
	}
	edits := make([]editOp, 0, 1+2*len(codes))
	edits = append(edits, delOp(batchKey(id)))
	for _, c := range codes {
		edits = append(edits, delOp(recordKey(c)), delOp(membershipKey(id, c)))
	}
	return e.commit(edits, -int64(len(codes)), -1)
}

// GetRecord looks up a code in this version.
func (v *Version) GetRecord(code string) (Record, bool, error) {
	if err := v.e.closedErr(); err != nil {
		return Record{}, false, err
	}
	if err := validateCode(code); err != nil {
		return Record{}, false, err
	}
	val, ok, err := v.get(recordKey(code))
	if err != nil || !ok {
		return Record{}, false, err
	}
	rec, err := decodeRecordVal(code, val)
	return rec, true, err
}

// GetBatch returns batch metadata.
func (v *Version) GetBatch(id string) (Batch, bool, error) {
	if err := v.e.closedErr(); err != nil {
		return Batch{}, false, err
	}
	val, ok, err := v.get(batchKey(id))
	if err != nil || !ok {
		return Batch{}, false, err
	}
	b, err := decodeBatchVal(id, val)
	return b, true, err
}

// get reads one key from this version.
func (v *Version) get(key []byte) ([]byte, bool, error) {
	if err := v.e.closedErr(); err != nil {
		return nil, false, err
	}
	leafID, err := v.searchLeafID(key)
	if err != nil || leafID == 0 {
		return nil, false, err
	}
	leaf, err := v.page(leafID)
	if err != nil {
		return nil, false, err
	}
	return leaf.lookup(key)
}
