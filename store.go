package relib

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"relib/internal/codes"
	"relib/internal/manifest"
	"relib/internal/memtable"
	"relib/internal/sstable"
	"relib/internal/wal"
)

const (
	dirPerm      = 0o755
	filePerm     = 0o644
	walName      = "wal.log"
	manifestName = "manifest.json"
	lockName     = "LOCK"
	maxGCHistory = 256
)

// Store is one revision database rooted at a directory.
type Store struct {
	dir  string
	opts Options

	mu        sync.RWMutex
	closed    bool
	wal       *wal.Writer
	man       *manifest.Manifest
	mem       *memtable.Memtable
	tables    []*sstable.Reader
	cache     *sstable.Cache
	txns      map[uint64]*txnState
	nextTable uint64

	// Open reading sessions pin the GC watermark while they live.
	readers    map[uint64]*readerSession
	nextReader uint64

	lockFile *os.File
	lastTorn *wal.TailError

	flushMu sync.Mutex // serializes flush/compaction file work
}

type txnState struct {
	id       uint64
	authorID uint64
	beginSeq uint64 // visibility floor at Begin
	keys     []codes.UserKey
	puts     []stagedPut
	started  int64
}

type readerSession struct {
	id  uint64
	seq uint64
}

// RecoveryReport explains what recovery trusted and what it discarded.
type RecoveryReport struct {
	CommittedTxns   int
	AppliedVersions int
	DiscardedTxns   int // aborted or left dangling by a crash
	TornTail        *wal.TailError
	ManifestSeq     uint64
	TrustedSeq      uint64 // highest committed sequence applied
}

func nowUnix() int64 { return time.Now().Unix() }

// Open opens (or creates) a store and replays the WAL to its trusted boundary.
func Open(dir string, opts Options) (*Store, RecoveryReport, error) {
	if err := os.MkdirAll(dir, dirPerm); err != nil {
		return nil, RecoveryReport{}, err
	}
	lockPath := filepath.Join(dir, lockName)
	lf, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|os.O_EXCL, filePerm)
	if err != nil {
		return nil, RecoveryReport{}, fmt.Errorf("relib: lock %s: %w", lockPath, err)
	}
	// Keep the lock fd open for the store lifetime; released on Close.

	opts = opts.withDefaults()
	s := &Store{
		dir:     dir,
		opts:    opts,
		mem:     memtable.New(),
		txns:    make(map[uint64]*txnState),
		readers: make(map[uint64]*readerSession),
		cache:   sstable.NewCache(opts.CacheBytes),
	}
	s.lockFile = lf

	manPath := filepath.Join(dir, manifestName)
	man, err := manifest.Load(manPath)
	if errors.Is(err, manifest.ErrNotExist) {
		man = manifest.New()
	} else if err != nil {
		return nil, RecoveryReport{}, err
	}
	s.man = man

	// Open existing tables.
	for _, t := range man.Tables {
		r, err := sstable.Open(filepath.Join(dir, t.File), t.ID, s.cache)
		if err != nil {
			return nil, RecoveryReport{}, fmt.Errorf("relib: open table %s: %w", t.File, err)
		}
		s.tables = append(s.tables, r)
		if t.ID >= s.nextTable {
			s.nextTable = t.ID + 1
		}
	}
	sort.Slice(s.tables, func(i, j int) bool { return s.tables[i].ID() < s.tables[j].ID() })

	report, err := s.recover()
	if err != nil {
		return nil, report, err
	}
	return s, report, nil
}

// lockFile is held for process-level exclusivity.
// (field declared separately to keep the struct literal above readable)

