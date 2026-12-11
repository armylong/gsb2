package filterreg

import (
	"bytes"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"filterreg/internal/calstore"
	"filterreg/internal/sst"
)

// Options tunes a registry. Zero values pick sensible defaults.
type Options struct {
	// BlockCacheBytes bounds the shared SST block cache (default 24 MiB).
	BlockCacheBytes int
	// WALMaxBytes is the per-handle write-ahead log checkpoint threshold
	// (default 32 MiB).
	WALMaxBytes int64
	// LockTimeout is how long Open/commit wait for the inter-process lock.
	LockTimeout time.Duration
	// BlockTarget is the approximate SST data block size (default 8 KiB).
	BlockTarget int

	// recoveryHook, when set, is invoked at recovery phases. It exists for
	// crash-injection tests and is nil in normal use.
	recoveryHook func(phase string)
	// commitHook, when set, is invoked at commit phases.
	commitHook func(phase string)
}

func (o Options) withDefaults() Options {
	if o.BlockCacheBytes <= 0 {
		o.BlockCacheBytes = 24 << 20
	}
	if o.WALMaxBytes <= 0 {
		o.WALMaxBytes = 32 << 20
	}
	if o.LockTimeout <= 0 {
		o.LockTimeout = 30 * time.Second
	}
	if o.BlockTarget <= 0 {
		o.BlockTarget = 8 << 10
	}
	return o
}

// DB is a local, crash-safe telescope registration and review registry.
type DB struct {
	dir  string
	opts Options

	lockPath string
	headPath string
	dataDir  string
	walDir   string
	calDir   string
	gcDir    string

	cache    *sst.BlockCache
	calBlobs *calstore.Store
	leases   *blobLeases

	commitMu sync.Mutex
	closed   atomic.Bool

	srcMu  sync.RWMutex
	tables []*sst.Table

	metaMu        sync.RWMutex
	batches       map[BatchID]BatchInfo
	cals          map[uint64]Calibration
	calHead       map[string]uint64
	rvs           map[uint64]ReadVersion
	rvReleased    map[uint64]uint64
	sets          map[ReadingSetID]readingSetRecord
	invalidations map[ReadingSetID]invalidationRecord
	receipts      map[uint64]Receipt

	viewMu      sync.Mutex
	activeViews map[uint64]int
	activeRV    map[uint64]ReadVersion

	gcMu sync.Mutex

	lastSeq atomic.Uint64
	wal     *walFile
}

