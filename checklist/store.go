package checklist

import (
	"io"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
)

// Store is the local checklist library. A Store is safe for concurrent use:
// writes are serialized by mu; reads take viewMu.RLock and operate on an
// immutable set of segments plus the current memtable.
type Store struct {
	dir  string
	opts Options

	lockFile *os.File
	closed   atomic.Bool
	gate     sync.RWMutex // blocks Close while a page scan is in flight

	mu sync.Mutex // serializes commits, ledger appends, version changes, compaction

	viewMu sync.RWMutex // guards mem pointer and segs slice
	mem    *memTable
	segs   []*segment
	cache  *blockCache

	dataWal   *walHandle
	ledgerWal *walHandle

	manifest    manifestData
	lastDataSeq atomic.Uint64

	regMu        sync.RWMutex
	versions     map[string]*VersionInfo
	versionOrder []string

	signoffMeta map[string]SignOffMeta
	signoffReq  map[string]string // signoff RequestID -> ID
	positions   map[positionKey]string
	reqs        map[string]uint64 // data RequestID -> data seq

	nextSegID      uint64
	versionCounter uint64
	signoffCounter uint64

	compMu      sync.Mutex
	compactions atomic.Uint64
	flushes     atomic.Uint64
	autoReq     atomic.Uint64

	report RecoveryReport
}

type positionKey struct {
	reviewer  string
	versionID string
}

// walHandle is an append-only framed log with an explicit write offset. All
// writes happen under Store.mu.
type walHandle struct {
	path   string
	f      *os.File
	offset int64
}

func openWAL(path string) (*walHandle, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return &walHandle{path: path, f: f, offset: st.Size()}, nil
}

func (w *walHandle) appendFrame(frame []byte, sync bool) error {
	n, err := w.f.WriteAt(frame, w.offset)
	if err != nil {
		return err
	}
	if n != len(frame) {
		return io.ErrShortWrite
	}
	w.offset += int64(len(frame))
	if sync {
		return w.f.Sync()
	}
	return nil
}

func (w *walHandle) sync() error { return w.f.Sync() }

// truncateTo discards bytes after goodEnd and repositions the write offset.
func (w *walHandle) truncateTo(goodEnd int64) error {
	if err := w.f.Truncate(goodEnd); err != nil {
		return err
	}
	if _, err := w.f.Seek(goodEnd, 0); err != nil {
		return err
	}
	w.offset = goodEnd
	return w.f.Sync()
}

func (w *walHandle) size() int64 { return w.offset }

func (w *walHandle) close() error { return w.f.Close() }