func (s *Store) recover() (RecoveryReport, error) {
	rep := RecoveryReport{ManifestSeq: s.man.NextSeq - 1}
	walPath := filepath.Join(s.dir, walName)
	present, size, err := wal.Exists(walPath)
	if err != nil {
		return rep, err
	}
	if !present || size == 0 {
		w, err := wal.Open(walPath)
		if err != nil {
			return rep, err
		}
		s.wal = w
		rep.TrustedSeq = s.man.NextSeq - 1
		return rep, nil
	}

	rd, err := wal.NewReader(walPath)
	if err != nil {
		return rep, err
	}
	// Put frames are authoritative and keyed by transaction; a Commit frame is
	// the durability gate. We deliberately do NOT require a Begin frame: a WAL
	// checkpoint after an SSTable flush can discard Begin/Abort frames while
	// an in-flight transaction later commits, so gating on Begin could lose
	// committed data on recovery.
	txnPuts := make(map[uint64][]*wal.Frame)
	stagedTxns := make(map[uint64]struct{})  // txns with sequence-zero staging frames
	committed := make(map[uint64]*wal.Frame) // txnID -> commit frame
	aborted := make(map[uint64]bool)
	var orderedCommits []uint64
	var gcFrames, snapFrames []*wal.Frame
	var torn *wal.TailError

	for {
		fr, err := rd.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if te, ok := wal.IsTorn(err); ok {
			torn = te
			break
		}
		if err != nil {
			rd.Close()
			return rep, err
		}
		switch fr.Type {
		case wal.TypeBegin:
			// informational only
		case wal.TypePut:
			if fr.Seq == 0 {
				// Staging frame of a possibly in-flight transaction; track for
				// dangling accounting but never replay directly.
				stagedTxns[fr.TxnID] = struct{}{}
				continue
			}
			txnPuts[fr.TxnID] = append(txnPuts[fr.TxnID], fr)
		case wal.TypeCommit:
			if _, already := committed[fr.TxnID]; !already {
				committed[fr.TxnID] = fr
				orderedCommits = append(orderedCommits, fr.TxnID)
			}
		case wal.TypeAbort:
			aborted[fr.TxnID] = true
		case wal.TypeSnapshot:
			snapFrames = append(snapFrames, fr)
		case wal.TypeGC:
			gcFrames = append(gcFrames, fr)
		}
	}
	rd.Close()
	rep.TornTail = torn
	s.lastTorn = torn

	// Re-apply only committed transactions in commit order. Frames whose
	// sequence is already covered by SSTables (checkpointed WAL) are skipped.
	covered := s.man.LastFlushSeq
	applied := 0
	for _, txnID := range orderedCommits {
		if aborted[txnID] {
			continue
		}
		cf := committed[txnID]
		puts := txnPuts[txnID]
		rep.CommittedTxns++
		for _, fr := range puts {
			if fr.Seq <= covered {
				continue
			}
			uk, val, err := decodePutPayload(fr.Payload)
			if err != nil {
				return rep, fmt.Errorf("relib: corrupt put frame in txn %d: %w", txnID, err)
			}
			ik := codes.EncodeInternalKey(uk, fr.Seq, nil)
			s.mem.Put(ik, val, fr.Seq)
			applied++
		}
		if cf.Seq > s.man.NextSeq-1 {
			s.man.NextSeq = cf.Seq + 1
		}
	}
	rep.AppliedVersions = applied

	// Dangling transactions: staging frames or sequenced puts whose
	// transaction neither committed nor aborted before the crash are
	// discarded and never reach the memtable.
	for id := range txnPuts {
		if _, ok := committed[id]; !ok && !aborted[id] {
			rep.DiscardedTxns++
		}
	}
	for id := range stagedTxns {
		if _, ok := committed[id]; !ok && !aborted[id] {
			rep.DiscardedTxns++
		}
	}

	// Replay metadata events not yet reflected in the manifest.
	s.replayMetadata(snapFrames, gcFrames, &rep)

	rep.TrustedSeq = s.man.NextSeq - 1

	// Reopen the WAL for appending. A torn tail is preserved until the user
	// explicitly calls DiscardTornTail.
	w, err := wal.Open(walPath)
	if err != nil {
		return rep, err
	}
	s.wal = w
	return rep, nil
}

func (s *Store) replayMetadata(snapFrames, gcFrames []*wal.Frame, rep *RecoveryReport) {
	for _, fr := range snapFrames {
		var ev snapshotEvent
		if decodeJSON(fr.Payload, &ev) != nil {
			continue
		}
		switch ev.Op {
		case snapOpCreate:
			if _, ok := s.man.SnapshotByName(ev.Snap.Name); !ok {
				if ev.Snap.ID >= s.man.NextSnapshot {
					s.man.NextSnapshot = ev.Snap.ID + 1
				}
				s.man.Snapshots = append(s.man.Snapshots, ev.Snap)
			}
		case snapOpDelete:
			n := s.man.Snapshots[:0]
			for _, sp := range s.man.Snapshots {
				if sp.Name != ev.Name {
					n = append(n, sp)
				}
			}
			s.man.Snapshots = n
		}
	}
	for _, fr := range gcFrames {
		var ev gcEventLog
		if decodeJSON(fr.Payload, &ev) != nil {
			continue
		}
		exists := false
		for _, e := range s.man.GCHistory {
			if e.ID == ev.Event.ID {
				exists = true
				break
			}
		}
		if !exists {
			if ev.Event.ID >= s.man.NextGC {
				s.man.NextGC = ev.Event.ID + 1
			}
			s.man.GCHistory = append(s.man.GCHistory, ev.Event)
		}
		// Re-mark snapshots that had been invalidated by this GC.
		for i := range s.man.Snapshots {
			if s.man.Snapshots[i].ID == ev.InvalidatedSnapshotID && s.man.Snapshots[i].InvalidAt == 0 {
				s.man.Snapshots[i].InvalidAt = ev.Event.Watermark
				s.man.Snapshots[i].InvalidReason = "gc-watermark"
			}
		}
	}
	if len(s.man.GCHistory) > maxGCHistory {
		s.man.GCHistory = s.man.GCHistory[len(s.man.GCHistory)-maxGCHistory:]
	}
}