// Open opens (and recovers) the registry at dir. It is safe to call from
// multiple processes; recovery and commits are serialized by an advisory lock.
func Open(dir string, opts Options) (*DB, error) {
	opts = opts.withDefaults()
	if dir == "" {
		return nil, fmt.Errorf("%w: empty directory", ErrValidation)
	}
	for _, sub := range []string{"", "data", "wal", "cal", "cal/blobs", "gc"} {
		if err := os.MkdirAll(filepath.Join(dir, sub), 0o755); err != nil {
			return nil, err
		}
	}

	db := &DB{
		dir:           dir,
		opts:          opts,
		lockPath:      filepath.Join(dir, "LOCK"),
		headPath:      filepath.Join(dir, "head"),
		dataDir:       filepath.Join(dir, "data"),
		walDir:        filepath.Join(dir, "wal"),
		calDir:        filepath.Join(dir, "cal", "blobs"),
		gcDir:         filepath.Join(dir, "gc"),
		cache:         sst.NewBlockCache(opts.BlockCacheBytes),
		batches:       make(map[BatchID]BatchInfo),
		cals:          make(map[uint64]Calibration),
		calHead:       make(map[string]uint64),
		rvs:           make(map[uint64]ReadVersion),
		rvReleased:    make(map[uint64]uint64),
		sets:          make(map[ReadingSetID]readingSetRecord),
		invalidations: make(map[ReadingSetID]invalidationRecord),
		receipts:      make(map[uint64]Receipt),
		activeViews:   make(map[uint64]int),
		activeRV:      make(map[uint64]ReadVersion),
		leases:        newBlobLeases(),
	}
	var err error
	db.calBlobs, err = calstore.New(db.calDir)
	if err != nil {
		return nil, err
	}

	lock, err := acquireLock(db.lockPath, opts.LockTimeout)
	if err != nil {
		return nil, err
	}
	defer lock.release()

	db.hookRecovery("recovery-start")

	// Remove segment temp files left by a crashed flush.
	if err := removeTempFiles(db.dataDir, ".sst-tmp-"); err != nil {
		return nil, err
	}
	if err := removeTempFiles(db.calDir, ".blob-tmp-"); err != nil {
		return nil, err
	}

	// Recover every WAL left by a dead or previous handle.
	walFiles, err := listWALFiles(db.walDir)
	if err != nil {
		return nil, err
	}
	var recovered []recoveredTxn
	maxWALSeq := uint64(0)
	for _, wf := range walFiles {
		txns, tail, scanErr := recoverWAL(wf)
		if scanErr != nil {
			return nil, scanErr
		}
		if fi, statErr := os.Stat(wf); statErr == nil && tail < fi.Size() {
			if err := truncateFileTail(wf, tail); err != nil {
				return nil, err
			}
		}
		for _, tx := range txns {
			recovered = append(recovered, tx)
			if tx.Seq > maxWALSeq {
				maxWALSeq = tx.Seq
			}
		}
	}
	sort.Slice(recovered, func(i, j int) bool { return recovered[i].Seq < recovered[j].Seq })
	db.hookRecovery("after-wal-scan")

	// Re-materialize segments for committed transactions whose segment is
	// missing (crash between WAL commit and segment rename).
	for _, tx := range recovered {
		segPath := db.segmentPath(tx.Seq)
		if _, err := os.Stat(segPath); err == nil {
			continue
		} else if !os.IsNotExist(err) {
			return nil, err
		}
		db.hookRecovery("before-segment-rebuild")
		entries := make([]sst.Entry, len(tx.Ops))
		for i, op := range tx.Ops {
			entries[i] = sst.Entry{Key: op.Key, Value: op.Value, Seq: tx.Seq}
		}
		if _, err := sst.WriteFile(segPath, entries, opts.BlockTarget); err != nil {
			return nil, fmt.Errorf("rebuild segment seq=%d: %w", tx.Seq, err)
		}
		db.hookRecovery("after-segment-rebuild")
	}
	db.hookRecovery("after-wal-reconcile")

	// All WAL frames are now represented by durable segments; the old logs
	// belong to handles that are dead or between commits.
	for _, wf := range walFiles {
		_ = os.Remove(wf)
	}

	// Open every immutable segment.
	tables, err := openAllTables(db.dataDir, db.cache)
	if err != nil {
		return nil, err
	}
	db.tables = tables
	maxSegSeq := maxSegmentSeq(tables)

	if err := db.rebuildMetadata(); err != nil {
		return nil, err
	}

	// Repair the durable sequence counter.
	headSeq := readHead(db.headPath)
	db.lastSeq.Store(max64(headSeq, max64(maxSegSeq, maxWALSeq)))
	if db.lastSeq.Load() > headSeq {
		if err := atomicWriteFile(db.headPath, []byte(strconv.FormatUint(db.lastSeq.Load(), 10)+"\n"), 0o644); err != nil {
			return nil, err
		}
	}
	db.hookRecovery("recovery-done")

	// This handle owns a fresh private WAL.
	db.wal, err = newWAL(db.walDir)
	if err != nil {
		return nil, err
	}
	return db, nil
}

func (db *DB) hookRecovery(phase string) {
	if db.opts.recoveryHook != nil {
		db.opts.recoveryHook(phase)
	}
}

func (db *DB) hookCommit(phase string) {
	if db.opts.commitHook != nil {
		db.opts.commitHook(phase)
	}
}

func (db *DB) segmentPath(seq uint64) string {
	return filepath.Join(db.dataDir, fmt.Sprintf("t-%020d.sst", seq))
}

func openAllTables(dataDir string, cache *sst.BlockCache) ([]*sst.Table, error) {
	entries, err := os.ReadDir(dataDir)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".sst") {
			continue
		}
		paths = append(paths, filepath.Join(dataDir, name))
	}
	sort.Strings(paths)
	tables := make([]*sst.Table, 0, len(paths))
	for _, p := range paths {
		t, err := sst.Open(p, cache)
		if err != nil {
			return nil, fmt.Errorf("open segment %s: %w", p, err)
		}
		tables = append(tables, t)
	}
	return tables, nil
}

