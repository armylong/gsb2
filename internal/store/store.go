package store

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// LocState is the in-memory version chain of one location. Versions are
// appended in commit sequence order by the single commit loop. Readers hold
// s.mu.RLock while reading the chain header and contents; compaction only
// reads (it never mutates these chains in memory).
type LocState struct {
	ID       string
	versions []Version
}

// Store is the ledger engine. A Store is safe for concurrent use by multiple
// goroutines; all writes are serialized through one commit loop with group
// commit, while snapshot reads are lock-shared and never block commits on
// disk I/O.
type Store struct {
	cfg Config
	log Logger

	wal *WAL

	mu         sync.RWMutex // protects locs, committed, snaps, nextSnapID
	locs       map[string]*LocState
	committed  map[string]*Record
	snaps      map[uint64]*Snapshot
	nextSnapID uint64

	// nextSeq is the last assigned sequence; only the commit loop mutates it.
	nextSeq uint64
	// appliedSeq is the sequence of the last fully applied batch and the
	// high-water mark visible to snapshot reads.
	appliedSeq atomic.Uint64

	commitCh  chan *proposal
	compactCh chan struct{}
	closeCh   chan struct{}
	closeOnce sync.Once
	wg        sync.WaitGroup

	closed atomic.Bool
	fatal  atomic.Bool

	committedCount  atomic.Uint64
	lastCompactCnt  atomic.Uint64
	compactions     atomic.Uint64
	lastCheckpoint  atomic.Uint64
	checkpointBytes atomic.Int64

	compactMu sync.Mutex
}

type proposal struct {
	req  SubmitRequest
	done chan outcome
}

type outcome struct {
	res *SubmitResult
	err error
}

type planned struct {
	p        *proposal
	rec      *Record  // non-nil when this plan creates a new WAL record
	replay   *Record  // non-nil when the business id was already committed
	coalesce *planned // duplicate business id inside the same batch
	err      error
}

// Open opens (or creates) the store at cfg.Dir and recovers all durable state:
// the latest checkpoint is loaded first, then WAL records after the
// checkpoint sequence are replayed. A torn WAL tail is truncated.
func Open(cfg Config) (*Store, error) {
	if cfg.Dir == "" {
		return nil, fmt.Errorf("store: Config.Dir is required")
	}
	if cfg.BatchWait <= 0 {
		cfg.BatchWait = 2 * time.Millisecond
	}
	if cfg.MaxBatch <= 0 {
		cfg.MaxBatch = 256
	}
	if cfg.WALMaxSegmentBytes <= 0 {
		cfg.WALMaxSegmentBytes = 64 << 20
	}
	if cfg.Logger == nil {
		cfg.Logger = log.New(os.Stderr, "[gsb50120-store] ", log.LstdFlags|log.Lmicroseconds)
	}
	if err := os.MkdirAll(filepath.Join(cfg.Dir, "wal"), 0o755); err != nil {
		return nil, err
	}

	s := &Store{
		cfg:       cfg,
		log:       cfg.Logger,
		locs:      make(map[string]*LocState),
		committed: make(map[string]*Record),
		snaps:     make(map[uint64]*Snapshot),
		commitCh:  make(chan *proposal, 4096),
		compactCh: make(chan struct{}, 1),
		closeCh:   make(chan struct{}),
	}

	// 1. Recover WAL frames (validates CRC, repairs torn tail) and open the
	//    active segment for append.
	walDir := filepath.Join(cfg.Dir, "wal")
	records, err := RecoverWAL(walDir)
	if err != nil {
		return nil, fmt.Errorf("recover WAL: %w", err)
	}
	s.wal, err = OpenWALForWrite(walDir, records)
	if err != nil {
		return nil, fmt.Errorf("open WAL: %w", err)
	}

	// 2. Load the latest snapshot-aware checkpoint.
	cp, cpBytes, err := loadCheckpoint(cfg.Dir)
	if err != nil {
		return nil, fmt.Errorf("load checkpoint: %w", err)
	}
	var ckptSeq uint64
	if cp != nil {
		ckptSeq = cp.Seq
		for _, cl := range cp.Locs {
			vs := make([]Version, len(cl.Versions))
			copy(vs, cl.Versions)
			s.locs[cl.ID] = &LocState{ID: cl.ID, versions: vs}
		}
		// Rebuild the complete business index from the checkpoint so
		// GetTxn / idempotent retry / reversal references survive WAL
		// segment reclamation and restart.
		for _, rec := range cp.Txns {
			s.committed[rec.BizID] = rec
		}
		s.lastCheckpoint.Store(cp.Seq)
		s.checkpointBytes.Store(cpBytes)
		s.log.Printf("loaded checkpoint seq=%d horizon=%d locs=%d txns=%d bytes=%d",
			cp.Seq, cp.Horizon, len(cp.Locs), len(cp.Txns), cpBytes)
	}

	// 3. Restore persisted snapshot leases (old readers survive restart).
	if err := s.loadSnapshots(); err != nil {
		return nil, fmt.Errorf("load snapshots: %w", err)
	}

	// 4. Replay WAL records newer than the checkpoint. Records at or below
	//    the checkpoint sequence are already reflected in it.
	var maxSeq uint64 = ckptSeq
	replayed := 0
	for _, rec := range records {
		if rec.Seq <= ckptSeq {
			continue
		}
		if err := s.applyRecoveryRecord(rec); err != nil {
			return nil, fmt.Errorf("replay record seq=%d biz=%s: %w", rec.Seq, rec.BizID, err)
		}
		s.committed[rec.BizID] = rec
		if rec.Seq > maxSeq {
			maxSeq = rec.Seq
		}
		replayed++
	}
	s.nextSeq = maxSeq
	s.appliedSeq.Store(maxSeq)
	s.committedCount.Store(uint64(len(s.committed)))
	s.lastCompactCnt.Store(s.committedCount.Load())
	if replayed > 0 {
		s.log.Printf("replayed %d WAL records after checkpoint seq=%d; committed=%d",
			replayed, ckptSeq, len(s.committed))
	}

	s.wg.Add(2)
	go s.commitLoop()
	go s.compactLoop()
	return s, nil
}

