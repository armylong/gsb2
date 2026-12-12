package batchdb

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

// DB is one local batch database. It is safe for concurrent use: any number
// of writers and readers may run at once, and readers never block writers.
//
// Readers are MVCC snapshots identified by a sequence number. They do not pin
// whole table files, so maintenance can rewrite and delete files while old
// reports are open; compaction instead retains every version that an open
// snapshot can still reach. An aborted compaction leaves the current version
// untouched, so an open report never loses samples.
type DB struct {
	dir  string
	opts Options
	lock *os.File

	mu     sync.Mutex
	cond   *sync.Cond
	closed bool
	failed error

	ver       *version
	mem       *memTable
	imm       []*memTable
	nextBase  uint64
	fileNo    uint64
	wal       *wal
	walName   string
	snapBase  map[uint64]int // open snapshots by base sequence
	snapEpoch uint64         // bumped whenever snapBase changes
	flushes   uint64
	comps     uint64

	// published is the newest base sequence that is signed for (durable).
	published atomic.Uint64

	cache *blockCache

	maint  sync.Mutex // serialises flush and compaction
	notify chan struct{}
	stop   chan struct{}
	bg     sync.WaitGroup
}

// version is an immutable set of table levels. The DB owns the current
// version; readers pin individual tables for the duration of one read, which
// is why a file can be deleted as soon as it leaves the current version and
// no read still touches it.
type version struct {
	levels [][]*table
}

func (v *version) tables() []*table {
	var out []*table
	for _, ts := range v.levels {
		out = append(out, ts...)
	}
	return out
}

func (v *version) clone() *version {
	nv := &version{levels: make([][]*table, len(v.levels))}
	for i := range v.levels {
		nv.levels[i] = append([]*table(nil), v.levels[i]...)
	}
	return nv
}

func (v *version) sizeOf(level int) int64 {
	var n int64
	for _, t := range v.levels[level] {
		n += t.size
	}
	return n
}

// Open opens or creates the database in dir and recovers it.
//
// Recovery replays every WAL segment still present into one memtable. Replay
// is deterministic and only applies whole CRC-verified frames, so interrupting
// recovery and starting it again yields exactly the same state. A torn final
// frame is truncated away and its write batch is treated as never signed for.
func Open(dir string, opts Options) (*DB, error) {
	opts = opts.withDefaults()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	lock, err := acquireDirLock(dir)
	if err != nil {
		return nil, err
	}
	db := &DB{
		dir:      dir,
		opts:     opts,
		lock:     lock,
		snapBase: make(map[uint64]int),
		cache:    newBlockCache(int64(opts.BlockCacheBytes)),
		notify:   make(chan struct{}, 1),
		stop:     make(chan struct{}),
	}
	db.cond = sync.NewCond(&db.mu)
	if err := db.recover(); err != nil {
		db.closeAllTables()
		lock.Close()
		return nil, err
	}
	db.bg.Add(1)
	go db.background()
	db.kick()
	return db, nil
}

func acquireDirLock(dir string) (*os.File, error) {
	f, err := os.OpenFile(filepath.Join(dir, "LOCK"), os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, fmt.Errorf("batchdb: database %s is locked by another process: %w", dir, err)
	}
	return f, nil
}

