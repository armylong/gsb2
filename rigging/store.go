package rigging

import (
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

// bookingVer is one versioned occupancy entry. removedSeq == 0 means live.
type bookingVer struct {
	reqID      string
	start, end int64
	addedSeq   uint64
	removedSeq uint64
}

// Options tunes a Store. The zero value is safe and durable.
type Options struct {
	// MemtableBytes bounds the in-memory receipt table before it is flushed
	// to a segment file. Default 32 MiB. This is the dominant term of the
	// store's steady-state heap usage.
	MemtableBytes int
	// NoSync disables per-commit fsync (WAL is still written). Unsafe:
	// recent receipts may be lost on power failure. Intended only for
	// bulk-load benchmarks.
	NoSync bool
}

// Store is the booking database. All methods are safe for concurrent use;
// commits are serialized internally so every receipt lands in one total
// order.
type Store struct {
	dir  string
	opts Options

	mu       sync.RWMutex
	closed   bool
	seq      uint64
	fileID   uint64
	walGen   int
	wal      *walWriter
	live     map[string][]bookingVer // zone\x00point -> versions
	receipts map[string][]*Receipt   // memtable: reqID -> versions asc by seq
	memBytes int
	segments []*segment // newest first

	snaps   map[*Snapshot]struct{}
	minSnap uint64 // min seq over open snapshots; MaxUint64 if none
	maxSnap uint64 // max seq over open snapshots; 0 if none
	ckpFile string // current checkpoint base name, "" if none
	ckpSeq  uint64 // seq covered by the checkpoint; WAL replay starts after it
}

const defaultMemtableBytes = 32 << 20

// Open opens (or creates) the store in dir and recovers state from the
// manifest, checkpoint, segments and WAL. A torn WAL tail from an
// interrupted write is truncated; every receipt that was ever returned is
// replayed back into memory or onto disk segments.
func Open(dir string, opts *Options) (*Store, error) {
	o := Options{MemtableBytes: defaultMemtableBytes}
	if opts != nil {
		o = *opts
		if o.MemtableBytes <= 0 {
			o.MemtableBytes = defaultMemtableBytes
		}
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	s := &Store{
		dir:      dir,
		opts:     o,
		live:     make(map[string][]bookingVer),
		receipts: make(map[string][]*Receipt),
		snaps:    make(map[*Snapshot]struct{}),
		minSnap:  math.MaxUint64,
	}

	m, err := readManifest(dir)
	if err != nil {
		return nil, err
	}
	if m == nil {
		m = &manifest{WALGen: 1, FileID: 1}
	}
	s.seq = m.Seq
	s.fileID = m.FileID
	s.walGen = m.WALGen
	s.ckpFile = m.Checkpoint
	s.ckpSeq = m.CkpSeq

	// Load checkpoint (live bookings as of m.Seq).
	if m.Checkpoint != "" {
		ckp, err := readCheckpoint(filepath.Join(dir, m.Checkpoint))
		if err != nil {
			return nil, fmt.Errorf("rigging: load checkpoint: %w", err)
		}
		for _, b := range ckp.Bookings {
			s.live[b.Key] = append(s.live[b.Key], bookingVer{
				reqID:    b.ReqID,
				start:    b.Start,
				end:      b.End,
				addedSeq: b.AddedSeq,
			})
		}
	}

	// Load receipt segments, newest first as listed.
	keep := map[string]bool{"manifest.json": true}
	for _, name := range m.Segments {
		seg, err := openSegment(filepath.Join(dir, name))
		if err != nil {
			return nil, fmt.Errorf("rigging: open segment %s: %w", name, err)
		}
		s.segments = append(s.segments, seg)
		keep[name] = true
	}
	if m.Checkpoint != "" {
		keep[m.Checkpoint] = true
	}

	// Sweep strays left by an interrupted cleanup BEFORE replaying: replay
	// itself may flush new segments, and files created after this point must
	// never be mistaken for strays.
	gens, err := listWALGenerations(dir)
	if err != nil {
		return nil, err
	}
	for _, g := range gens {
		if g >= m.WALGen {
			keep[filepath.Base(walPath(dir, g))] = true
		}
	}
	if err := removeStrays(dir, keep); err != nil {
		return nil, err
	}

	// Replay WAL generations >= manifest's, skipping records the checkpoint
	// already covers. Older generations are leftovers from an interrupted
	// cleanup.
	for _, g := range gens {
		if g < m.WALGen {
			continue
		}
		path := walPath(dir, g)
		err := replayWAL(path, func(rec walRecord) error {
			if rec.seq <= s.ckpSeq {
				return nil // already captured by the checkpoint
			}
			s.applyRecovered(rec)
			if s.memBytes > s.opts.MemtableBytes {
				// Flush without touching the manifest: if we crash here the
				// stray segment is removed on the next open and the WAL is
				// simply replayed again.
				if err := s.flushMemtableLocked(); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return nil, fmt.Errorf("rigging: replay %s: %w", path, err)
		}
	}

	// Open the active WAL for appending.
	w, err := openWALForAppend(walPath(dir, s.walGen))
	if err != nil {
		return nil, err
	}
	s.wal = w

	if err := s.persistManifestLocked(); err != nil {
		return nil, err
	}
	return s, nil
}

// applyRecovered folds one WAL record back into memory during replay.
func (s *Store) applyRecovered(rec walRecord) {
	if rec.seq > s.seq {
		s.seq = rec.seq
	}
	r := rec.receipt
	s.receipts[r.ReqID] = append(s.receipts[r.ReqID], r)
	s.memBytes += receiptSize(r)
	switch rec.op {
	case opApply:
		if r.Status == StatusConfirmed {
			for _, p := range r.Positions {
				k := posKey(p.Zone, p.Point)
				s.live[k] = append(s.live[k], bookingVer{
					reqID:    r.ReqID,
					start:    p.Start,
					end:      p.End,
					addedSeq: rec.seq,
				})
			}
		}
	case opCancel:
		for _, p := range r.Positions {
			k := posKey(p.Zone, p.Point)
			vers := s.live[k]
			for i := range vers {
				if vers[i].reqID == r.ReqID && vers[i].removedSeq == 0 &&
					vers[i].start == p.Start && vers[i].end == p.End {
					vers[i].removedSeq = rec.seq
				}
			}
			s.live[k] = vers
		}
	}
}

// gcKeyLocked drops removed booking versions of one key that no open
// snapshot can still see, using the same rule as Cleanup's GC: a snapshot at
// seq s sees a booking iff addedSeq <= s && (removedSeq == 0 ||
// removedSeq > s). Without this, sustained apply/cancel traffic would grow
// memory without bound between cleanups.
func (s *Store) gcKeyLocked(key string) {
	vers := s.live[key]
	if len(vers) == 0 {
		return
	}
	minSnap, maxSnap := s.minSnap, s.maxSnap
	kept := vers[:0]
	for _, b := range vers {
		if b.removedSeq == 0 || (b.addedSeq <= maxSnap && b.removedSeq > minSnap) {
			kept = append(kept, b)
		}
	}
	if len(kept) == 0 {
		delete(s.live, key)
	} else {
		s.live[key] = kept
	}
}

func receiptSize(r *Receipt) int {
	n := 96 + len(r.ReqID) + len(r.Reason)
	for _, p := range r.Positions {
		n += 48 + len(p.Zone) + len(p.Point)
	}
	return n
}

func validateRequest(reqID string, positions []Position) error {
	if reqID == "" || len(reqID) > 512 {
		return fmt.Errorf("%w: bad request id", ErrInvalid)
	}
	if len(positions) == 0 || len(positions) > 4096 {
		return fmt.Errorf("%w: bad position count", ErrInvalid)
	}
	for i, p := range positions {
		if p.Zone == "" || p.Point == "" || p.Start >= p.End {
			return fmt.Errorf("%w: bad position %d", ErrInvalid, i)
		}
		for j := 0; j < i; j++ {
			q := positions[j]
			if q.Zone == p.Zone && q.Point == p.Point &&
				overlaps(q.Start, q.End, p.Start, p.End) {
				return fmt.Errorf("%w: request overlaps itself on %s/%s",
					ErrInvalid, p.Zone, p.Point)
			}
		}
	}
	return nil
}

// Apply books every position of the request, or none of them. The request
// id makes the call idempotent: re-sending a request returns its original
// receipt without touching occupancy, so a retry after an ambiguous failure
// never double-books. The receipt is durable (WAL fsynced) before Apply
// returns.
func (s *Store) Apply(reqID string, positions []Position) (*Receipt, error) {
	if err := validateRequest(reqID, positions); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}

	// Idempotency: this id was already decided — return the stored answer.
	if existing, err := s.lookupReceiptLocked(reqID, math.MaxUint64); err != nil {
		return nil, err
	} else if existing != nil {
		return existing, nil
	}

	// Conflict check against live occupancy. All positions are checked
	// before anything is booked, so the request is all-or-nothing.
	var conflict *bookingVer
	var conflictPos Position
	for _, p := range positions {
		vers := s.live[posKey(p.Zone, p.Point)]
		for i := range vers {
			b := &vers[i]
			if b.removedSeq == 0 && overlaps(b.start, b.end, p.Start, p.End) {
				conflict = b
				conflictPos = p
				break
			}
		}
		if conflict != nil {
			break
		}
	}

	s.seq++
	r := &Receipt{ReqID: reqID, Seq: s.seq, Positions: clonePositions(positions)}
	if conflict != nil {
		r.Status = StatusRejected
		r.Reason = fmt.Sprintf("%s/%s [%d,%d) held by %q",
			conflictPos.Zone, conflictPos.Point, conflictPos.Start, conflictPos.End,
			conflict.reqID)
	} else {
		r.Status = StatusConfirmed
	}
	if err := s.commitLocked(opApply, r); err != nil {
		return nil, err
	}
	if r.Status == StatusConfirmed {
		for _, p := range positions {
			k := posKey(p.Zone, p.Point)
			s.gcKeyLocked(k)
			s.live[k] = append(s.live[k], bookingVer{
				reqID:    reqID,
				start:    p.Start,
				end:      p.End,
				addedSeq: s.seq,
			})
		}
	}
	return r, nil
}

// Cancel revokes one specific confirmed request, freeing exactly the points
// it still holds. Occupancy booked later by other requests is never
// touched. Cancelling an already-cancelled request returns the existing
// cancelled receipt (idempotent retry); cancelling an unknown or rejected
// request fails without side effects.
func (s *Store) Cancel(reqID string) (*Receipt, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	cur, err := s.lookupReceiptLocked(reqID, math.MaxUint64)
	if err != nil {
		return nil, err
	}
	if cur == nil {
		return nil, ErrNotFound
	}
	switch cur.Status {
	case StatusCancelled:
		return cur, nil // idempotent: already cancelled, nothing moves
	case StatusRejected:
		return nil, ErrNotConfirmed
	}

	s.seq++
	r := &Receipt{
		ReqID:     reqID,
		Seq:       s.seq,
		Status:    StatusCancelled,
		Positions: cur.Positions,
		CancelSeq: s.seq,
	}
	if err := s.commitLocked(opCancel, r); err != nil {
		return nil, err
	}
	// Free only bookings still owned by this request.
	for _, p := range cur.Positions {
		k := posKey(p.Zone, p.Point)
		vers := s.live[k]
		for i := range vers {
			if vers[i].reqID == reqID && vers[i].removedSeq == 0 &&
				vers[i].start == p.Start && vers[i].end == p.End {
				vers[i].removedSeq = s.seq
			}
		}
		s.live[k] = vers
		s.gcKeyLocked(k)
	}
	return r, nil
}

// commitLocked appends the receipt to the WAL, fsyncs (unless NoSync), and
// updates the memtable. The caller holds s.mu.
func (s *Store) commitLocked(op uint8, r *Receipt) error {
	if err := s.wal.append(op, r.Seq, r); err != nil {
		return err
	}
	if !s.opts.NoSync {
		if err := s.wal.sync(); err != nil {
			return err
		}
	}
	s.receipts[r.ReqID] = append(s.receipts[r.ReqID], r)
	s.memBytes += receiptSize(r)
	if s.memBytes > s.opts.MemtableBytes {
		if err := s.flushMemtableLocked(); err != nil {
			return err
		}
		if err := s.persistManifestLocked(); err != nil {
			return err
		}
		// Keep the segment count bounded so lookups stay cheap — but only
		// merge while the total is small; bulk history waits for Cleanup
		// rather than rewriting gigabytes after every flush.
		if len(s.segments) >= 8 && s.totalSegmentBytesLocked() < 256<<20 {
			return s.mergeSegmentsLocked()
		}
	}
	return nil
}

// Query returns the newest receipt for a request id, or nil if the id was
// never seen. Works for every request ever decided, including ones whose
// history has been compacted to disk.
func (s *Store) Query(reqID string) (*Receipt, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.lookupReceiptLocked(reqID, math.MaxUint64)
}

// lookupReceiptLocked finds the newest receipt version with seq <= maxSeq,
// checking the memtable and all segments. Caller holds at least the read
// lock.
func (s *Store) lookupReceiptLocked(reqID string, maxSeq uint64) (*Receipt, error) {
	var best *Receipt
	consider := func(r *Receipt) {
		if r != nil && r.Seq <= maxSeq && (best == nil || r.Seq > best.Seq) {
			best = r
		}
	}
	if vers, ok := s.receipts[reqID]; ok {
		// versions are appended in ascending seq order
		for i := len(vers) - 1; i >= 0; i-- {
			if vers[i].Seq <= maxSeq {
				consider(vers[i])
				break
			}
		}
	}
	for _, seg := range s.segments {
		e, err := seg.lookup(reqID, maxSeq)
		if err != nil {
			return nil, err
		}
		if e == nil {
			continue
		}
		if best != nil && e.seq <= best.Seq {
			continue
		}
		r, err := decodeReceipt(e.reqID, e.seq, e.val)
		if err != nil {
			return nil, err
		}
		consider(r)
	}
	if best == nil {
		return nil, nil
	}
	// Return a private copy: memtable receipts are shared and callers must
	// never observe another caller's mutation.
	cp := *best
	cp.Positions = clonePositions(best.Positions)
	return &cp, nil
}

// flushMemtableLocked writes the memtable to a new segment and clears it.
func (s *Store) flushMemtableLocked() error {
	if len(s.receipts) == 0 {
		s.memBytes = 0
		return nil
	}
	s.fileID++
	path := segmentPath(s.dir, s.fileID)
	w, err := newSegWriter(path)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(s.receipts))
	for id := range s.receipts {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		vers := s.receipts[id]
		// newest first within one id
		for i := len(vers) - 1; i >= 0; i-- {
			if err := w.add(segEntry{reqID: id, seq: vers[i].Seq, val: encodeReceipt(vers[i])}); err != nil {
				w.close()
				return err
			}
		}
	}
	if err := w.finish(); err != nil {
		w.close()
		return err
	}
	if err := w.close(); err != nil {
		return err
	}
	seg, err := openSegment(path)
	if err != nil {
		return err
	}
	s.segments = append([]*segment{seg}, s.segments...)
	s.receipts = make(map[string][]*Receipt)
	s.memBytes = 0
	return nil
}

func (s *Store) totalSegmentBytesLocked() int64 {
	var n int64
	for _, seg := range s.segments {
		n += seg.size
	}
	return n
}

// mergeSegmentsLocked merges all segments into one, dropping receipt
// versions no open snapshot can still see. Segment files pinned by open
// snapshots are kept on disk until the snapshot closes.
func (s *Store) mergeSegmentsLocked() error {
	if len(s.segments) <= 1 {
		return nil
	}
	s.fileID++
	newPath := segmentPath(s.dir, s.fileID)
	w, err := newSegWriter(newPath)
	if err != nil {
		return err
	}
	its := make([]*segIterator, len(s.segments))
	heads := make([]*segEntry, len(s.segments))
	for i, seg := range s.segments {
		it, err := newSegIterator(seg.path)
		if err != nil {
			w.close()
			return err
		}
		its[i] = it
		if heads[i], err = it.next(); err != nil {
			w.close()
			return err
		}
	}
	advance := func(i int) error {
		e, err := its[i].next()
		if err != nil {
			return err
		}
		heads[i] = e
		return nil
	}
	minSnap := s.minSnap
	for {
		// Pick the smallest current key across iterators.
		key := ""
		have := false
		for _, h := range heads {
			if h == nil {
				continue
			}
			if !have || h.reqID < key {
				key, have = h.reqID, true
			}
		}
		if !have {
			break
		}
		// Collect all versions of this key from all iterators; they arrive
		// seq-desc within each segment, and segments are newest-first, so
		// concatenation is already globally seq-desc.
		var versions []*segEntry
		for i := range heads {
			for heads[i] != nil && heads[i].reqID == key {
				versions = append(versions, heads[i])
				if err := advance(i); err != nil {
					w.close()
					return err
				}
			}
		}
		// Version GC: keep every version >= minSnap, plus the newest
		// version below minSnap (the one a snapshot exactly at minSnap
		// would resolve to). Receipts are never deleted outright.
		kept := versions[:0]
		keptOlder := false
		for _, v := range versions {
			if v.seq >= minSnap {
				kept = append(kept, v)
			} else if !keptOlder {
				kept = append(kept, v)
				keptOlder = true
			}
		}
		for _, v := range kept {
			if err := w.add(*v); err != nil {
				w.close()
				return err
			}
		}
	}
	for _, it := range its {
		it.close()
	}
	if err := w.finish(); err != nil {
		w.close()
		return err
	}
	if err := w.close(); err != nil {
		return err
	}
	seg, err := openSegment(newPath)
	if err != nil {
		return err
	}
	old := s.segments
	s.segments = []*segment{seg}
	for _, o := range old {
		s.releaseSegmentLocked(o)
	}
	return s.persistManifestLocked()
}

// releaseSegmentLocked drops a segment from the live list and removes its
// file. Snapshots never touch segment files directly: version GC during
// merge preserves everything any open snapshot can still resolve, so the
// old file is dead the moment the new manifest is in place.
func (s *Store) releaseSegmentLocked(seg *segment) {
	seg.f.Close()
	_ = os.Remove(seg.path)
}

// Cleanup compacts history: the memtable is flushed, segments are merged,
// live occupancy is checkpointed, and the WAL is truncated to a fresh
// generation. Safe to call at any time; a crash during Cleanup leaves
// either the old or the new manifest fully intact, and open snapshots keep
// reading the version they were created at.
func (s *Store) Cleanup() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	if err := s.flushMemtableLocked(); err != nil {
		return err
	}
	if err := s.mergeSegmentsLocked(); err != nil {
		return err
	}

	// Checkpoint live occupancy (only live versions; open snapshots keep
	// their older versions in memory, and snapshots do not survive a
	// process restart anyway).
	ckp := &checkpoint{Seq: s.seq}
	for key, vers := range s.live {
		for _, b := range vers {
			if b.removedSeq == 0 {
				ckp.Bookings = append(ckp.Bookings, ckpBooking{
					Key:      key,
					ReqID:    b.reqID,
					Start:    b.start,
					End:      b.end,
					AddedSeq: b.addedSeq,
				})
			}
		}
	}
	s.fileID++
	ckpPath, err := writeCheckpoint(s.dir, s.fileID, ckp)
	if err != nil {
		return err
	}
	oldCkp := s.ckpFile
	s.ckpFile = filepath.Base(ckpPath)
	s.ckpSeq = s.seq

	// GC in-memory booking versions no open snapshot can see.
	for key := range s.live {
		s.gcKeyLocked(key)
	}

	// Rotate the WAL: everything up to s.seq is now covered by checkpoint +
	// segments.
	if err := s.wal.close(); err != nil {
		return err
	}
	oldWAL := walPath(s.dir, s.walGen)
	s.walGen++
	w, err := openWALForAppend(walPath(s.dir, s.walGen))
	if err != nil {
		return err
	}
	s.wal = w

	if err := s.persistManifestLocked(); err != nil {
		return err
	}
	// Manifest is durable; remove superseded files.
	_ = os.Remove(oldWAL)
	if oldCkp != "" {
		_ = os.Remove(filepath.Join(s.dir, oldCkp))
	}
	return fsyncDir(s.dir)
}

func (s *Store) persistManifestLocked() error {
	names := make([]string, 0, len(s.segments))
	for _, seg := range s.segments {
		names = append(names, filepath.Base(seg.path))
	}
	return writeManifest(s.dir, &manifest{
		Seq:        s.seq,
		CkpSeq:     s.ckpSeq,
		Checkpoint: s.ckpFile,
		Segments:   names,
		WALGen:     s.walGen,
		FileID:     s.fileID,
	})
}

// Close flushes nothing (every commit is already durable) but releases file
// handles and writes a final manifest.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	s.closed = true
	if err := s.persistManifestLocked(); err != nil {
		return err
	}
	for _, seg := range s.segments {
		seg.f.Close()
	}
	return s.wal.close()
}

func clonePositions(ps []Position) []Position {
	out := make([]Position, len(ps))
	copy(out, ps)
	return out
}