func maxSegmentSeq(tables []*sst.Table) uint64 {
	var max uint64
	for _, t := range tables {
		name := filepath.Base(t.Path())
		if strings.HasPrefix(name, "t-") && strings.HasSuffix(name, ".sst") {
			if n, err := strconv.ParseUint(strings.TrimSuffix(strings.TrimPrefix(name, "t-"), ".sst"), 10, 64); err == nil {
				if n > max {
					max = n
				}
			}
		}
	}
	return max
}

func readHead(path string) uint64 {
	b, err := os.ReadFile(path)
	if err != nil {
		return 0
	}
	n, err := strconv.ParseUint(strings.TrimSpace(string(b)), 10, 64)
	if err != nil {
		return 0
	}
	return n
}

func atomicWriteFile(path string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".atomic-*")
	if err != nil {
		return err
	}
	name := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(name)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(name, path); err != nil {
		return err
	}
	cleanup = false
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

func removeTempFiles(dir, prefix string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), prefix) {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	return nil
}

func max64(a, b uint64) uint64 {
	if a > b {
		return a
	}
	return b
}

// Close checkpoints and releases all resources. It is safe to call once.
func (db *DB) Close() error {
	if db == nil {
		return nil
	}
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	if db.closed.Swap(true) {
		return nil
	}
	if db.wal != nil {
		db.wal.remove()
	}
	db.srcMu.RLock()
	tables := db.tables
	db.srcMu.RUnlock()
	var firstErr error
	for _, t := range tables {
		if err := t.Close(); err != nil && firstErr == nil {
			firstErr = err
		}
	}
	return firstErr
}

// crashClose closes descriptors without checkpointing or removing the WAL,
// simulating a sudden process exit for crash-injection tests.
func (db *DB) crashClose() error {
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	if db.closed.Swap(true) {
		return nil
	}
	if db.wal != nil {
		_ = db.wal.closeWithoutRemove()
	}
	db.srcMu.RLock()
	tables := db.tables
	db.srcMu.RUnlock()
	for _, t := range tables {
		_ = t.Close()
	}
	return nil
}

func (db *DB) checkOpen() error {
	if db.closed.Load() {
		return ErrClosed
	}
	return nil
}

func (db *DB) withLock(fn func() error) error {
	lk, err := acquireLock(db.lockPath, db.opts.LockTimeout)
	if err != nil {
		return err
	}
	defer lk.release()
	return fn()
}

// sources returns the immutable table set currently visible to this handle.
func (db *DB) sources() []*sst.Table {
	db.srcMu.RLock()
	defer db.srcMu.RUnlock()
	out := make([]*sst.Table, len(db.tables))
	copy(out, db.tables)
	return out
}

// Refresh picks up segments and metadata committed by other processes since
// this handle was opened. It does not change this handle's own state beyond
// adding newly discovered tables.
func (db *DB) Refresh() error {
	if err := db.checkOpen(); err != nil {
		return err
	}
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	return db.withLock(func() error {
		if err := db.discoverRemoteSegments(); err != nil {
			return err
		}
		if h := readHead(db.headPath); h > db.lastSeq.Load() {
			db.lastSeq.Store(h)
		}
		return nil
	})
}

var metadataPrefixes = [][]byte{
	[]byte("b\x00"), []byte("l\x00"), []byte("v\x00"), []byte("z\x00"),
	[]byte("r\x00"), []byte("i\x00"), []byte("p\x00"),
}

// discoverRemoteSegments opens segment files that appeared on disk (usually
// written by another process) and ingests their metadata KVs into the maps.
// Only paths not already open are opened, so a commit on a store with many
// segments does not re-parse every sparse index. Must be called while holding
// the inter-process lock.
func (db *DB) discoverRemoteSegments() error {
	entries, err := os.ReadDir(db.dataDir)
	if err != nil {
		return err
	}
	known := make(map[string]bool)
	db.srcMu.RLock()
	for _, t := range db.tables {
		known[t.Path()] = true
	}
	db.srcMu.RUnlock()

	var added []*sst.Table
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".sst") {
			continue
		}
		p := filepath.Join(db.dataDir, name)
		if known[p] {
			continue
		}
		t, err := sst.Open(p, db.cache)
		if err != nil {
			return fmt.Errorf("open new segment %s: %w", p, err)
		}
		added = append(added, t)
	}
	if len(added) == 0 {
		return nil
	}
	db.srcMu.Lock()
	db.tables = append(db.tables, added...)
	db.srcMu.Unlock()

	db.metaMu.Lock()
	defer db.metaMu.Unlock()
	for _, t := range added {
		for _, pfx := range metadataPrefixes {
			it, err := t.SeekGE(pfx)
			if err != nil {
				return err
			}
			for it.Valid() {
				if !bytes.HasPrefix(it.Key(), pfx) {
					break
				}
				if err := db.applyMetaKVLocked(it.Key(), it.Value()); err != nil {
					return err
				}
				if !it.Next() {
					if it.Err() != nil {
						return it.Err()
					}
					break
				}
			}
		}
	}
	return nil
}

