package lsm

import (
	"os"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// CF is one column family with its own memtable set, leveled files and two
// independent background loops (flush and compaction). Loops of different CFs
// run in separate goroutines and never share state except the DB-wide
// manifest/ID allocator.
type CF struct {
	db   *DB
	id   uint64
	name string
	dir  string

	mu     sync.RWMutex
	active *memTable
	imm    []*memTable
	ver    *Version

	flushSig   chan struct{}
	compactSig chan struct{}
	stopCh     chan struct{}
	stopOnce   sync.Once
	wg         sync.WaitGroup
	flushMu    sync.Mutex
	compactMu  sync.Mutex

	dropped atomic.Bool
}

func newCF(db *DB, id uint64, name string, ver *Version) *CF {
	if ver == nil {
		ver = newVersion(db.opts.MaxLevels)
	}
	return &CF{
		db:         db,
		id:         id,
		name:       name,
		dir:        cfDir(db.root, id),
		active:     newMemTable(),
		ver:        ver,
		flushSig:   make(chan struct{}, 1),
		compactSig: make(chan struct{}, 1),
		stopCh:     make(chan struct{}),
	}
}

func (cf *CF) start() {
	cf.wg.Add(2)
	go cf.flushLoop()
	go cf.compactionLoop()
}

func (cf *CF) signalFlush() {
	select {
	case cf.flushSig <- struct{}{}:
	default:
	}
}

func (cf *CF) signalCompact() {
	select {
	case cf.compactSig <- struct{}{}:
	default:
	}
}

// apply inserts one committed op into the active memtable, rotating when the
// size threshold is crossed. Called under the DB commit serialization.
func (cf *CF) apply(seq uint64, op Op) {
	kind := kindValue
	if op.Delete {
		kind = kindDelete
	}
	cf.mu.Lock()
	cf.active.add(op.Key, seq, kind, op.Value)
	var rotated *memTable
	if cf.active.approximateSize() >= cf.db.opts.MemTableBytes {
		rotated = cf.active
		cf.active = newMemTable()
		cf.imm = append(cf.imm, rotated)
	}
	cf.mu.Unlock()
	if rotated != nil {
		cf.signalFlush()
	}
}

// applyRecovered is used during WAL replay before loops start; no rotation
// or signaling (the recovery checkpoint flushes everything afterwards).
func (cf *CF) applyRecovered(seq uint64, op walOp) {
	kind := kindValue
	if op.Del {
		kind = kindDelete
	}
	cf.mu.Lock()
	cf.active.add(op.Key, seq, kind, op.Val)
	cf.mu.Unlock()
}

func (cf *CF) stop() {
	cf.stopOnce.Do(func() { close(cf.stopCh) })
	cf.wg.Wait()
}

func (cf *CF) flushLoop() {
	defer cf.wg.Done()
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-cf.stopCh:
			return
		case <-cf.flushSig:
			cf.flushPending()
		case <-ticker.C:
			cf.flushPending()
		}
	}
}

// Flush rotates the active memtable into the immutable queue and flushes all
// pending memtables synchronously.
func (cf *CF) Flush() {
	cf.mu.Lock()
	if !cf.active.empty() {
		cf.imm = append(cf.imm, cf.active)
		cf.active = newMemTable()
	}
	cf.mu.Unlock()
	cf.flushPending()
}

// flushPending flushes all immutable memtables. Serialized so an explicit
// Flush and the background loop never flush the same memtable twice.
func (cf *CF) flushPending() {
	cf.flushMu.Lock()
	defer cf.flushMu.Unlock()
	for {
		cf.mu.Lock()
		if len(cf.imm) == 0 {
			cf.mu.Unlock()
			return
		}
		mem := cf.imm[0]
		cf.mu.Unlock()

		if err := cf.flushMem(mem); err != nil {
			cf.db.logf("lsm: flush cf=%s id=%d failed: %v", cf.name, cf.id, err)
			time.Sleep(100 * time.Millisecond)
			continue
		}
		cf.mu.Lock()
		if len(cf.imm) > 0 && cf.imm[0] == mem {
			cf.imm = cf.imm[1:]
		}
		cf.mu.Unlock()
		cf.signalCompact()
	}
}