func (db *DB) recover() error {
	m, err := loadManifest(db.dir)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		m = &manifest{FormatVersion: 1, NextFile: 1}
		if err := saveManifest(db.dir, m); err != nil {
			return err
		}
	}

	levels := make([][]*table, 0, 4)
	maxFile := m.NextFile
	published := m.LastBase
	for _, rec := range m.Tables {
		if rec.Level < 0 || rec.Level > 10 {
			return ErrCorrupt
		}
		for len(levels) <= rec.Level {
			levels = append(levels, nil)
		}
		t, err := openTable(filepath.Join(db.dir, rec.Name), db.cache)
		if err != nil {
			return fmt.Errorf("open table %s: %w", rec.Name, err)
		}
		t.minSeq, t.maxSeq = rec.Oldest, rec.Newest
		t.refs = 1 // owned by the current version
		levels[rec.Level] = append(levels[rec.Level], t)
		if n, err := strconv.ParseUint(strings.TrimSuffix(rec.Name, ".sst"), 10, 64); err == nil && n >= maxFile {
			maxFile = n + 1
		}
	}
	// Level 0 tables are listed oldest first; readers need newest first.
	if len(levels) > 0 {
		for i, j := 0, len(levels[0])-1; i < j; i, j = i+1, j-1 {
			levels[0][i], levels[0][j] = levels[0][j], levels[0][i]
		}
	}
	db.ver = &version{levels: levels}
	db.fileNo = maxFile

	// Remove files renamed into place just before a crash but never recorded
	// in the manifest. Their data is still in the WAL, so nothing is lost.
	db.removeOrphanTables(m)

	segments, err := filepath.Glob(filepath.Join(db.dir, "wal-*.log"))
	if err != nil {
		return err
	}
	sort.Strings(segments)
	var replay *memTable
	replayed := make([]string, 0, len(segments))
	for _, seg := range segments {
		var any bool
		err := readWALFrames(seg, func(payload []byte) error {
			base, ops, derr := decodeWB(payload)
			if derr != nil {
				return nil
			}
			if replay == nil {
				replay = newMemTable()
			}
			any = true
			applyToMem(replay, base, ops)
			if base > published {
				published = base
			}
			return nil
		})
		if err != nil {
			return err
		}
		if any {
			replayed = append(replayed, seg)
		}
	}
	if replay != nil {
		replay.walNames = replayed
		db.imm = append(db.imm, replay)
	}
	db.nextBase = published + 1
	db.published.Store(published)

	db.walName = walName(db.dir, db.nextBase)
	if err := db.openActiveWALLocked(); err != nil {
		return err
	}
	if err := syncDir(db.dir); err != nil {
		return err
	}
	db.mem = newMemTable()
	return nil
}

func (db *DB) openActiveWALLocked() error {
	w, err := openWAL(db.walName)
	if err != nil {
		return err
	}
	w.durableBase.Store(db.published.Load())
	db.wal = w
	return nil
}

// observeDurable advances the signed-for watermark monotonically.
func (db *DB) observeDurable(base uint64) {
	for {
		old := db.published.Load()
		if base <= old || db.published.CompareAndSwap(old, base) {
			return
		}
	}
}

func walName(dir string, base uint64) string {
	return filepath.Join(dir, fmt.Sprintf("wal-%020d.log", base))
}

func (db *DB) removeOrphanTables(m *manifest) {
	known := make(map[string]bool, len(m.Tables))
	for _, rec := range m.Tables {
		known[rec.Name] = true
	}
	entries, err := os.ReadDir(db.dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, "tmp-") || strings.HasSuffix(name, ".tmp") ||
			(strings.HasSuffix(name, ".sst") && !known[name]) {
			os.Remove(filepath.Join(db.dir, name))
		}
	}
}

func applyToMem(m *memTable, base uint64, ops []encodedOp) {
	for i := range ops {
		op := &ops[i]
		var key []byte
		if op.kind == KindBatch {
			key = makeBatchKey(nil, op.batch)
		} else {
			key = makeSampleKey(nil, op.batch, op.no)
		}
		seq := joinSeq(base, uint32(i))
		value := encodeValue(nil, op.kind, op.weight, time.Unix(0, op.atNs).UTC())
		m.insert(key, seq, value)
	}
}

// ---- write path ----

// WriteBatch accumulates operations that become visible atomically and are
// recovered atomically. Create it with DB.NewWriteBatch.
type WriteBatch struct {
	db  *DB
	ops []encodedOp
	now time.Time
	err error
}

// NewWriteBatch returns an empty batch.
func (db *DB) NewWriteBatch() *WriteBatch {
	return &WriteBatch{db: db, now: time.Now().UTC()}
}

// CreateBatch writes a batch header. Writing a header again replaces the
// creation time.
func (w *WriteBatch) CreateBatch(id BatchID) *WriteBatch {
	return w.CreateBatchAt(id, time.Time{})
}

