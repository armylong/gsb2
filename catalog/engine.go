package catalog

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
)

// ErrClosed is returned once the engine is closed.
var ErrClosed = errors.New("catalog: engine is closed")

// ErrVersionRetired is returned when a cursor names a version that is no
// longer retained, or when a held Version pointer outlives its generation file.
// Callers restart the listing against the current version rather than silently
// reading a newer state.
var ErrVersionRetired = errors.New("catalog: version is no longer retained")

// Options configures an Engine.
type Options struct {
	// MemoryBudgetBytes caps resident page bytes. Zero means 96 MiB.
	MemoryBudgetBytes int64
	// MaxReadVersions is how many historical read versions stay addressable.
	// Zero means 20.
	MaxReadVersions int
	// DisableFsync removes durability barriers (benchmarks only). It does not
	// affect atomic visibility of a commit.
	DisableFsync bool
	// CrashHook is called at commit milestones. A non-nil error aborts the
	// commit there, which tests use to simulate a crash at a precise point.
	CrashHook func(stage string) error
	// CompactThreshold is the reclaimable-page count that triggers an
	// automatic compaction after a commit. Zero derives a threshold from the
	// live page count.
	CompactThreshold uint64
}

// Commit milestones handed to CrashHook.
const (
	// StagePagesync fires after new pages reached the file but before the
	// superblock that publishes them.
	StagePagesync = "pages-synced"
	// StageSuper fires after the new superblock bytes were written but before
	// the in-memory view switched.
	StageSuper = "super-written"
	// StagePublished fires after the commit became visible and durable.
	StagePublished = "published"
)

// superRecord is the decoded form of one superblock slot.
//
// Layout:
//
//	[0:8]   magic
//	[8:12]  format version
//	[16:24] seq
//	[24:32] root page id (0 means empty)
//	[32:40] next page id (allocator mark)
//	[40:48] live page count
//	[48:56] live record count
//	[56:64] live batch count
//	[64:72] logical operation counter
//	[72:80] generation
//
// and a CRC32C of the slot in its last four bytes.
type superRecord struct {
	seq      uint64
	root     uint64
	nextPage uint64
	pages    uint64
	records  uint64
	batches  uint64
	opID     uint64
	gen      uint64
}

func superChecksum(raw []byte) uint32 {
	h := crc32.New(crcTable)
	_, _ = h.Write(raw[:PageSize-4])
	return h.Sum32()
}

func encodeSuper(s superRecord) []byte {
	raw := make([]byte, PageSize)
	copy(raw[0:8], superMagic)
	binary.LittleEndian.PutUint32(raw[8:12], formatVersion)
	binary.LittleEndian.PutUint64(raw[16:24], s.seq)
	binary.LittleEndian.PutUint64(raw[24:32], s.root)
	binary.LittleEndian.PutUint64(raw[32:40], s.nextPage)
	binary.LittleEndian.PutUint64(raw[40:48], s.pages)
	binary.LittleEndian.PutUint64(raw[48:56], s.records)
	binary.LittleEndian.PutUint64(raw[56:64], s.batches)
	binary.LittleEndian.PutUint64(raw[64:72], s.opID)
	binary.LittleEndian.PutUint64(raw[72:80], s.gen)
	binary.LittleEndian.PutUint32(raw[PageSize-4:], superChecksum(raw))
	return raw
}

func decodeSuper(raw []byte) (superRecord, bool) {
	if len(raw) != PageSize || string(raw[0:8]) != superMagic {
		return superRecord{}, false
	}
	if binary.LittleEndian.Uint32(raw[8:12]) != formatVersion {
		return superRecord{}, false
	}
	if got, want := binary.LittleEndian.Uint32(raw[PageSize-4:]), superChecksum(raw); got != want {
		return superRecord{}, false
	}
	return superRecord{
		seq:      binary.LittleEndian.Uint64(raw[16:24]),
		root:     binary.LittleEndian.Uint64(raw[24:32]),
		nextPage: binary.LittleEndian.Uint64(raw[32:40]),
		pages:    binary.LittleEndian.Uint64(raw[40:48]),
		records:  binary.LittleEndian.Uint64(raw[48:56]),
		batches:  binary.LittleEndian.Uint64(raw[56:64]),
		opID:     binary.LittleEndian.Uint64(raw[64:72]),
		gen:      binary.LittleEndian.Uint64(raw[72:80]),
	}, true
}

// fileRef is an open generation file shared by the engine and any number of
// retained versions.
type fileRef struct {
	f    *os.File
	gen  uint64
	refs atomic.Int64
}

