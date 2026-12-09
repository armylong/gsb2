package docstore

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
)

// Options configures a database. Zero values select safe defaults.
type Options struct {
	// NoSync disables fsync after each commit. Fast, but the most recent
	// committed transactions may be lost on power loss. Default false.
	NoSync bool
	// MaxWALBytes rotates the active WAL into a sealed segment past this size.
	// 0 selects 8 MiB.
	MaxWALBytes int64
	// AutoCompact runs background compaction whenever sealed segments exist.
	AutoCompact bool
	// CompactMinBytes suppresses background compaction below a sealed-segment
	// total size. 0 selects 1 MiB.
	CompactMinBytes int64
}

func (o *Options) withDefaults() {
	if o.MaxWALBytes <= 0 {
		o.MaxWALBytes = 8 << 20
	}
	if o.CompactMinBytes <= 0 {
		o.CompactMinBytes = 1 << 20
	}
}

// Stats is a point-in-time operational snapshot.
type Stats struct {
	Seq             uint64 // last committed transaction sequence
	Docs            int    // live document count
	Files           int    // on-disk data files referenced by the manifest
	ActiveWALBytes  int64
	SealedBytes     int64
	Compactions     int64
	ActiveReaders   int
}

// DB is an embedded document store. A single DB instance may be used by many
// goroutines; concurrency is coordinated internally.
type DB struct {
	dir string
	opt Options

	commitMu sync.Mutex // serializes WAL append + state publication
	state    atomic.Pointer[dbState]
	wm       *watermark

	wal     *walWriter
	walName string
	walID   uint64
	manifest *manifest

	compacting atomic.Bool
	compN      atomic.Int64

	closed atomic.Bool
	closeMu sync.Mutex

	// crashHook is non-nil only in deliberately-killed child test processes.
	hooksMu     sync.Mutex
	crashHook   func(string)
}

// Open opens (creating if necessary) a database in dir.
func Open(dir string, opts *Options) (*DB, error) {
	o := Options{}
	if opts != nil {
		o = *opts
	}
	o.withDefaults()

	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("docstore: create dir: %w", err)
	}
	db := &DB{dir: dir, opt: o, wm: newWatermark()}

	if err := db.recoverAndOpen(); err != nil {
		return nil, err
	}
	return db, nil
}

// View runs fn in a read-only transaction pinned to one MVCC snapshot.
func (db *DB) View(fn func(*Tx) error) error {
	if db.isClosed() {
		return ErrClosed
	}
	tx := db.begin(false)
	defer tx.Rollback()
	return fn(tx)
}

// Update runs fn in a read-write transaction. If fn returns an error the
// transaction is rolled back; otherwise it is committed atomically.
func (db *DB) Update(fn func(*Tx) error) error {
	if db.isClosed() {
		return ErrClosed
	}
	tx := db.begin(true)
	if err := fn(tx); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit()
}

func (db *DB) isClosed() bool { return db.closed.Load() }

// commit serializes all writers. Readers take no lock at all: they pin an
// immutable state through the watermark and walk persistent treaps.
func (db *DB) commit(tx *Tx) error {
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	if db.isClosed() {
		return ErrClosed
	}
	base := db.state.Load()
	seq := base.seq + 1

	// 1) Every mutation frame of this transaction ...
	for _, m := range tx.muts {
		var payload []byte
		switch m.typ {
		case framePut:
			payload = encodePut(m.key, m.body, m.newTags)
		case frameDelete:
			payload = encodeKey(m.key)
		case frameTagAdd, frameTagRemove:
			payload = encodeTag(m.key, m.tag)
		default:
			return fmt.Errorf("docstore: internal: bad mutation type %d", m.typ)
		}
		if err := db.wal.writeFrame(m.typ, payload); err != nil {
			return err
		}
	}
	// 2) ... followed by its single commit frame, then one fsync. A crash at
	// any point before this completes leaves no commit record on replay.
	if err := db.wal.writeFrame(frameCommit,
		encodeCommit(seq, seq, uint32(len(tx.muts)))); err != nil {
		return err
	}
	db.fireHook("beforeCommitSync")
	if err := db.wal.flushAndSync(); err != nil {
		return err
	}

	// 3) Publish the new immutable state only after durability.
	ns := applyMutations(base, seq, tx.muts)
	db.state.Store(ns)
	db.manifest.ActiveSeq = seq

	// 4) Housekeeping; failures here never invalidate committed data.
	if err := db.rotateWALIfNeeded(); err != nil {
		return err
	}
	db.maybeAutoCompact()
	return nil
}