// CreateBatchAt is CreateBatch with an explicit creation time.
func (w *WriteBatch) CreateBatchAt(id BatchID, at time.Time) *WriteBatch {
	w.add(encodedOp{kind: KindBatch, batch: id, atNs: w.timeOf(at).UnixNano()})
	return w
}

// PutOriginal records a first weighing.
func (w *WriteBatch) PutOriginal(id BatchID, no SampleNo, grams float64) *WriteBatch {
	return w.PutOriginalAt(id, no, grams, time.Time{})
}

// PutOriginalAt is PutOriginal with an explicit weighing time.
func (w *WriteBatch) PutOriginalAt(id BatchID, no SampleNo, grams float64, at time.Time) *WriteBatch {
	w.add(encodedOp{kind: KindOriginal, batch: id, no: no, weight: grams, atNs: w.timeOf(at).UnixNano()})
	return w
}

// Correct records a re-weighing (补称) of a sample.
func (w *WriteBatch) Correct(id BatchID, no SampleNo, grams float64) *WriteBatch {
	return w.CorrectAt(id, no, grams, time.Time{})
}

// CorrectAt is Correct with an explicit weighing time.
func (w *WriteBatch) CorrectAt(id BatchID, no SampleNo, grams float64, at time.Time) *WriteBatch {
	w.add(encodedOp{kind: KindCorrected, batch: id, no: no, weight: grams, atNs: w.timeOf(at).UnixNano()})
	return w
}

// Void retires a sample without a replacement weighing.
func (w *WriteBatch) Void(id BatchID, no SampleNo) *WriteBatch {
	return w.VoidAt(id, no, time.Time{})
}

// VoidAt is Void with an explicit event time.
func (w *WriteBatch) VoidAt(id BatchID, no SampleNo, at time.Time) *WriteBatch {
	w.add(encodedOp{kind: KindVoided, batch: id, no: no, atNs: w.timeOf(at).UnixNano()})
	return w
}

func (w *WriteBatch) timeOf(at time.Time) time.Time {
	if at.IsZero() {
		return w.now
	}
	return at.UTC()
}

func (w *WriteBatch) add(op encodedOp) {
	if w.err != nil {
		return
	}
	if len(w.ops) >= maxOps {
		w.err = ErrBatchTooBig
		return
	}
	w.ops = append(w.ops, op)
}

// Len reports the number of operations accumulated.
func (w *WriteBatch) Len() int { return len(w.ops) }

// Receipt acknowledges one write batch. Wait blocks until the batch is signed
// for (签收), i.e. its WAL frame has been fsynced, then returns nil.
type Receipt struct {
	db   *DB
	wal  *wal
	base uint64
	end  int64
	err  error
}

// Seq returns the base commit sequence of the batch. Larger sequences are
// newer; two corrections of the same sample resolve to the larger sequence.
func (r *Receipt) Seq() uint64 { return r.base }

// Wait blocks until the write batch is durable. Only after Wait succeeds is
// the batch signed for. If the store fails, Wait returns the failure and the
// batch must be treated as not signed for.
func (r *Receipt) Wait() error {
	if r.err != nil {
		return r.err
	}
	if err := r.wal.syncTo(r.end); err != nil {
		return err
	}
	// The batch is durable and was applied to the memtable before Commit
	// returned this receipt, so it is now safe to make it visible. Advancing
	// under the database lock rules out a snapshot that sees the sequence
	// watermark before it can see the batch itself.
	r.db.mu.Lock()
	if r.db.failed == nil {
		r.db.observeDurable(r.base)
	}
	r.db.mu.Unlock()
	return nil
}