func (fr *fileRef) acquire() bool {
	for {
		n := fr.refs.Load()
		if n <= 0 {
			return false
		}
		if fr.refs.CompareAndSwap(n, n+1) {
			return true
		}
	}
}

func (fr *fileRef) release() int64 { return fr.refs.Add(-1) }

// Version is an immutable read snapshot pinned to a generation file.
type Version struct {
	e    *Engine
	seq  uint64
	root uint64
	gen  uint64
	file *fileRef
}

// Seq returns the commit sequence of this version.
func (v *Version) Seq() uint64 { return v.seq }

// Root returns the root page id (diagnostics).
func (v *Version) Root() uint64 { return v.root }

// Generation returns the data file generation this version reads.
func (v *Version) Generation() uint64 { return v.gen }

// Engine is an offline, single-writer, multi-reader batch catalog.
type Engine struct {
	dir  string
	lock *os.File

	wmu sync.Mutex // writes, publication, compaction
	rmu sync.Mutex // version list

	fmu   sync.Mutex
	files map[uint64]*fileRef // generation -> file; only gens referenced remain

	cache *pageCache
	hook  func(string) error

	maxVers   int
	noSync    bool
	compactAt uint64

	cur      superRecord
	supSlot  int
	versions []*Version

	closed      atomic.Bool
	activeGen   atomic.Uint64
	compactions atomic.Uint64
}

func filePath(dir string, gen uint64) string {
	return filepath.Join(dir, fmt.Sprintf("%s%d%s", filePrefix, gen, fileSuffix))
}

// Open opens or creates a store rooted at dir.
func Open(dir string, opts Options) (*Engine, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	lf, err := os.OpenFile(filepath.Join(dir, lockName), os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lf.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lf.Close()
		return nil, fmt.Errorf("catalog: %s is already open by another writer", dir)
	}

	e := &Engine{
		dir:       dir,
		lock:      lf,
		files:     make(map[uint64]*fileRef),
		maxVers:   opts.MaxReadVersions,
		noSync:    opts.DisableFsync,
		hook:      opts.CrashHook,
		compactAt: opts.CompactThreshold,
	}
	if e.maxVers <= 0 {
		e.maxVers = defaultMaxVer
	}
	budget := opts.MemoryBudgetBytes
	if budget <= 0 {
		budget = defaultMemoryBudget
	}
	e.cache = newPageCache(budget)

	fr, rec, slot, err := e.discover()
	if err != nil {
		e.releaseLock()
		return nil, err
	}
	e.files[fr.gen] = fr
	e.cur = rec
	e.supSlot = slot
	e.activeGen.Store(fr.gen)
	e.rmu.Lock()
	e.installVersionLocked()
	e.rmu.Unlock()
	return e, nil
}

