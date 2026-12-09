package lsm

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
)

// DB is a multi-column-family local LSM engine. All committed batches get one
// global sequence number and one CRC-framed WAL record containing every CF
// operation, which is the atomicity boundary across column families.
type DB struct {
	root     string
	opts     *Options
	manifest *Manifest
	wal      *WAL

	commitMu sync.Mutex
	cfMu     sync.RWMutex
	cfs      map[string]*CF
	cfByID   map[uint64]*CF
	dropped  map[string]bool

	nextCFID   atomic.Uint64
	nextFileID atomic.Uint64
	nextSeq    uint64 // guarded by commitMu
	appliedSeq atomic.Uint64

	closed    atomic.Bool
	closeOnce sync.Once
	closeErr  error
	logf      func(string, ...any)
}

// Open opens (or recovers) a database directory.
func Open(dir string, opts *Options) (*DB, error) {
	if opts == nil {
		opts = DefaultOptions()
	}
	opts.normalize()
	if opts.Logger == nil {
		opts.Logger = func(format string, args ...any) {
			// Default diagnostics go to stderr via the standard logger only
			// when something is logged; keep the engine dependency-free.
			fmt.Fprintf(os.Stderr, "lsm: "+format+"\n", args...)
		}
	}
	if err := os.MkdirAll(filepath.Join(dir, "cf"), 0o755); err != nil {
		return nil, err
	}
	_ = syncDir(dir)

	manPath := filepath.Join(dir, manifestName)
	man, err := openManifest(manPath)
	if err != nil {
		return nil, err
	}

	db := &DB{
		root:     dir,
		opts:     opts,
		manifest: man,
		cfs:      make(map[string]*CF),
		cfByID:   make(map[uint64]*CF),
		dropped:  make(map[string]bool),
		nextSeq:  1,
		logf:     opts.Logger,
	}

	if err := db.recoverManifest(manPath); err != nil {
		_ = man.close()
		return nil, err
	}
	if err := db.recoverWAL(); err != nil {
		_ = man.close()
		return nil, err
	}
	if err := db.checkpointRecovery(); err != nil {
		_ = man.close()
		return nil, err
	}

	db.wal, err = openWAL(filepath.Join(dir, walName))
	if err != nil {
		_ = man.close()
		return nil, err
	}
	if err := db.wal.reset(); err != nil {
		_ = db.wal.close()
		_ = man.close()
		return nil, err
	}
	_ = syncDir(dir)

	for _, cf := range db.cfs {
		cf.start()
	}
	return db, nil
}

// cfRecover is the metadata-only final state of one CF after replaying the
// manifest log.
type cfRecover struct {
	name    string
	dropped bool
	files   map[uint64]FileMeta
}