// Commit appends the write batch to the WAL and makes it visible to snapshots
// opened after it becomes durable. It does not wait for the fsync; call
// Receipt.Wait to be signed for.
//
// Commits are ordered by WAL append order, which is the total order readers
// and conflicting corrections resolve by: of two corrections of one sample,
// the one signed for later has the larger sequence and wins.
func (w *WriteBatch) Commit() *Receipt {
	if w.err != nil {
		return &Receipt{err: w.err}
	}
	if len(w.ops) == 0 {
		return &Receipt{err: ErrEmptyBatch}
	}
	db := w.db
	db.mu.Lock()
	if db.closed {
		db.mu.Unlock()
		return &Receipt{err: ErrClosed}
	}
	if db.failed != nil {
		err := db.failed
		db.mu.Unlock()
		return &Receipt{err: err}
	}
	base := db.nextBase
	payload := encodeWB(base, w.ops)
	if len(payload) > maxFrameSize {
		db.mu.Unlock()
		return &Receipt{err: ErrBatchTooBig}
	}
	activeWAL := db.wal
	end, err := activeWAL.append(payload, base)
	if err != nil {
		db.failed = err
		db.mu.Unlock()
		return &Receipt{err: err}
	}
	// The memtable receives the batch immediately, but visibility is gated by
	// the published watermark, so a reader cannot see an unsigned batch.
	applyToMem(db.mem, base, w.ops)
	db.nextBase++
	if db.mem.approxBytes() >= int64(db.opts.MemtableBytes) {
		if ferr := db.freezeLocked(); ferr != nil {
			db.failed = ferr
		}
	}
	db.mu.Unlock()
	db.kick()
	// w is the segment the frame was written to, even if the commit above
	// rotated the log; durability of this frame is w's responsibility.
	return &Receipt{db: db, wal: activeWAL, base: base, end: end}
}

func (db *DB) fail(err error) {
	db.mu.Lock()
	if db.failed == nil {
		db.failed = err
	}
	db.mu.Unlock()
}

// ---- memtable freeze ----

// freezeLocked replaces the active memtable, rotating the WAL so each frozen
// memtable owns exactly the segment written for it. The caller holds db.mu.
// The old segment is synced first so everything it holds is durable and its
// sequences are covered by the published watermark.
func (db *DB) freezeLocked() error {
	if db.mem.ops == 0 {
		return nil
	}
	oldWAL := db.wal
	oldName := db.walName
	if err := oldWAL.syncAll(); err != nil {
		return err
	}
	db.observeDurable(db.nextBase - 1)
	oldWAL.close()

	db.mem.walNames = []string{oldName}
	db.imm = append(db.imm, db.mem)
	db.mem = newMemTable()

	db.walName = walName(db.dir, db.nextBase)
	return db.openActiveWALLocked()
}

// ---- background worker ----

func (db *DB) kick() {
	select {
	case db.notify <- struct{}{}:
	default:
	}
}

func (db *DB) background() {
	defer db.bg.Done()
	for {
		select {
		case <-db.stop:
			return
		case <-db.notify:
		}
		for {
			did, err := db.maintainOnce()
			if err != nil {
				if errors.Is(err, ErrClosed) {
					return
				}
				db.fail(err)
				return
			}
			if !did {
				break
			}
		}
	}
}

func (db *DB) maintainOnce() (bool, error) {
	db.maint.Lock()
	defer db.maint.Unlock()

	if err := db.flushOne(); err == nil {
		return true, nil
	} else if !errors.Is(err, errNothingToDo) {
		return false, err
	}
	if db.opts.DisableBackgroundCompaction {
		return false, nil
	}
	return db.compactOne(context.Background())
}

var errNothingToDo = errors.New("nothing to do")

// Flush writes every in-memory table to disk and returns when done.
func (db *DB) Flush() error {
	db.maint.Lock()
	defer db.maint.Unlock()
	db.mu.Lock()
	if db.closed {
		db.mu.Unlock()
		return ErrClosed
	}
	if db.failed != nil {
		err := db.failed
		db.mu.Unlock()
		return err
	}
	err := db.freezeLocked()
	db.mu.Unlock()
	if err != nil {
		db.fail(err)
		return err
	}
	for {
		ferr := db.flushOne()
		if errors.Is(ferr, errNothingToDo) {
			return nil
		}
		if ferr != nil {
			db.fail(ferr)
			return ferr
		}
	}
}