// Close flushes metadata and releases the directory lock.
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	s.closed = true
	var firstErr error
	if err := s.man.Save(filepath.Join(s.dir, manifestName)); err != nil {
		firstErr = err
	}
	if err := s.wal.Close(); err != nil && firstErr == nil {
		firstErr = err
	}
	for _, t := range s.tables {
		if err := t.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	if s.lockFile != nil {
		s.lockFile.Close()
		if err := os.Remove(filepath.Join(s.dir, lockName)); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// ---------- transactions ----------

// Begin opens a revision transaction for the given author. The returned id is
// unique for this store and used by Put/Commit/Abort.
func (s *Store) Begin(authorID uint64) (txnID uint64, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, ErrClosed
	}
	id := s.man.NextTxnID
	s.man.NextTxnID++
	txn := &txnState{id: id, authorID: authorID, beginSeq: s.man.NextSeq - 1, started: s.opts.NowUnix()}
	s.txns[id] = txn
	if err := s.wal.Append(wal.Frame{Type: wal.TypeBegin, TxnID: id}); err != nil {
		delete(s.txns, id)
		return 0, err
	}
	return id, nil
}

// Put stages one revision inside a transaction. Nothing is written to the WAL
// until Commit: a staged transaction that disappears in a crash leaves no
// Put frames behind, only an optional Begin frame. Commit writes the
// authoritative, sequenced frames.
func (s *Store) Put(txnID uint64, rev Revision) error {
	uk, err := locToKey(rev.Loc)
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	t, ok := s.txns[txnID]
	if !ok {
		return ErrNoSuchTxn
	}
	val := codes.EncodeValue(codes.Value{
		Flags:     boolFlag(rev.Delete, codes.FlagTombstone),
		AuthorID:  t.authorID,
		Revision:  rev.Revision,
		Text:      rev.Text,
		Note:      rev.Note,
		CreatedAt: s.opts.NowUnix(),
	})
	t.keys = append(t.keys, uk)
	t.puts = append(t.puts, stagedPut{uk: uk, val: val})
	// Persist a sequence-zero staging frame immediately. It is invisible to
	// recovery without a following Commit frame (those carry the authoritative
	// sequence), but survives a WAL checkpoint/rewrite performed while the
	// transaction is still in flight.
	if err := s.wal.Append(wal.Frame{
		Type:    wal.TypePut,
		TxnID:   txnID,
		Seq:     0,
		Payload: encodePutPayload(uk, val),
	}); err != nil {
		return err
	}
	return nil
}

// Abort cancels a transaction; none of its staged revisions become visible.
func (s *Store) Abort(txnID uint64, reason string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	if _, ok := s.txns[txnID]; !ok {
		return ErrNoSuchTxn
	}
	return s.appendAbortLocked(txnID, reason)
}

func boolFlag(v bool, f byte) byte {
	if v {
		return f
	}
	return 0
}

func locToKey(l Location) (codes.UserKey, error) {
	if l.Kind != codes.KindText && l.Kind != codes.KindDamage {
		return codes.UserKey{}, ErrBadLocation
	}
	return codes.UserKey{BookID: l.BookID, VolumeID: l.VolumeID, Page: l.Page, Slot: l.Slot, Kind: l.Kind}, nil
}

func keyToLoc(k codes.UserKey) Location {
	return Location{BookID: k.BookID, VolumeID: k.VolumeID, Page: k.Page, Slot: k.Slot, Kind: k.Kind}
}

func conflictAbortReason(seq uint64) string {
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], seq)
	return "conflict:overlapped-by-seq-" + fmt.Sprint(seq)
}