// discover picks the newest generation file with a valid superblock, removes
// every other generation file, and trims unreachable tail pages left by an
// interrupted commit.
func (e *Engine) discover() (*fileRef, superRecord, int, error) {
	entries, err := os.ReadDir(e.dir)
	if err != nil {
		return nil, superRecord{}, 0, err
	}
	type cand struct {
		gen  uint64
		rec  superRecord
		slot int
		path string
	}
	var cands []cand
	var stale []string
	for _, de := range entries {
		name := de.Name()
		if !strings.HasPrefix(name, filePrefix) || !strings.HasSuffix(name, fileSuffix) {
			continue
		}
		num := strings.TrimSuffix(strings.TrimPrefix(name, filePrefix), fileSuffix)
		gen, err := strconv.ParseUint(num, 10, 64)
		if err != nil {
			continue
		}
		p := filepath.Join(e.dir, name)
		rec, slot, ok, err := readSuperFromFile(p, gen)
		if err != nil {
			return nil, superRecord{}, 0, err
		}
		if !ok {
			stale = append(stale, p)
			continue
		}
		cands = append(cands, cand{gen: gen, rec: rec, slot: slot, path: p})
	}
	sort.Slice(cands, func(i, j int) bool { return cands[i].gen < cands[j].gen })
	if len(cands) == 0 {
		for _, p := range stale {
			_ = os.Remove(p)
		}
		gen := uint64(1)
		f, err := os.OpenFile(filePath(e.dir, gen), os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
		if err != nil {
			return nil, superRecord{}, 0, err
		}
		if err := f.Truncate(superSize); err != nil {
			f.Close()
			return nil, superRecord{}, 0, err
		}
		rec := superRecord{seq: 0, root: 0, nextPage: 1, gen: gen, pages: 0}
		if err := writeSuperAt(f, 0, rec); err != nil {
			f.Close()
			return nil, superRecord{}, 0, err
		}
		if !e.noSync {
			if err := f.Sync(); err != nil {
				f.Close()
				return nil, superRecord{}, 0, err
			}
			e.syncDir()
		}
		fr := &fileRef{f: f, gen: gen}
		fr.refs.Store(1)
		return fr, rec, 0, nil
	}
	chosen := cands[len(cands)-1]
	for _, c := range cands[:len(cands)-1] {
		_ = os.Remove(c.path)
	}
	for _, p := range stale {
		_ = os.Remove(p)
	}

	f, err := os.OpenFile(chosen.path, os.O_RDWR, 0o644)
	if err != nil {
		return nil, superRecord{}, 0, err
	}
	sz, err := fileSize(f)
	if err != nil {
		f.Close()
		return nil, superRecord{}, 0, err
	}
	want := superSize + int64(chosen.rec.nextPage)*PageSize
	if sz < want {
		f.Close()
		return nil, superRecord{}, 0, fmt.Errorf("catalog: %s truncated below its published size", chosen.path)
	}
	if sz > want {
		if err := f.Truncate(want); err != nil {
			f.Close()
			return nil, superRecord{}, 0, err
		}
	}
	if !e.noSync {
		if err := f.Sync(); err != nil {
			f.Close()
			return nil, superRecord{}, 0, err
		}
	}
	fr := &fileRef{f: f, gen: chosen.gen}
	fr.refs.Store(1)
	return fr, chosen.rec, chosen.slot, nil
}

func readSuperFromFile(path string, gen uint64) (superRecord, int, bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return superRecord{}, 0, false, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return superRecord{}, 0, false, err
	}
	if st.Size() < superSize {
		return superRecord{}, 0, false, nil
	}
	var best superRecord
	slot := -1
	for s := 0; s < 2; s++ {
		raw := make([]byte, PageSize)
		if _, err := f.ReadAt(raw, int64(s)*PageSize); err != nil {
			continue
		}
		rec, ok := decodeSuper(raw)
		if !ok || rec.gen != gen {
			continue
		}
		if slot < 0 || rec.seq > best.seq {
			best, slot = rec, s
		}
	}
	return best, slot, slot >= 0, nil
}

func (e *Engine) syncDir() {
	d, err := os.Open(e.dir)
	if err != nil {
		return
	}
	_ = d.Sync()
	_ = d.Close()
}

func writeSuperAt(f *os.File, slot int, rec superRecord) error {
	_, err := f.WriteAt(encodeSuper(rec), int64(slot)*PageSize)
	return err
}

// writePageAt writes a page image at its fixed file offset.
func writePageAt(f *os.File, id uint64, raw []byte) error {
	_, err := f.WriteAt(raw, superSize+int64(id)*PageSize)
	return err
}

// installVersionLocked publishes the current superblock as a version. The
// caller holds rmu (or is single-threaded during Open).
func (e *Engine) installVersionLocked() {
	if n := len(e.versions); n > 0 {
		top := e.versions[n-1]
		if top.seq == e.cur.seq && top.gen == e.cur.gen && top.root == e.cur.root {
			return
		}
	}
	fr := e.files[e.cur.gen]
	if fr == nil {
		return
	}
	v := &Version{e: e, seq: e.cur.seq, root: e.cur.root, gen: e.cur.gen, file: fr}
	fr.refs.Add(1)
	e.versions = append(e.versions, v)
	for len(e.versions) > e.maxVers {
		e.retireLocked(e.versions[0])
	}
}

func (e *Engine) retireLocked(v *Version) {
	for i, cur := range e.versions {
		if cur == v {
			e.versions = append(e.versions[:i], e.versions[i+1:]...)
			break
		}
	}
	e.releaseFileRef(v.file)
}

// releaseFileRef drops one holder of a generation file. When the last holder
// goes, the file is closed and, if it is no longer the active generation,
// deleted.
func (e *Engine) releaseFileRef(fr *fileRef) {
	if fr.release() > 0 {
		return
	}
	e.fmu.Lock()
	delete(e.files, fr.gen)
	e.fmu.Unlock()
	_ = fr.f.Close()
	// activeGen is updated before the previous generation is released, so
	// reading it here cannot mistake the live file for a stale one.
	if fr.gen != e.activeGen.Load() {
		_ = os.Remove(filePath(e.dir, fr.gen))
	}
	e.cache.dropGeneration(fr.gen)
}