// flushOne flushes the oldest immutable memtable into a new level-0 table.
func (db *DB) flushOne() error {
	db.mu.Lock()
	if db.closed {
		db.mu.Unlock()
		return ErrClosed
	}
	if len(db.imm) == 0 {
		db.mu.Unlock()
		return errNothingToDo
	}
	imm := db.imm[0]
	db.mu.Unlock()

	tmp := tempTableName(db.dir)
	_, minSeq, maxSeq, err := db.writeMemtable(tmp, imm)
	if err != nil {
		os.Remove(tmp)
		return err
	}
	db.mu.Lock()
	if db.closed {
		db.mu.Unlock()
		os.Remove(tmp)
		return ErrClosed
	}
	t, err := db.promoteLocked(tmp, minSeq, maxSeq)
	if err != nil {
		db.mu.Unlock()
		os.Remove(tmp)
		return err
	}
	if len(db.ver.levels) == 0 {
		db.ver.levels = append(db.ver.levels, nil)
	}
	nv := db.ver.clone()
	nv.levels[0] = append([]*table{t}, nv.levels[0]...)
	if err := db.installLocked(nv); err != nil {
		db.mu.Unlock()
		os.Remove(t.path)
		return err
	}
	db.imm = db.imm[1:]
	db.flushes++
	for _, seg := range imm.walNames {
		os.Remove(seg)
	}
	db.mu.Unlock()
	return nil
}

// promoteLocked renames a finished table file into place and opens it. The
// caller holds db.mu.
func (db *DB) promoteLocked(tmp string, minSeq, maxSeq uint64) (*table, error) {
	name := fmt.Sprintf("%06d.sst", db.fileNo)
	db.fileNo++
	final := filepath.Join(db.dir, name)
	if err := os.Rename(tmp, final); err != nil {
		return nil, err
	}
	if err := syncDir(db.dir); err != nil {
		os.Remove(final)
		return nil, err
	}
	t, err := openTable(final, db.cache)
	if err != nil {
		os.Remove(final)
		return nil, err
	}
	t.minSeq, t.maxSeq = minSeq, maxSeq
	return t, nil
}

func (db *DB) writeMemtable(path string, m *memTable) (entries, minSeq, maxSeq uint64, err error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return 0, 0, 0, err
	}
	tw := newTableWriter(f, db.opts.BlockBytes)
	minSeq, maxSeq = ^uint64(0), 0
	it := m.iter()
	for it.First(); it.Valid(); it.Next() {
		seq := seqOf(it.Key())
		if seq < minSeq {
			minSeq = seq
		}
		if seq > maxSeq {
			maxSeq = seq
		}
		if err := tw.add(it.Key(), it.Value()); err != nil {
			f.Close()
			os.Remove(path)
			return 0, 0, 0, err
		}
	}
	_, entries, err = tw.finish()
	if err != nil {
		os.Remove(path)
		return 0, 0, 0, err
	}
	if minSeq == ^uint64(0) {
		minSeq, maxSeq = 0, 0
	}
	return entries, minSeq, maxSeq, nil
}

// installLocked makes nv the current version after persisting it to the
// manifest, then releases the tables that left it. A table is deleted when it
// is no longer in the current version and no read still pins it. If the
// manifest cannot be written the old version stays current and nothing is
// released, so the caller can drop its new files. The caller holds db.mu.
func (db *DB) installLocked(nv *version) error {
	old := db.ver
	oldSet := tableSet(old)
	// refs counts the current version plus in-flight reads. Only tables that
	// are genuinely new to the version take an ownership reference; tables
	// shared with the old version already hold theirs.
	var added []*table
	for _, t := range nv.tables() {
		if !oldSet[t] {
			t.refs++
			added = append(added, t)
		}
	}
	if err := db.saveManifestLocked(nv); err != nil {
		for _, t := range added {
			t.refs--
		}
		return err
	}
	db.ver = nv
	newSet := tableSet(nv)
	for _, t := range old.tables() {
		if newSet[t] {
			continue
		}
		t.refs--
		if t.refs == 0 {
			db.destroyTableLocked(t)
		} else {
			// A read still holds it; unlink when that read finishes.
			t.obsolete = true
		}
	}
	return nil
}