// applyRecoveryRecord applies one replayed record's deltas to the in-memory
// chains. Balance is derived from the chain tail plus the record delta, so
// recovery never trusts a stored balance.
func (s *Store) applyRecoveryRecord(rec *Record) error {
	for _, op := range rec.Ops {
		ls := s.locs[op.Loc]
		if ls == nil {
			ls = &LocState{ID: op.Loc}
			s.locs[op.Loc] = ls
		}
		bal := int64(0)
		if n := len(ls.versions); n > 0 {
			bal = ls.versions[n-1].Bal
		}
		bal += op.Delta
		ls.versions = append(ls.versions, Version{Seq: rec.Seq, Bal: bal})
	}
	return nil
}

// Submit validates, durably commits and applies one business transaction.
// The same BusinessID with the same payload is idempotent: the original
// result is returned and no second effect is applied.
func (s *Store) Submit(ctx context.Context, req SubmitRequest) (*SubmitResult, error) {
	if s.closed.Load() {
		return nil, ErrClosed
	}
	if s.fatal.Load() {
		return nil, fmt.Errorf("%w: WAL is unusable", ErrFatal)
	}
	if req.BusinessID == "" {
		return nil, fmt.Errorf("%w: business_id is required", ErrInvalidRequest)
	}
	if len(req.BusinessID) > 256 {
		return nil, fmt.Errorf("%w: business_id too long", ErrInvalidRequest)
	}
	if ctx == nil {
		ctx = context.Background()
	}
	p := &proposal{req: req, done: make(chan outcome, 1)}
	select {
	case s.commitCh <- p:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-s.closeCh:
		return nil, ErrClosed
	}
	select {
	case o := <-p.done:
		return o.res, o.err
	case <-ctx.Done():
		// The commit still happens (or already happened); the caller retries
		// with the same business id and gets the idempotent result.
		return nil, ctx.Err()
	case <-s.closeCh:
		return nil, ErrClosed
	}
}

// Transfer is the convenience entry point for a location transfer.
func (s *Store) Transfer(ctx context.Context, businessID, from, to string, quantity int64) (*SubmitResult, error) {
	return s.Submit(ctx, SubmitRequest{
		BusinessID: businessID,
		Kind:       KindTransfer,
		From:       from,
		To:         to,
		Quantity:   quantity,
	})
}