// Current returns the newest committed version.
func (e *Engine) Current() *Version {
	e.rmu.Lock()
	defer e.rmu.Unlock()
	return e.versions[len(e.versions)-1]
}

// AtSeq returns the retained version with the given sequence.
func (e *Engine) AtSeq(seq uint64) (*Version, bool) {
	e.rmu.Lock()
	defer e.rmu.Unlock()
	for i := len(e.versions) - 1; i >= 0; i-- {
		if e.versions[i].seq == seq {
			return e.versions[i], true
		}
	}
	return nil, false
}

// RetainedSeqs lists retained version sequences, newest first.
func (e *Engine) RetainedSeqs() []uint64 {
	e.rmu.Lock()
	defer e.rmu.Unlock()
	out := make([]uint64, 0, len(e.versions))
	for i := len(e.versions) - 1; i >= 0; i-- {
		out = append(out, e.versions[i].seq)
	}
	return out
}

func (e *Engine) closedErr() error {
	if e.closed.Load() {
		return ErrClosed
	}
	return nil
}

// Stats reports store-level counters; useful for reproducibility checks.
func (e *Engine) Stats() Stats {
	e.wmu.Lock()
	defer e.wmu.Unlock()
	return Stats{
		Seq:         e.cur.seq,
		Pages:       e.cur.pages,
		Records:     e.cur.records,
		Batches:     e.cur.batches,
		Generation:  e.cur.gen,
		CacheBytes:  e.cache.residentBytes(),
		Compactions: e.compactions.Load(),
	}
}

// Stats is a point-in-time store summary.
type Stats struct {
	Seq         uint64
	Pages       uint64
	Records     uint64
	Batches     uint64
	Generation  uint64
	CacheBytes  int64
	Compactions uint64
}

// Close flushes and releases the store.
func (e *Engine) Close() error {
	e.wmu.Lock()
	defer e.wmu.Unlock()
	if e.closed.Load() {
		return nil
	}
	e.closed.Store(true)
	var firstErr error
	e.fmu.Lock()
	for gen, fr := range e.files {
		if !e.noSync && fr.f != nil {
			_ = fr.f.Sync()
		}
		_ = fr.f.Close()
		delete(e.files, gen)
	}
	e.fmu.Unlock()
	e.releaseLock()
	return firstErr
}

func (e *Engine) releaseLock() {
	if e.lock == nil {
		return
	}
	_ = syscall.Flock(int(e.lock.Fd()), syscall.LOCK_UN)
	_ = e.lock.Close()
	e.lock = nil
}

// ---- page reads ----

type readerSource struct{ fr *fileRef }

func (r readerSource) ReadAt(p []byte, off int64) (int, error) {
	return r.fr.f.ReadAt(p, off+superSize)
}

func (e *Engine) page(gen uint64, fr *fileRef, id uint64) (pageView, error) {
	if !fr.acquire() {
		// The generation file was retired and deleted. A reader still holding
		// a stale Version pointer gets a typed error rather than a bogus page.
		return pageView{}, fmt.Errorf("%w: generation %d has been reclaimed", ErrVersionRetired, gen)
	}
	defer fr.release()
	raw, err := e.cache.get(gen, id, readerSource{fr})
	if err != nil {
		return pageView{}, err
	}
	return parseView(id, raw)
}

func (v *Version) page(id uint64) (pageView, error) {
	return v.e.page(v.gen, v.file, id)
}

// SimulateCrash tears the engine down without flushing or syncing, leaving the
// on-disk state exactly as a process kill would. It is for crash-recovery
// tests; the caller must not use the engine afterwards.
func (e *Engine) SimulateCrash() {
	e.wmu.Lock()
	if e.closed.Load() {
		e.wmu.Unlock()
		return
	}
	e.closed.Store(true)
	e.fmu.Lock()
	for gen, fr := range e.files {
		_ = fr.f.Close()
		delete(e.files, gen)
	}
	e.fmu.Unlock()
	e.wmu.Unlock()
	e.releaseLock()
}

// RetainedVersions returns every retained read version, newest first. The
// slice is a snapshot; the versions themselves stay valid until Close.
func (e *Engine) RetainedVersions() []*Version {
	e.rmu.Lock()
	defer e.rmu.Unlock()
	out := make([]*Version, 0, len(e.versions))
	for i := len(e.versions) - 1; i >= 0; i-- {
		out = append(out, e.versions[i])
	}
	return out
}