func tableSet(v *version) map[*table]bool {
	m := make(map[*table]bool, len(v.tables()))
	for _, t := range v.tables() {
		m[t] = true
	}
	return m
}

func (db *DB) destroyTableLocked(t *table) {
	t.file.Close()
	os.Remove(t.path)
}

func (db *DB) saveManifestLocked(v *version) error {
	m := &manifest{FormatVersion: 1, NextFile: db.fileNo, LastBase: db.nextBase - 1}
	for level, tables := range v.levels {
		for _, t := range tables {
			m.Tables = append(m.Tables, tableRecord{
				Name:    filepath.Base(t.path),
				Size:    t.size,
				Entries: t.entries,
				Level:   level,
				Oldest:  t.minSeq,
				Newest:  t.maxSeq,
			})
		}
	}
	return saveManifest(db.dir, m)
}

func (db *DB) closeAllTables() {
	for _, t := range db.ver.tables() {
		t.file.Close()
	}
}

// Close flushes in-memory data to disk and closes the database. It is safe to
// call more than once.
func (db *DB) Close() error {
	db.mu.Lock()
	if db.closed {
		db.mu.Unlock()
		return nil
	}
	db.closed = true
	db.mu.Unlock()

	close(db.stop)
	db.bg.Wait()

	var err error
	db.maint.Lock()
	db.mu.Lock()
	db.closed = false
	freezeErr := db.freezeLocked()
	w := db.wal
	db.mu.Unlock()
	if freezeErr != nil {
		err = freezeErr
	} else {
		for {
			ferr := db.flushOne()
			if errors.Is(ferr, errNothingToDo) {
				break
			}
			if ferr != nil {
				err = ferr
				break
			}
		}
	}
	db.mu.Lock()
	db.closed = true
	db.mu.Unlock()
	db.maint.Unlock()

	if w != nil {
		if serr := w.syncAll(); serr != nil && err == nil {
			err = serr
		}
		if cerr := w.close(); cerr != nil && err == nil {
			err = cerr
		}
	}
	db.closeAllTables()
	if db.lock != nil {
		db.lock.Close()
	}
	return err
}

// Stats returns a point-in-time view of the store.
func (db *DB) Stats() Stats {
	db.mu.Lock()
	defer db.mu.Unlock()
	hits, misses, cacheBytes := db.cache.stats()
	st := Stats{
		VisibleSeq:      db.published.Load(),
		NumTables:       len(db.ver.tables()),
		NumSnapshots:    len(db.snapBase),
		MemtableBytes:   db.mem.approxBytes(),
		LiveBytes:       versionBytes(db.ver),
		BlockCacheBytes: int64(cacheBytes),
		BlockCacheHits:  hits,
		BlockCacheMiss:  misses,
		Flushes:         db.flushes,
		Compactions:     db.comps,
	}
	for _, m := range db.imm {
		st.MemtableBytes += m.approxBytes()
	}
	if db.wal != nil {
		st.WALBytes = db.wal.sizeBytes()
	}
	for _, m := range db.imm {
		for _, seg := range m.walNames {
			if fi, err := os.Stat(seg); err == nil {
				st.WALBytes += fi.Size()
			}
		}
	}
	entries, _ := os.ReadDir(db.dir)
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		if fi, err := e.Info(); err == nil {
			st.DiskBytes += fi.Size()
		}
	}
	// A table is obsolete when it left the current version but is pinned by an
	// open snapshot; DiskBytes counts it until the snapshot closes.
	live := make(map[string]bool)
	for _, t := range db.ver.tables() {
		live[filepath.Base(t.path)] = true
	}
	for _, e := range entries {
		name := e.Name()
		if !strings.HasSuffix(name, ".sst") || live[name] {
			continue
		}
		if fi, err := e.Info(); err == nil {
			st.ObsoleteBytes += fi.Size()
		}
	}
	return st
}

func versionBytes(v *version) int64 {
	var n int64
	for _, t := range v.tables() {
		n += t.size
	}
	return n
}