// runTxn is the single serialization point for state changes: in-process via
// commitMu and across processes via flock. seq is allocated from the durable
// head counter under the lock; the WAL commit frame is the commit point; the
// per-transaction segment is the queryable materialization.
//
// build returns the domain operations and a partially filled receipt (entity
// ids, swap chain fields). runTxn assigns the commit coordinates, fingerprints
// the domain operations, appends the persisted receipt operation last, then
// writes WAL + segment + head.
func (db *DB) runTxn(kind string, batch BatchID, committer string, build func(seq uint64) (ops []kvOp, r *Receipt, err error)) (*Receipt, error) {
	if err := db.checkOpen(); err != nil {
		return nil, err
	}
	db.commitMu.Lock()
	defer db.commitMu.Unlock()

	var receipt *Receipt
	err := db.withLock(func() error {
		// Pick up segments committed by other processes before allocating a
		// sequence and chaining calibration versions, so version chains stay
		// linear across processes.
		if err := db.discoverRemoteSegments(); err != nil {
			return err
		}
		headSeq := readHead(db.headPath)
		if cur := db.lastSeq.Load(); headSeq < cur {
			headSeq = cur
		}
		seq := headSeq + 1

		ops, r, err := build(seq)
		if err != nil {
			return err
		}
		if len(ops) == 0 {
			return fmt.Errorf("%w: empty transaction", ErrValidation)
		}
		r.Seq = seq
		r.Kind = kind
		r.BatchID = batch
		r.Committer = committer
		r.CommittedAt = time.Now().UTC()
		r.TxID = newTxID(seq)
		domainDigest := txnDigestBytes(ops)
		r.Hash = hex.EncodeToString(domainDigest[:])

		// The receipt itself is persisted as the last operation so that a
		// restart can prove the commit coordinates and fingerprint.
		ops = append(ops, kvOp{Key: keyReceipt(seq), Value: encodeReceipt(*r)})

		db.hookCommit("before-wal")
		if _, err := db.wal.appendTxn(seq, r.TxID, ops); err != nil {
			return fmt.Errorf("wal append: %w", err)
		}
		db.hookCommit("after-wal")

		entries := make([]sst.Entry, len(ops))
		for i, op := range ops {
			entries[i] = sst.Entry{Key: op.Key, Value: op.Value, Seq: seq}
		}
		segPath := db.segmentPath(seq)
		if _, err := sst.WriteFile(segPath, entries, db.opts.BlockTarget); err != nil {
			return fmt.Errorf("write segment: %w", err)
		}
		db.hookCommit("after-segment")

		tbl, err := sst.Open(segPath, db.cache)
		if err != nil {
			return fmt.Errorf("open new segment: %w", err)
		}
		db.srcMu.Lock()
		db.tables = append(db.tables, tbl)
		db.srcMu.Unlock()

		if err := db.applyOps(ops); err != nil {
			return err
		}

		if err := atomicWriteFile(db.headPath, []byte(strconv.FormatUint(seq, 10)+"\n"), 0o644); err != nil {
			return err
		}
		db.lastSeq.Store(seq)

		if err := db.wal.maybeCheckpoint(db.opts.WALMaxBytes); err != nil {
			// Checkpoint failure does not endanger committed data; the WAL is
			// only a recovery aid and will be reconciled on next open.
			_ = err
		}
		db.hookCommit("committed")
		receipt = r
		return nil
	})
	if err != nil {
		return nil, err
	}
	return receipt, nil
}