func (db *DB) rotateWALIfNeeded() error {
	size, err := db.wal.size()
	if err != nil {
		return err
	}
	if size < db.opt.MaxWALBytes {
		return nil
	}
	return db.rotateWALLocked()
}

// rotateWALLocked seals the active WAL (rename to a fresh segment id), opens
// a replacement WAL under the next id, and persists the new manifest. Caller
// must hold commitMu.
func (db *DB) rotateWALLocked() error {
	oldName := db.walName
	oldWAL := db.wal
	if err := oldWAL.close(); err != nil {
		return err
	}
	db.fireHook("afterWALClose")

	// Two distinct ids: one for the sealed segment, one for the new active
	// WAL, so the two physical files never share a name.
	sealedID := db.manifest.NextID
	walID := sealedID + 1
	sealedName := dataFileName(sealedID)
	walName := dataFileName(walID)
	if err := os.Rename(filepath.Join(db.dir, oldName), filepath.Join(db.dir, sealedName)); err != nil {
		return err
	}
	if err := syncDir(db.dir); err != nil {
		return err
	}
	db.fireHook("afterWALRename")

	nw, err := openWALWriter(filepath.Join(db.dir, walName), !db.opt.NoSync)
	if err != nil {
		return err
	}
	db.wal = nw
	db.walName = walName
	db.walID = walID
	db.manifest.NextID = walID + 1
	// The manifest's last entry was the previous active WAL. It has become the
	// sealed segment on disk, so replace that slot with the sealed name and
	// append the new active WAL; the list stays in replay order.
	files := make([]string, 0, len(db.manifest.Files)+1)
	files = append(files, db.manifest.Files[:len(db.manifest.Files)-1]...)
	files = append(files, sealedName, walName)
	db.manifest.Files = files
	if err := writeManifest(db.dir, db.manifest); err != nil {
		return err
	}
	db.fireHook("afterRotateManifest")
	return nil
}

// maybeAutoCompact triggers one background compaction when enough sealed data
// exists. It never blocks the writer beyond the short rotation check.
func (db *DB) maybeAutoCompact() {
	if !db.opt.AutoCompact || db.compacting.Load() {
		return
	}
	var sealed int64
	for i, f := range db.manifest.Files {
		if i == len(db.manifest.Files)-1 {
			continue // active WAL
		}
		if fi, err := os.Stat(filepath.Join(db.dir, f)); err == nil {
			sealed += fi.Size()
		}
	}
	if sealed < db.opt.CompactMinBytes {
		return
	}
	go func() { _ = db.Compact() }()
}