// Reverse submits a reversal of the transfer identified by refBusinessID.
// The inverse deltas are derived from the committed original record, not from
// the caller.
func (s *Store) Reverse(ctx context.Context, businessID, refBusinessID string) (*SubmitResult, error) {
	return s.Submit(ctx, SubmitRequest{
		BusinessID:    businessID,
		Kind:          KindReversal,
		RefBusinessID: refBusinessID,
	})
}

// SeedLocations applies one multi-location seed transaction.
func (s *Store) SeedLocations(ctx context.Context, businessID string, balances []Op) (*SubmitResult, error) {
	return s.Submit(ctx, SubmitRequest{
		BusinessID: businessID,
		Kind:       KindSeed,
		Ops:        balances,
	})
}

// Close stops background work, persists the snapshot registry and closes the
// WAL. In-flight committed batches are drained and resolved first.
func (s *Store) Close() error {
	s.closed.Store(true)
	s.closeOnce.Do(func() { close(s.closeCh) })
	s.wg.Wait()
	_ = s.persistSnapshots()
	return s.wal.Close()
}

func (s *Store) isClosed() bool { return s.closed.Load() }

// ---- commit loop and group commit ----

func (s *Store) commitLoop() {
	defer s.wg.Done()
	for {
		select {
		case <-s.closeCh:
			s.drainRemaining()
			return
		case p := <-s.commitCh:
			batch := s.collectBatch(p)
			s.processBatch(batch)
		}
	}
}

func (s *Store) collectBatch(first *proposal) []*proposal {
	batch := []*proposal{first}
	wait := s.cfg.BatchWait
	for len(batch) < s.cfg.MaxBatch {
		select {
		case p := <-s.commitCh:
			batch = append(batch, p)
		case <-time.After(wait):
			return batch
		case <-s.closeCh:
			for {
				select {
				case p := <-s.commitCh:
					batch = append(batch, p)
				default:
					return batch
				}
			}
		}
	}
	return batch
}

func (s *Store) drainRemaining() {
	var batch []*proposal
	flush := func() {
		if len(batch) > 0 {
			s.processBatch(batch)
			batch = nil
		}
	}
	for {
		select {
		case p := <-s.commitCh:
			batch = append(batch, p)
			if len(batch) >= s.cfg.MaxBatch {
				flush()
			}
		default:
			flush()
			return
		}
	}
}