func (db *DB) recoverManifest(manPath string) error {
	builds := make(map[uint64]*cfRecover)
	var maxCFID, maxFileID, maxSeq uint64

	res, err := scanManifest(manPath, func(rec manRecord) error {
		switch rec.Cmd {
		case manCreateCF:
			builds[rec.CFID] = &cfRecover{name: rec.Name, files: make(map[uint64]FileMeta)}
			if rec.CFID > maxCFID {
				maxCFID = rec.CFID
			}
		case manDropCF:
			b := builds[rec.CFID]
			if b == nil {
				b = &cfRecover{files: make(map[uint64]FileMeta)}
				builds[rec.CFID] = b
			}
			b.dropped = true
		case manVersion:
			b := builds[rec.CFID]
			if b == nil {
				return fmt.Errorf("lsm: manifest version for unknown cf %d", rec.CFID)
			}
			if b.files == nil {
				b.files = make(map[uint64]FileMeta)
			}
			for _, fm := range rec.Added {
				b.files[fm.ID] = fm
				if fm.ID > maxFileID {
					maxFileID = fm.ID
				}
				if fm.MaxSeq > maxSeq {
					maxSeq = fm.MaxSeq
				}
			}
			for _, id := range rec.Removed {
				delete(b.files, id)
			}
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("replay manifest: %w", err)
	}
	// A torn/corrupt tail is truncated so future appends start clean.
	if res != nil && (res.Torn || res.Corrupt) && res.BadOffset >= 0 {
		db.logf("manifest tail at offset %d is %s; truncating to %d",
			res.BadOffset, corruptionKind(res), res.ValidEnd)
		if err := db.manifest.truncateTo(res.ValidEnd); err != nil {
			return err
		}
	}

	db.nextCFID.Store(maxCFID)
	db.nextFileID.Store(maxFileID)
	if m := maxSeq + 1; m > db.nextSeq {
		db.nextSeq = m
	}

	if len(builds) == 0 {
		// Fresh database: create the conventional default CF.
		if _, err := db.createCFLocked("default"); err != nil {
			return err
		}
		return nil
	}

	for id, b := range builds {
		dir := cfDir(db.root, id)
		if b.dropped {
			// CF was deleted: its whole directory is metadata-orphaned.
			if err := os.RemoveAll(dir); err != nil {
				return err
			}
			if b.name != "" {
				db.dropped[b.name] = true
			}
			continue
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		if err := reconcileCFDir(db.root, id, b.files); err != nil {
			return err
		}
		ver := newVersion(db.opts.MaxLevels)
		for _, fm := range b.files {
			sf, err := newSSTFile(db.root, fm)
			if err != nil {
				return fmt.Errorf("open sst cf=%d file=%d: %w", id, fm.ID, err)
			}
			lvl := fm.Level
			if lvl >= len(ver.levels) {
				lvl = len(ver.levels) - 1
			}
			if lvl < 0 {
				lvl = 0
			}
			ver.levels[lvl] = append(ver.levels[lvl], sf)
		}
		ver.pin() // CF current-version ownership pin
		cf := newCF(db, id, b.name, ver)
		db.cfs[b.name] = cf
		db.cfByID[id] = cf
	}
	return nil
}

func corruptionKind(r *frameScanResult) string {
	if r.Torn {
		return "torn"
	}
	return "corrupt"
}

// reconcileCFDir removes temp files and SSTables not referenced by the
// recovered manifest state (orphans from crashed flush/compaction).
func reconcileCFDir(root string, cfID uint64, live map[uint64]FileMeta) error {
	dir := cfDir(root, cfID)
	entries, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	changed := false
	for _, e := range entries {
		name := e.Name()
		if strings.HasSuffix(name, ".tmp") {
			if err := os.Remove(filepath.Join(dir, name)); err != nil {
				return err
			}
			changed = true
			continue
		}
		if !strings.HasSuffix(name, ".sst") {
			continue
		}
		var id uint64
		if _, err := fmt.Sscanf(name, "%d.sst", &id); err != nil {
			continue
		}
		if _, ok := live[id]; !ok {
			if err := os.Remove(filepath.Join(dir, name)); err != nil {
				return err
			}
			changed = true
		}
	}
	if changed {
		_ = syncDir(dir)
	}
	// Verify every referenced file exists (directory metadata lag is closed
	// by our fsync-before-manifest protocol; a missing file is a hard error).
	for id, fm := range live {
		p := sstPath(root, cfID, id)
		if _, err := os.Stat(p); err != nil {
			return fmt.Errorf("referenced sst %s missing: %w", p, err)
		}
		_ = fm
	}
	return nil
}

func (db *DB) recoverWAL() error {
	path := filepath.Join(db.root, walName)
	res, maxSeq, err := scanWAL(path, func(rec *walRecord) error {
		for _, op := range rec.Ops {
			cf := db.cfs[op.CF]
			if cf == nil {
				// The CF was dropped after this batch was written; its effects
				// are intentionally gone. Live CFs still get their redo.
				continue
			}
			cf.applyRecovered(rec.Seq, op)
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("replay wal: %w", err)
	}
	if res != nil && (res.Torn || res.Corrupt) {
		db.logf("wal tail at offset %d is %s; unreadable records are discarded",
			res.BadOffset, corruptionKind(res))
	}
	if m := maxSeq + 1; m > db.nextSeq {
		db.nextSeq = m
	}
	db.appliedSeq.Store(db.nextSeq - 1)
	return nil
}

// checkpointRecovery flushes all replayed WAL memtables into SSTables and
// records version edits, making the manifest+SST state complete before the
// WAL is reset. Any crash before this finishes simply replays the WAL again.
func (db *DB) checkpointRecovery() error {
	for _, cf := range db.cfs {
		cf.mu.Lock()
		mem := cf.active
		cf.active = newMemTable()
		cf.mu.Unlock()
		if mem.empty() {
			continue
		}
		if err := cf.flushMem(mem); err != nil {
			return fmt.Errorf("checkpoint flush cf=%s: %w", cf.name, err)
		}
	}
	return nil
}

func (db *DB) allocFileID() uint64 { return db.nextFileID.Add(1) }

// createCFLocked assigns an id, creates the directory and persists the
// create record. Caller must hold db.commitMu (and will take cfMu itself).
func (db *DB) createCFLocked(name string) (*CF, error) {
	id := db.nextCFID.Add(1)
	dir := cfDir(db.root, id)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	_ = syncDir(filepath.Join(db.root, "cf"))
	if err := db.manifest.append(manRecord{Cmd: manCreateCF, CFID: id, Name: name}); err != nil {
		return nil, err
	}
	cf := newCF(db, id, name, nil)
	db.cfs[name] = cf
	db.cfByID[id] = cf
	return cf, nil
}

// CreateCF creates a new independent column family.
func (db *DB) CreateCF(name string) (*CF, error) {
	if !validCFName(name) {
		return nil, fmt.Errorf("lsm: invalid cf name %q", name)
	}
	if db.closed.Load() {
		return nil, ErrClosed
	}
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	if db.closed.Load() {
		return nil, ErrClosed
	}
	db.cfMu.Lock()
	defer db.cfMu.Unlock()
	if _, ok := db.cfs[name]; ok {
		return nil, ErrCFExists
	}
	cf, err := db.createCFLocked(name)
	if err != nil {
		return nil, err
	}
	cf.start()
	return cf, nil
}

func validCFName(name string) bool {
	if name == "" || name == "." || name == ".." {
		return false
	}
	if strings.ContainsAny(name, `/\`) {
		return false
	}
	return true
}

// DropCF deletes a column family. Background flush/compaction tasks for the CF
// are stopped and waited for. The manifest drop record is durable first;
// SST files pinned by existing snapshots remain readable until those
// snapshots close, after which the files are unlinked. A crash before
// cleanup is reconciled at next Open (dropped CF directory removed).
func (db *DB) DropCF(name string) error {
	if db.closed.Load() {
		return ErrClosed
	}
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	if db.closed.Load() {
		return ErrClosed
	}

	db.cfMu.Lock()
	cf, ok := db.cfs[name]
	if !ok {
		db.cfMu.Unlock()
		return ErrCFNotFound
	}
	delete(db.cfs, name)
	delete(db.cfByID, cf.id)
	db.dropped[name] = true
	db.cfMu.Unlock()

	cf.dropped.Store(true)
	if err := db.manifest.append(manRecord{Cmd: manDropCF, CFID: cf.id}); err != nil {
		return err
	}

	// Wait for any in-flight flush/compaction so no version install races the
	// teardown.
	cf.stop()

	cf.mu.Lock()
	ver := cf.ver
	cf.ver = nil
	cf.mu.Unlock()
	if ver != nil {
		ver.unpin() // release the CF ownership pin; snapshot pins keep files alive
	}
	_ = os.Remove(cf.dir) // remove the empty directory if no pinned files remain
	return nil
}

// Write commits a batch atomically across all named column families. It
// returns the assigned global sequence number.
func (db *DB) Write(b *Batch) (uint64, error) {
	if b == nil || b.Len() == 0 {
		return 0, ErrInvalidBatch
	}
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	if db.closed.Load() {
		return 0, ErrClosed
	}

	db.cfMu.RLock()
	cfs := make([]*CF, len(b.ops))
	for i, op := range b.ops {
		if len(op.Key) == 0 {
			db.cfMu.RUnlock()
			return 0, fmt.Errorf("%w: empty key in cf %q", ErrInvalidBatch, op.CF)
		}
		cf := db.cfs[op.CF]
		if cf == nil {
			db.cfMu.RUnlock()
			return 0, fmt.Errorf("cf %q: %w", op.CF, ErrCFNotFound)
		}
		cfs[i] = cf
	}
	db.cfMu.RUnlock()

	seq := db.nextSeq
	db.nextSeq++
	payload, err := encodeWALRecord(seq, b)
	if err != nil {
		db.nextSeq-- // never happens for our types; keep sequence space clean on encode failure
		return 0, err
	}
	if err := db.wal.appendFrame(payload, db.opts.SyncWrites); err != nil {
		db.nextSeq--
		return 0, err
	}
	// Commit point reached (WAL frame durable). Apply to every CF before the
	// sequence becomes visible; appliedSeq only advances after all CFs.
	for i, op := range b.ops {
		cfs[i].apply(seq, op)
	}
	db.appliedSeq.Store(seq)
	return seq, nil
}

// Put is a convenience single-CF put.
func (db *DB) Put(cf string, key, value []byte) (uint64, error) {
	return db.Write(NewBatch().Put(cf, key, value))
}

// Delete is a convenience single-CF delete.
func (db *DB) Delete(cf string, key []byte) (uint64, error) {
	return db.Write(NewBatch().Delete(cf, key))
}

// Get reads the latest committed value in cf.
func (db *DB) Get(cf string, key []byte) ([]byte, bool, error) {
	snap, err := db.NewSnapshot()
	if err != nil {
		return nil, false, err
	}
	defer snap.Close()
	return snap.Get(cf, key)
}

// NewSnapshot returns a consistent global view at the latest fully applied
// sequence, pinning all current CF files and memtables.
func (db *DB) NewSnapshot() (*Snapshot, error) {
	if db.closed.Load() {
		return nil, ErrClosed
	}
	seq := db.appliedSeq.Load()
	snap := &Snapshot{db: db, seq: seq, views: make(map[string]*cfView)}

	db.cfMu.RLock()
	defer db.cfMu.RUnlock()
	for name, cf := range db.cfs {
		cf.mu.RLock()
		mems := make([]*memTable, 0, len(cf.imm)+1)
		mems = append(mems, cf.active)
		mems = append(mems, cf.imm...)
		ver := cf.ver
		if ver != nil {
			ver.pin()
		}
		cf.mu.RUnlock()
		if ver == nil {
			continue
		}
		snap.views[name] = &cfView{cf: cf, mems: mems, ver: ver}
	}
	return snap, nil
}

// ListCFs returns the names of all live column families, sorted.
func (db *DB) ListCFs() []string {
	db.cfMu.RLock()
	defer db.cfMu.RUnlock()
	names := make([]string, 0, len(db.cfs))
	for n := range db.cfs {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// ListDroppedCFs returns names of CFs dropped during this process lifetime or
// recovered as dropped from the manifest.
func (db *DB) ListDroppedCFs() []string {
	db.cfMu.RLock()
	defer db.cfMu.RUnlock()
	names := make([]string, 0, len(db.dropped))
	for n := range db.dropped {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

// FlushCF forces a memtable flush for one CF.
func (db *DB) FlushCF(name string) error {
	db.cfMu.RLock()
	cf := db.cfs[name]
	db.cfMu.RUnlock()
	if cf == nil {
		return ErrCFNotFound
	}
	cf.Flush()
	return nil
}

// CompactCF runs compaction to quiescence for one CF.
func (db *DB) CompactCF(name string) error {
	db.cfMu.RLock()
	cf := db.cfs[name]
	db.cfMu.RUnlock()
	if cf == nil {
		return ErrCFNotFound
	}
	return cf.CompactAll()
}

// Stats returns rough per-CF file/memtable counts for diagnostics.
func (db *DB) Stats() map[string]any {
	out := map[string]any{}
	db.cfMu.RLock()
	defer db.cfMu.RUnlock()
	for name, cf := range db.cfs {
		cf.mu.RLock()
		var files, bytes int64
		if cf.ver != nil {
			files = int64(cf.ver.fileCount())
			bytes = cf.ver.totalBytes()
		}
		memSize := cf.active.approximateSize()
		for _, m := range cf.imm {
			memSize += m.approximateSize()
		}
		cf.mu.RUnlock()
		out[name] = map[string]int64{"sst_files": files, "sst_bytes": bytes, "mem_bytes": memSize}
	}
	return out
}

// Close stops all background loops and closes file handles. Snapshots should
// be closed before Close; pinned SST files are never removed by Close.
// Close is idempotent.
func (db *DB) Close() error {
	db.closeOnce.Do(func() {
		db.closed.Store(true)

		db.commitMu.Lock()
		db.cfMu.RLock()
		cfs := make([]*CF, 0, len(db.cfs))
		for _, cf := range db.cfs {
			cfs = append(cfs, cf)
		}
		db.cfMu.RUnlock()
		db.commitMu.Unlock()

		for _, cf := range cfs {
			cf.stop()
		}
		var errs []error
		if db.wal != nil {
			if err := db.wal.close(); err != nil {
				errs = append(errs, err)
			}
		}
		if db.manifest != nil {
			if err := db.manifest.close(); err != nil {
				errs = append(errs, err)
			}
		}
		db.closeErr = errors.Join(errs...)
	})
	return db.closeErr
}