// flushMem writes one memtable to a new L0 SSTable and records the version
// edit in the manifest before publishing it in memory.
func (cf *CF) flushMem(mem *memTable) error {
	fileID := cf.db.allocFileID()
	finalPath := sstPath(cf.db.root, cf.id, fileID)
	tmpPath := finalPath + ".tmp"

	w, err := newSSTWriter(tmpPath)
	if err != nil {
		return err
	}
	it := mem.newIter()
	it.seekFirst()
	for it.valid() {
		if err := w.add(it.key(), it.value()); err != nil {
			w.f.Close()
			return err
		}
		it.next()
	}
	if err := it.err(); err != nil {
		w.f.Close()
		return err
	}
	meta, err := w.finish(fileID, cf.id, 0)
	if err != nil {
		return err
	}
	if err := renameSync(tmpPath, finalPath, cf.dir); err != nil {
		return err
	}
	sf, err := newSSTFile(cf.db.root, meta)
	if err != nil {
		return err
	}
	if err := cf.db.manifest.append(manRecord{
		Cmd: manVersion, CFID: cf.id, Added: []FileMeta{meta},
	}); err != nil {
		return err
	}

	cf.mu.Lock()
	nv := cf.ver.withAdded(0, sf)
	old := cf.ver
	cf.ver = nv
	cf.mu.Unlock()
	nv.pin()
	old.unpin()
	return nil
}

func (cf *CF) compactionLoop() {
	defer cf.wg.Done()
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-cf.stopCh:
			return
		case <-cf.compactSig:
			cf.runCompactions()
		case <-ticker.C:
			cf.runCompactions()
		}
	}
}

func (cf *CF) runCompactions() {
	cf.compactMu.Lock()
	defer cf.compactMu.Unlock()
	for i := 0; i < 8; i++ {
		ran, err := cf.compactOnceLocked()
		if err != nil {
			cf.db.logf("lsm: compaction cf=%s id=%d failed: %v", cf.name, cf.id, err)
			time.Sleep(100 * time.Millisecond)
			return
		}
		if !ran {
			return
		}
	}
}

// CompactAll synchronously runs compaction until no work is pending.
func (cf *CF) CompactAll() error {
	cf.compactMu.Lock()
	defer cf.compactMu.Unlock()
	for {
		ran, err := cf.compactOnceLocked()
		if err != nil {
			return err
		}
		if !ran {
			return nil
		}
	}
}

type compactionPlan struct {
	inputs      []*sstFile
	targetLevel int
	removed     map[uint64]bool
}

func (cf *CF) choosePlan(v *Version) *compactionPlan {
	maxL := len(v.levels)
	if len(v.levels[0]) >= cf.db.opts.L0Trigger {
		p := &compactionPlan{targetLevel: 1, removed: map[uint64]bool{}}
		var minK, maxK []byte
		for _, f := range v.levels[0] {
			p.inputs = append(p.inputs, f)
			p.removed[f.meta.ID] = true
			minK, maxK = expandRange(minK, maxK, f.meta.MinKey, f.meta.MaxKey)
		}
		if maxL > 1 {
			for _, f := range v.levels[1] {
				if rangesOverlap(f.meta.MinKey, f.meta.MaxKey, minK, maxK) {
					p.inputs = append(p.inputs, f)
					p.removed[f.meta.ID] = true
				}
			}
		}
		return p
	}
	for l := 1; l < maxL-1; l++ {
		lvl := v.levels[l]
		if len(lvl) == 0 {
			continue
		}
		var bytes int64
		for _, f := range lvl {
			bytes += f.meta.Size
		}
		if len(lvl) < 8 && bytes < cf.db.opts.levelTargetBytes(l) {
			continue
		}
		p := &compactionPlan{targetLevel: l + 1, removed: map[uint64]bool{}}
		var minK, maxK []byte
		for _, f := range lvl {
			p.inputs = append(p.inputs, f)
			p.removed[f.meta.ID] = true
			minK, maxK = expandRange(minK, maxK, f.meta.MinKey, f.meta.MaxKey)
		}
		for _, f := range v.levels[l+1] {
			if rangesOverlap(f.meta.MinKey, f.meta.MaxKey, minK, maxK) {
				p.inputs = append(p.inputs, f)
				p.removed[f.meta.ID] = true
			}
		}
		return p
	}
	return nil
}