// processBatch plans, durably writes and applies one group-commit batch.
// Planning is serialized by the single commit loop; balance checks simulate
// earlier transactions in the same batch so concurrent debits against the
// same location can never drive a balance negative.
func (s *Store) processBatch(batch []*proposal) {
	plans := make([]*planned, len(batch))
	batchBiz := make(map[string]*planned)

	s.mu.RLock()
	pending := make(map[string]int64)
	nextSeq := s.nextSeq + 1
	frameBuf := make([]byte, 0, 4096)
	var loSeq, hiSeq uint64

	for i, p := range batch {
		pl := &planned{p: p}
		plans[i] = pl
		req := p.req

		if existing, ok := s.committed[req.BusinessID]; ok {
			if !requestMatchesRecord(req, existing) {
				pl.err = fmt.Errorf("%w: business_id %q", ErrBizConflict, req.BusinessID)
			} else {
				pl.replay = existing
			}
			continue
		}
		if first, dup := batchBiz[req.BusinessID]; dup {
			pl.coalesce = first
			continue
		}

		ops, _, err := s.resolveOpsLocked(req)
		if err != nil {
			pl.err = err
			continue
		}
		if err := checkBalancesLocked(s.locs, pending, ops); err != nil {
			pl.err = err
			continue
		}
		for _, op := range ops {
			pending[op.Loc] += op.Delta
		}

		rec := &Record{
			Seq:       nextSeq,
			BizID:     req.BusinessID,
			Kind:      req.Kind,
			RefBizID:  req.RefBusinessID,
			CreatedAt: time.Now(),
			Ops:       ops,
		}
		nextSeq++
		pl.rec = rec
		batchBiz[req.BusinessID] = pl
		frameBuf = append(frameBuf, encodeFrame(encodeRecord(rec))...)
		if loSeq == 0 {
			loSeq = rec.Seq
		}
		hiSeq = rec.Seq
	}
	s.nextSeq = nextSeq - 1
	s.mu.RUnlock()

	// Durability point: one append+fsync for the whole group. A crash before
	// this returns leaves at most a torn tail; a crash after it leaves every
	// record in the batch recoverable.
	var walErr error
	accepted := make([]*planned, 0, len(batch))
	for _, pl := range plans {
		if pl.rec != nil {
			accepted = append(accepted, pl)
		}
	}
	if len(accepted) > 0 {
		if err := s.wal.MaybeRotate(s.cfg.WALMaxSegmentBytes); err != nil {
			walErr = err
		} else if err := s.wal.AppendFrames(frameBuf, loSeq, hiSeq); err != nil {
			walErr = err
		}
	}
	if walErr != nil {
		s.fatal.Store(true)
		s.log.Printf("WAL batch failed: %v; store enters fatal state", walErr)
		for _, pl := range plans {
			if pl.rec != nil && pl.err == nil {
				pl.err = fmt.Errorf("%w: %v", ErrFatal, walErr)
			}
		}
		s.resolvePlans(plans)
		return
	}

	// Apply all planned mutations together, then publish the high-water
	// sequence. Snapshot readers only ever see sequences whose full
	// transaction (all ops) has been appended.
	if len(accepted) > 0 {
		s.mu.Lock()
		for _, pl := range accepted {
			rec := pl.rec
			for _, op := range rec.Ops {
				ls := s.locs[op.Loc]
				if ls == nil {
					ls = &LocState{ID: op.Loc}
					s.locs[op.Loc] = ls
				}
				bal := int64(0)
				if n := len(ls.versions); n > 0 {
					bal = ls.versions[n-1].Bal
				}
				bal += op.Delta
				ls.versions = append(ls.versions, Version{Seq: rec.Seq, Bal: bal})
			}
			s.committed[rec.BizID] = rec
		}
		s.mu.Unlock()

		s.appliedSeq.Store(s.nextSeq)
		s.committedCount.Add(uint64(len(accepted)))
		s.signalCompact()
	}

	s.resolvePlans(plans)
}

func (s *Store) resolvePlans(plans []*planned) {
	for _, pl := range plans {
		o := outcome{}
		switch {
		case pl.coalesce != nil:
			first := pl.coalesce
			if first.err != nil {
				o.err = first.err
			} else if first.rec != nil {
				o.res = resultFromRecord(first.rec, true)
			} else if first.replay != nil {
				o.res = resultFromRecord(first.replay, true)
			}
		case pl.err != nil:
			o.err = pl.err
		case pl.replay != nil:
			o.res = resultFromRecord(pl.replay, true)
		case pl.rec != nil:
			o.res = resultFromRecord(pl.rec, false)
		}
		pl.p.done <- o
	}
}

func resultFromRecord(rec *Record, replayed bool) *SubmitResult {
	ops := make([]Op, len(rec.Ops))
	copy(ops, rec.Ops)
	return &SubmitResult{
		Sequence:    rec.Seq,
		BusinessID:  rec.BizID,
		Kind:        rec.Kind,
		Replayed:    replayed,
		Ops:         ops,
		CommittedAt: rec.CreatedAt,
	}
}