// Compact rewrites all live data into a single baseline segment, swaps the
// manifest atomically, waits for pre-compaction readers to leave, and deletes
// the superseded files. Concurrent writes continue into a fresh WAL; long
// range traversals keep their in-memory snapshot and are never interrupted.
func (db *DB) Compact() error {
	db.closeMu.Lock()
	defer db.closeMu.Unlock()
	if db.isClosed() {
		return ErrClosed
	}
	if !db.compacting.CompareAndSwap(false, true) {
		return nil // another compaction is running
	}
	defer db.compacting.Store(false)

	db.commitMu.Lock()
	if db.isClosed() {
		db.commitMu.Unlock()
		return ErrClosed
	}
	snapshot := db.state.Load()
	oldFiles := append([]string(nil), db.manifest.Files...)
	oldSeq := snapshot.seq

	// Rotate first: the baseline goes to a sealed segment; new commits land
	// in a separate active WAL and are replayed after the baseline on restart.
	if err := db.rotateWALLocked(); err != nil {
		db.commitMu.Unlock()
		return err
	}
	// Reserve the baseline id in the same critical section as the rotation so
	// a later rotation (which allocates from NextID) can never reuse it.
	baseID := db.manifest.NextID
	baseName := dataFileName(baseID)
	db.manifest.NextID = baseID + 1
	db.commitMu.Unlock()

	db.fireHook("compactionStart")

	// Background phase: no commit lock held; foreground writes proceed.
	tmpPath := filepath.Join(db.dir, baseName+".tmp")
	finalPath := filepath.Join(db.dir, baseName)
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	bw := newFrameFileWriter(f)
	if err := bw.writeFrame(frameCheckpoint, appendUvarint(nil, oldSeq)); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := dumpSnapshot(bw, snapshot); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	db.fireHook("afterBaselineWrite")
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := os.Rename(tmpPath, finalPath); err != nil {
		_ = os.Remove(tmpPath)
		return err
	}
	if err := syncDir(db.dir); err != nil {
		return err
	}
	db.fireHook("afterBaselineRename")

	// Metadata swap. Foreground writes may have rotated the WAL while we were
	// dumping the baseline, so recompute the live file set under the commit
	// lock rather than assuming newActive is still the only surviving log.
	// Everything currently in the manifest that was NOT part of the
	// pre-compaction set holds transactions newer than the baseline and must
	// be kept (replayed after it on restart).
	db.commitMu.Lock()
	oldSet := make(map[string]struct{}, len(oldFiles))
	for _, name := range oldFiles {
		oldSet[name] = struct{}{}
	}
	files := []string{baseName}
	var keptLogs []string
	for _, name := range db.manifest.Files {
		if _, isOld := oldSet[name]; isOld {
			continue
		}
		files = append(files, name)
		keptLogs = append(keptLogs, name)
	}
	newManifest := &manifest{
		Files:     files,
		ActiveSeq: db.manifest.ActiveSeq,
		NextID:    db.manifest.NextID,
	}
	if err := writeManifest(db.dir, newManifest); err != nil {
		db.commitMu.Unlock()
		return err
	}
	db.manifest = newManifest
	db.commitMu.Unlock()
	db.fireHook("afterCompactManifest")

	// Old files are unreachable to new snapshots. Wait for every reader that
	// could still observe the pre-compaction state, then reclaim disk space.
	db.wm.waitDrained(oldSeq)
	keep := make(map[string]struct{}, len(keptLogs)+1)
	keep[baseName] = struct{}{}
	for _, name := range keptLogs {
		keep[name] = struct{}{}
	}
	for _, name := range oldFiles {
		if _, retained := keep[name]; retained {
			continue
		}
		if err := os.Remove(filepath.Join(db.dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if err := syncDir(db.dir); err != nil {
		return err
	}
	db.compN.Add(1)
	return nil
}

// frameFileWriter is a minimal frame sink for segment dumping.
type frameFileWriter struct{ f *os.File }

func newFrameFileWriter(f *os.File) *frameFileWriter { return &frameFileWriter{f: f} }

func (w *frameFileWriter) writeFrame(typ byte, payload []byte) error {
	hdr := make([]byte, frameHeaderSize)
	binary.LittleEndian.PutUint32(hdr[0:4], uint32(len(payload)))
	binary.LittleEndian.PutUint32(hdr[4:8], crc32.Checksum(payload, crcTable))
	hdr[8] = typ
	if err := writeAll(w.f, hdr); err != nil {
		return err
	}
	if len(payload) > 0 {
		return writeAll(w.f, payload)
	}
	return nil
}

func writeAll(f *os.File, bufs ...[]byte) error {
	for _, b := range bufs {
		if _, err := f.Write(b); err != nil {
			return err
		}
	}
	return nil
}

// Close flushes and closes the database, releasing the WAL handle.
func (db *DB) Close() error {
	db.closeMu.Lock()
	defer db.closeMu.Unlock()
	if !db.closed.CompareAndSwap(false, true) {
		return nil
	}
	db.commitMu.Lock()
	defer db.commitMu.Unlock()
	if db.wal != nil {
		if err := db.wal.flushAndSync(); err != nil {
			_ = db.wal.close()
			return err
		}
		return db.wal.close()
	}
	return nil
}

// Stats returns operational counters.
func (db *DB) Stats() Stats {
	s := db.state.Load()
	db.commitMu.Lock()
	st := Stats{
		Seq:           s.seq,
		Docs:          s.docs,
		Files:         len(db.manifest.Files),
		Compactions:   db.compN.Load(),
		ActiveReaders: db.wm.count(),
	}
	for i, f := range db.manifest.Files {
		fi, err := os.Stat(filepath.Join(db.dir, f))
		if err != nil {
			continue
		}
		if i == len(db.manifest.Files)-1 {
			st.ActiveWALBytes = fi.Size()
		} else {
			st.SealedBytes += fi.Size()
		}
	}
	db.commitMu.Unlock()
	return st
}

func dataFileName(id uint64) string { return fmt.Sprintf("%016d.log", id) }