func expandRange(min, max, lo, hi []byte) ([]byte, []byte) {
	if min == nil || compareBytes(lo, min) < 0 {
		min = append([]byte(nil), lo...)
	}
	if max == nil || compareBytes(hi, max) > 0 {
		max = append([]byte(nil), hi...)
	}
	return min, max
}

func rangesOverlap(aMin, aMax, bMin, bMax []byte) bool {
	return compareBytes(aMax, bMin) >= 0 && compareBytes(aMin, bMax) <= 0
}

// compactOnceLocked performs one compaction. Caller holds cf.compactMu.
func (cf *CF) compactOnceLocked() (bool, error) {
	cf.mu.RLock()
	v := cf.ver
	plan := cf.choosePlan(v)
	cf.mu.RUnlock()
	if plan == nil || len(plan.inputs) == 0 {
		return false, nil
	}

	for _, f := range plan.inputs {
		f.retain()
	}
	defer func() {
		for _, f := range plan.inputs {
			f.release()
		}
	}()

	srcs := make([]rawSource, 0, len(plan.inputs))
	for _, f := range plan.inputs {
		srcs = append(srcs, newSSTIter(f.r))
	}
	mi := newMergeIter(srcs)

	outID := cf.db.allocFileID()
	finalPath := sstPath(cf.db.root, cf.id, outID)
	tmpPath := finalPath + ".tmp"
	w, err := newSSTWriter(tmpPath)
	if err != nil {
		return false, err
	}
	// Collapse to the newest visible version per user key. Input files stay
	// pinned (by the retain above plus any snapshot pins), so dropping older
	// versions in the output cannot affect old snapshots reading inputs.
	lastUser := ""
	for mi.valid() {
		ik := mi.key()
		uk := string(userKeyOf(ik))
		if uk != lastUser {
			lastUser = uk
			if err := w.add(ik, mi.value()); err != nil {
				w.f.Close()
				return false, err
			}
		}
		mi.next()
	}
	if err := mi.err(); err != nil {
		w.f.Close()
		return false, err
	}
	meta, err := w.finish(outID, cf.id, plan.targetLevel)
	if err != nil {
		return false, err
	}
	if err := renameSync(tmpPath, finalPath, cf.dir); err != nil {
		return false, err
	}
	outFile, err := newSSTFile(cf.db.root, meta)
	if err != nil {
		return false, err
	}
	if err := cf.db.manifest.append(manRecord{
		Cmd: manVersion, CFID: cf.id, Added: []FileMeta{meta},
		Removed: idsOf(plan.removed),
	}); err != nil {
		return false, err
	}

	cf.mu.Lock()
	nv := cf.ver.withEdit([]*sstFile{outFile}, plan.removed)
	old := cf.ver
	cf.ver = nv
	cf.mu.Unlock()
	nv.pin()
	old.unpin()
	return true, nil
}

func idsOf(m map[uint64]bool) []uint64 {
	ids := make([]uint64, 0, len(m))
	for id := range m {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

// renameSync renames tmp to final and fsyncs the containing directory so the
// rename is durable across crashes.
func renameSync(tmp, final, dir string) error {
	if err := os.Rename(tmp, final); err != nil {
		return err
	}
	return syncDir(dir)
}