// resolveOpsLocked turns a request into the concrete delta set. It runs under
// s.mu.RLock so the committed index is stable.
func (s *Store) resolveOpsLocked(req SubmitRequest) ([]Op, Kind, error) {
	switch req.Kind {
	case KindSeed:
		if len(req.Ops) == 0 {
			return nil, KindSeed, fmt.Errorf("%w: seed requires at least one location balance", ErrInvalidRequest)
		}
		ops := make([]Op, 0, len(req.Ops))
		seen := make(map[string]bool, len(req.Ops))
		for _, op := range req.Ops {
			if op.Loc == "" {
				return nil, KindSeed, fmt.Errorf("%w: seed location id empty", ErrInvalidRequest)
			}
			if seen[op.Loc] {
				return nil, KindSeed, fmt.Errorf("%w: duplicate seed location %q", ErrInvalidRequest, op.Loc)
			}
			seen[op.Loc] = true
			if op.Delta <= 0 {
				return nil, KindSeed, fmt.Errorf("%w: seed balance for %q must be positive", ErrInvalidRequest, op.Loc)
			}
			ops = append(ops, Op{Loc: op.Loc, Delta: op.Delta})
		}
		return ops, KindSeed, nil

	case KindTransfer:
		if req.From == "" || req.To == "" {
			return nil, KindTransfer, fmt.Errorf("%w: from and to are required", ErrInvalidRequest)
		}
		if req.From == req.To {
			return nil, KindTransfer, fmt.Errorf("%w: source and target location must differ", ErrInvalidRequest)
		}
		if req.Quantity <= 0 {
			return nil, KindTransfer, fmt.Errorf("%w: quantity must be positive", ErrInvalidRequest)
		}
		if req.Quantity > 1<<62 {
			return nil, KindTransfer, fmt.Errorf("%w: quantity too large", ErrInvalidRequest)
		}
		return []Op{
			{Loc: req.From, Delta: -req.Quantity},
			{Loc: req.To, Delta: req.Quantity},
		}, KindTransfer, nil

	case KindReversal:
		if req.RefBusinessID == "" {
			return nil, KindReversal, fmt.Errorf("%w: ref_business_id is required", ErrInvalidRequest)
		}
		ref, ok := s.committed[req.RefBusinessID]
		if !ok {
			return nil, KindReversal, fmt.Errorf("%w: %q", ErrRefNotFound, req.RefBusinessID)
		}
		if ref.Kind != KindTransfer {
			return nil, KindReversal, fmt.Errorf("%w: only a transfer can be reversed (referenced %s)", ErrInvalidRequest, ref.Kind)
		}
		ops := make([]Op, len(ref.Ops))
		for i, op := range ref.Ops {
			ops[i] = Op{Loc: op.Loc, Delta: -op.Delta}
		}
		return ops, KindReversal, nil

	default:
		return nil, 0, fmt.Errorf("%w: unknown transaction kind %d", ErrInvalidRequest, req.Kind)
	}
}

// checkBalancesLocked verifies that applying ops on top of the current chain
// tails plus batch-local pending deltas never makes a balance negative.
func checkBalancesLocked(locs map[string]*LocState, pending map[string]int64, ops []Op) error {
	for _, op := range ops {
		if op.Delta >= 0 {
			continue
		}
		cur := int64(0)
		if ls := locs[op.Loc]; ls != nil && len(ls.versions) > 0 {
			cur = ls.versions[len(ls.versions)-1].Bal
		}
		cur += pending[op.Loc]
		if cur+op.Delta < 0 {
			return fmt.Errorf("%w: location %q balance %d cannot cover debit %d",
				ErrInsufficientBalance, op.Loc, cur, -op.Delta)
		}
	}
	return nil
}

// requestMatchesRecord checks that a retried request is the same operation
// as the committed record with the same business id.
func requestMatchesRecord(req SubmitRequest, rec *Record) bool {
	if req.Kind != rec.Kind {
		return false
	}
	switch rec.Kind {
	case KindTransfer:
		if req.From == "" || req.To == "" || req.Quantity <= 0 {
			return false
		}
		if len(rec.Ops) != 2 {
			return false
		}
		return rec.Ops[0] == (Op{Loc: req.From, Delta: -req.Quantity}) &&
			rec.Ops[1] == (Op{Loc: req.To, Delta: req.Quantity})
	case KindReversal:
		return req.RefBusinessID == rec.RefBizID
	case KindSeed:
		if len(req.Ops) != len(rec.Ops) {
			return false
		}
		for i := range req.Ops {
			if req.Ops[i] != rec.Ops[i] {
				return false
			}
		}
		return true
	default:
		return false
	}
}

func (s *Store) signalCompact() {
	if s.cfg.CompactEvery == 0 {
		return
	}
	if s.committedCount.Load()-s.lastCompactCnt.Load() >= s.cfg.CompactEvery {
		select {
		case s.compactCh <- struct{}{}:
		default:
		}
	}
}

// SortedLocationIDs returns all location ids in lexicographic order.
func (s *Store) SortedLocationIDs() []string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	ids := make([]string, 0, len(s.locs))
	for id := range s.locs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}