// Open opens or creates the checklist store in dir and runs crash recovery.
// The returned RecoveryReport is available via RecoveryReport().
func Open(dir string, opts Options) (*Store, error) {
	opts = opts.withDefaults()
	if err := os.MkdirAll(filepath.Join(dir, tmpDirName), 0o755); err != nil {
		return nil, err
	}
	lockF, err := os.OpenFile(filepath.Join(dir, lockFileName), os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	if err := flockExclusive(lockF); err != nil {
		_ = lockF.Close()
		return nil, err
	}

	s := &Store{
		dir:         dir,
		opts:        opts,
		lockFile:    lockF,
		cache:       newBlockCache(opts.CacheBytes),
		mem:         newMemTable(),
		versions:    make(map[string]*VersionInfo),
		signoffMeta: make(map[string]SignOffMeta),
		signoffReq:  make(map[string]string),
		positions:   make(map[positionKey]string),
		reqs:        make(map[string]uint64),
	}
	if err := s.recover(); err != nil {
		_ = s.closeFilesOnly()
		flockRelease(lockF)
		_ = lockF.Close()
		return nil, err
	}
	return s, nil
}

// Close durably closes the store and releases the directory lock. It is safe
// to call more than once.
func (s *Store) Close() error {
	if !s.closed.CompareAndSwap(false, true) {
		return nil
	}
	s.mu.Lock()
	// Gate write waits for any page scan that started before the closed flag
	// was observed; new scans reject themselves after acquiring the RLock.
	s.gate.Lock()
	err := s.closeFilesOnly()
	s.gate.Unlock()
	s.mu.Unlock()

	if s.lockFile != nil {
		flockRelease(s.lockFile)
		_ = s.lockFile.Close()
		s.lockFile = nil
	}
	return err
}

func (s *Store) closeFilesOnly() error {
	var firstErr error
	if s.dataWal != nil {
		if !s.opts.DisableFsync {
			_ = s.dataWal.sync()
		}
		if err := s.dataWal.close(); err != nil && firstErr == nil {
			firstErr = err
		}
		s.dataWal = nil
	}
	if s.ledgerWal != nil {
		if !s.opts.DisableFsync {
			_ = s.ledgerWal.sync()
		}
		if err := s.ledgerWal.close(); err != nil && firstErr == nil {
			firstErr = err
		}
		s.ledgerWal = nil
	}
	s.viewMu.Lock()
	for _, seg := range s.segs {
		if err := seg.close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	s.segs = nil
	s.viewMu.Unlock()
	s.cache.clear()
	return firstErr
}

func (s *Store) checkOpen() error {
	if s.closed.Load() {
		return ErrClosed
	}
	return nil
}

// SimulateCrash tears the process-side handles down without syncing or running
// close barriers, leaving the files exactly as a SIGKILL/power loss would.
// The caller must not use the Store afterwards; reopen the directory to run
// recovery. It is intended for crash-recovery tests.
func (s *Store) SimulateCrash() {
	s.closed.Store(true)
	if s.dataWal != nil {
		_ = s.dataWal.f.Close()
		s.dataWal = nil
	}
	if s.ledgerWal != nil {
		_ = s.ledgerWal.f.Close()
		s.ledgerWal = nil
	}
	s.viewMu.Lock()
	for _, seg := range s.segs {
		_ = seg.f.Close()
	}
	s.segs = nil
	s.viewMu.Unlock()
	s.cache.clear()
	if s.lockFile != nil {
		flockRelease(s.lockFile)
		_ = s.lockFile.Close()
		s.lockFile = nil
	}
}

// RecoveryReport returns the report produced at Open.
func (s *Store) RecoveryReport() RecoveryReport {
	return s.report
}

// Stats returns a point-in-time operational summary.
func (s *Store) Stats() Stats {
	s.gate.RLock()
	defer s.gate.RUnlock()
	s.regMu.RLock()
	var av, cv, iv int
	for _, v := range s.versions {
		switch v.State {
		case VersionActive:
			av++
		case VersionClosed:
			cv++
		case VersionInvalid:
			iv++
		}
	}
	signoffs := len(s.signoffMeta)
	s.regMu.RUnlock()

	s.viewMu.RLock()
	segs := make([]*segment, len(s.segs))
	copy(segs, s.segs)
	s.viewMu.RUnlock()
	var segBytes int64
	for _, seg := range segs {
		segBytes += seg.meta.Bytes
	}
	var walBytes, ledgerBytes int64
	if s.dataWal != nil {
		walBytes = s.dataWal.size()
	}
	if s.ledgerWal != nil {
		ledgerBytes = s.ledgerWal.size()
	}
	return Stats{
		DataSeq:         s.lastDataSeq.Load(),
		SegmentFiles:    len(segs),
		SegmentBytes:    segBytes,
		DataWALBytes:    walBytes,
		LedgerBytes:     ledgerBytes,
		CacheBytes:      s.cache.residentBytes(),
		VersionsActive:  av,
		VersionsClosed:  cv,
		VersionsInvalid: iv,
		SignOffs:        signoffs,
		Compactions:     s.compactions.Load(),
		Flushes:         s.flushes.Load(),
		RecoveryTrusted: s.report.TrustedDataSeq,
	}
}

// retentionAnchors returns the data watermarks that compaction must keep
// history for: every non-invalid registered version plus the current head.
func (s *Store) retentionAnchorsLocked() []uint64 {
	s.regMu.RLock()
	defer s.regMu.RUnlock()
	anchors := make([]uint64, 0, len(s.versions)+1)
	for _, id := range s.versionOrder {
		v := s.versions[id]
		if v != nil && v.State != VersionInvalid {
			anchors = append(anchors, v.AnchorSeq)
		}
	}
	anchors = append(anchors, s.lastDataSeq.Load())
	return anchors
}
