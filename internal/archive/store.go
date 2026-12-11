package archive

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// Options configures a Store.
type Options struct {
	// RetainVersions is how many version numbers stay queryable. Older
	// versions report ErrVersionExpired; their excerpts remain part of newer
	// views until merged. Default 8.
	RetainVersions int
	// CheckpointEvery is the minimum interval between checkpoints. Default 2s.
	CheckpointEvery time.Duration
	// CompactAfterSegments triggers background merges of expired segments when
	// the segment count exceeds this. Default 48.
	CompactAfterSegments int
	// SyncWAL forces fsync on every commit. Always on; kept for documentation.
	SyncWAL bool
}

func (o *Options) normalize() {
	if o.RetainVersions <= 0 {
		o.RetainVersions = 8
	}
	if o.CheckpointEvery <= 0 {
		o.CheckpointEvery = 2 * time.Second
	}
	if o.CompactAfterSegments <= 0 {
		o.CompactAfterSegments = 48
	}
}

// Store is a crash-safe, versioned oral-history archive.
type Store struct {
	dir     string
	opts    Options
	writeMu sync.Mutex
	readMu  sync.RWMutex // guards state pointer swap/acquire

	state atomic.Pointer[state]

	wal      *wal
	pool     *segPool
	walID    int
	walOff   int64
	walBytes int64

	nextVersion uint64
	nextOrder   int64
	nextSegID   int64

	segs    []*storedSeg // sorted by MinOrder ascending
	segByID map[int64]*storedSeg
	refs    map[int64]*fileRef

	versions  []*verState // retained only, ascending
	groups    []string
	gidx      map[string]int
	dedup     map[string]dedupEntry
	retracted *retractedSet

	seq            uint64
	lastCheckpoint time.Time
	closed         bool
	stopCh         chan struct{}
	bgDone         chan struct{}
}

type storedSeg struct {
	meta *SegmentMeta
	ref  *fileRef
}

// fileRef ties an immutable segment path to its lifetime. It is unlinked only
// after the last state (and therefore the last reader) referencing it is
// released.
type fileRef struct {
	path    string
	refs    atomic.Int32
	retired atomic.Bool
}

func (r *fileRef) acquire() { r.refs.Add(1) }
func (r *fileRef) release() {
	if r.refs.Add(-1) == 0 && r.retired.Load() {
		_ = os.Remove(r.path)
	}
}

type verState struct {
	version     uint64
	createdUnix int64
	gcounts     []int64 // indexed by global group id
}

func (v *verState) total() int64 {
	var n int64
	for _, c := range v.gcounts {
		n += c
	}
	return n
}

type stateVersion struct {
	Version     uint64
	CreatedUnix int64
	Total       int64
	Groups      []GroupCount
}

type stateSeg struct {
	meta *SegmentMeta
	ref  *fileRef
}

type state struct {
	latest      uint64
	minRetained uint64
	hasVersions bool
	versions    []stateVersion
	segs        []stateSeg
	retracted   *retractedSet
	nextOrder   int64
	dead        atomic.Bool
	refs        atomic.Int32
}

// --- open / recovery ---

func Open(dir string, opts Options) (*Store, error) {
	opts.normalize()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	cleanupStaging(dir)
	s := &Store{
		dir: dir, opts: opts,
		segByID:   make(map[int64]*storedSeg),
		refs:      make(map[int64]*fileRef),
		gidx:      make(map[string]int),
		dedup:     make(map[string]dedupEntry),
		retracted: newRetractedSet(),
		stopCh:    make(chan struct{}),
		bgDone:    make(chan struct{}),
	}
	s.pool = newSegPool(dir, 24)
	if err := s.recover(); err != nil {
		s.closeFiles()
		return nil, err
	}
	if err := s.checkpointLocked(); err != nil {
		s.closeFiles()
		return nil, err
	}
	s.publishState()
	go s.background()
	return s, nil
}

func cleanupStaging(dir string) {
	staging := filepath.Join(dir, "staging")
	ents, err := os.ReadDir(staging)
	if err != nil {
		return
	}
	for _, e := range ents {
		_ = os.Remove(filepath.Join(staging, e.Name()))
	}
}

func (s *Store) recover() error {
	cp, err := loadCheckpoint(s.dir)
	if err != nil {
		return err
	}
	if cp != nil {
		s.nextVersion = cp.NextVersion
		s.nextOrder = cp.NextOrder
		s.nextSegID = cp.NextSegID
		s.groups = append([]string(nil), cp.Groups...)
		for i, g := range s.groups {
			s.gidx[g] = i
		}
		s.retracted = newRetractedSetFrom(cp.Retracted)
		for _, d := range cp.Dedup {
			s.dedup[d.BizID] = dedupEntry{
				BizID: d.BizID, Kind: kindFromString(d.Kind), Digest: d.Digest,
				Version: d.Version, Count: d.Count, Hidden: d.Hidden, Requested: d.Requested,
			}
		}
		for _, m := range cp.Segments {
			if err := s.attachSegment(m); err != nil {
				return fmt.Errorf("checkpoint segment %d: %w", m.SegID, err)
			}
		}
		for _, v := range cp.Versions {
			vs := &verState{version: v.Version, createdUnix: v.CreatedUnix}
			vs.gcounts = make([]int64, len(s.groups))
			copy(vs.gcounts, v.Cumulative)
			s.versions = append(s.versions, vs)
		}
		s.seq = cp.Seq
		s.walID = cp.WALID
		s.walOff = cp.WALOffset
		if s.walID <= 0 {
			s.walID = 1
		}
	}
	// Replay WAL files in ascending order. The checkpoint names the file that
	// was active when it was written; that file resumes at the checkpoint's
	// saved offset because everything before it is already in the checkpoint.
	// Later files were created after the checkpoint, so they replay from zero.
	ids, err := listWALIDs(s.dir)
	if err != nil {
		return err
	}
	activeID := s.walID
	if activeID <= 0 {
		activeID = 1
	}
	ckptOff := s.walOff
	var replayIDs []int
	for _, id := range ids {
		if id >= activeID {
			replayIDs = append(replayIDs, id)
		}
	}
	if len(replayIDs) == 0 {
		// Fresh directory, or the active file was never created: no WAL
		// frames to replay. Keep the active id so the next commit creates it.
		s.walID = activeID
		s.walOff = 0
	} else {
		walID := replayIDs[len(replayIDs)-1]
		walOff := int64(0)
		for i, id := range replayIDs {
			start := int64(0)
			if id == activeID {
				start = ckptOff
			}
			sealed := i < len(replayIDs)-1
			good, err := walScanner(walPath(s.dir, id), start, sealed, func(f *walFrame) error {
				return s.applyFrame(f)
			})
			if err != nil {
				return fmt.Errorf("replay wal %04d: %w", id, err)
			}
			walOff = good
		}
		s.walID = walID
		s.walOff = walOff
	}
	if s.nextVersion == 0 {
		s.nextVersion = 1
	}
	if s.nextOrder == 0 {
		s.nextOrder = 1
	}
	if s.nextSegID == 0 {
		s.nextSegID = 1
	}
	for _, m := range s.allSegmentMetas() {
		if m.SegID >= s.nextSegID {
			s.nextSegID = m.SegID + 1
		}
		if m.MaxOrder >= s.nextOrder {
			s.nextOrder = m.MaxOrder + 1
		}
		if m.Version >= s.nextVersion {
			s.nextVersion = m.Version + 1
		}
	}
	// Remove orphan segment files (written but never committed, or sources
	// retired by a committed merge).
	s.removeOrphans()
	return nil
}

func (s *Store) removeOrphans() {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if filepath.Ext(e.Name()) != ".seg" {
			continue
		}
		id, ok := parseSegName(e.Name())
		if !ok {
			continue
		}
		if _, present := s.segByID[id]; !present {
			_ = os.Remove(filepath.Join(s.dir, e.Name()))
		}
	}
}

func (s *Store) attachSegment(m *SegmentMeta) error {
	if m == nil {
		return fmt.Errorf("nil segment meta")
	}
	if _, err := os.Stat(segPath(s.dir, m.SegID)); err != nil {
		return fmt.Errorf("segment %d missing: %w", m.SegID, err)
	}
	mc := m.clone()
	ref := &fileRef{path: segPath(s.dir, mc.SegID)}
	ref.refs.Store(1) // store owns one reference
	st := &storedSeg{meta: mc, ref: ref}
	s.segByID[mc.SegID] = st
	s.refs[mc.SegID] = ref
	s.segs = append(s.segs, st)
	s.sortSegs()
	return nil
}

func (s *Store) sortSegs() {
	sort.Slice(s.segs, func(i, j int) bool {
		if s.segs[i].meta.MinOrder != s.segs[j].meta.MinOrder {
			return s.segs[i].meta.MinOrder < s.segs[j].meta.MinOrder
		}
		return s.segs[i].meta.SegID < s.segs[j].meta.SegID
	})
}

func (s *Store) allSegmentMetas() []*SegmentMeta {
	out := make([]*SegmentMeta, 0, len(s.segs))
	for _, st := range s.segs {
		out = append(out, st.meta)
	}
	return out
}

// applyFrame replays one confirmed WAL commit.
func (s *Store) applyFrame(f *walFrame) error {
	if f.Segment != nil && f.Segment.Version == 0 {
		return fmt.Errorf("wal frame missing version")
	}
	switch opKindFromString(f.Kind) {
	case opPublish:
		if f.Segment == nil {
			return fmt.Errorf("publish frame missing segment")
		}
		if _, ok := s.segByID[f.Segment.SegID]; ok {
			return fmt.Errorf("duplicate segment id %d in wal", f.Segment.SegID)
		}
		if err := s.attachSegment(f.Segment); err != nil {
			return err
		}
		s.addVersionLocked(f.Segment.Version, f.Segment)
		s.recordDedup(f)
	case opRetract:
		s.retracted = s.retracted.with(f.Interviewees)
		for _, d := range f.Deltas {
			st, ok := s.segByID[d.SegID]
			if !ok {
				continue // segment already merged away; merged meta carried its counts
			}
			applyDelta(st.meta, d.GroupCounts)
		}
		s.applyCumulativeDeltas(f)
		s.recordDedup(f)
	case opMerge:
		if f.Segment == nil {
			return fmt.Errorf("merge frame missing segment")
		}
		var merged *storedSeg
		if existing, ok := s.segByID[f.Segment.SegID]; ok {
			merged = existing
		} else {
			if err := s.attachSegment(f.Segment); err != nil {
				return err
			}
			merged = s.segByID[f.Segment.SegID]
		}
		for _, id := range f.Sources {
			if st, ok := s.segByID[id]; ok && st != merged {
				delete(s.segByID, id)
				s.removeSegPtr(id)
			}
		}
		s.recordDedup(f)
	default:
		return fmt.Errorf("unknown wal frame kind %q", f.Kind)
	}
	return nil
}

func (s *Store) removeSegPtr(id int64) {
	for i, st := range s.segs {
		if st.meta.SegID == id {
			s.segs = append(s.segs[:i], s.segs[i+1:]...)
			break
		}
	}
}

func (s *Store) recordDedup(f *walFrame) {
	if f.BizID == "" {
		return
	}
	s.dedup[f.BizID] = dedupEntry{
		BizID: f.BizID, Kind: opKindFromString(f.Kind), Digest: f.Digest,
		Version: f.Version, Count: f.Count, Hidden: f.Hidden, Requested: f.Requested,
	}
}

func (s *Store) addVersionLocked(version uint64, m *SegmentMeta) {
	for _, v := range s.versions {
		if v.version == version {
			s.sumIntoVersion(v, m)
			return
		}
	}
	vs := &verState{version: version, createdUnix: m.CreatedUnix}
	if len(s.versions) > 0 {
		prev := s.versions[len(s.versions)-1]
		vs.gcounts = make([]int64, len(prev.gcounts))
		copy(vs.gcounts, prev.gcounts)
	}
	s.sumIntoVersion(vs, m)
	s.versions = append(s.versions, vs)
	s.trimVersionsLocked()
}

// sumIntoVersion adds one segment's visible counts to a version's cumulative
// group totals, growing the version's slice as new group names appear.
func (s *Store) sumIntoVersion(v *verState, m *SegmentMeta) {
	for gi, g := range m.Groups {
		gid, _ := s.groupID(g, true)
		for len(v.gcounts) <= gid {
			v.gcounts = append(v.gcounts, 0)
		}
		c := m.GroupCounts[gi]
		if gi < len(m.RetractedCounts) {
			c -= m.RetractedCounts[gi]
		}
		v.gcounts[gid] += c
	}
}

func (s *Store) trimVersionsLocked() {
	if len(s.versions) <= s.opts.RetainVersions {
		return
	}
	s.versions = s.versions[len(s.versions)-s.opts.RetainVersions:]
}

func (s *Store) groupID(name string, create bool) (int, bool) {
	if id, ok := s.gidx[name]; ok {
		return id, true
	}
	if !create {
		return 0, false
	}
	id := len(s.groups)
	s.groups = append(s.groups, name)
	s.gidx[name] = id
	for _, v := range s.versions {
		v.gcounts = append(v.gcounts, 0)
	}
	return id, true
}

func (s *Store) latestVersion() uint64 {
	if len(s.versions) == 0 {
		return 0
	}
	return s.versions[len(s.versions)-1].version
}

// --- state publication and reader acquisition ---

func (s *Store) publishState() {
	s.readMu.Lock()
	old := s.state.Load()
	st := &state{
		latest:      s.latestVersion(),
		hasVersions: len(s.versions) > 0,
		nextOrder:   s.nextOrder,
		retracted:   s.retracted,
	}
	if len(s.versions) > 0 {
		st.minRetained = s.versions[0].version
	}
	for _, v := range s.versions {
		gcounts := make([]GroupCount, 0, len(s.groups))
		var total int64
		for gid, c := range v.gcounts {
			if c <= 0 {
				continue
			}
			gcounts = append(gcounts, GroupCount{Group: s.groups[gid], Count: c})
			total += c
		}
		st.versions = append(st.versions, stateVersion{
			Version: v.version, CreatedUnix: v.createdUnix, Total: total, Groups: gcounts,
		})
	}
	st.segs = make([]stateSeg, 0, len(s.segs))
	for _, ss := range s.segs {
		ss.ref.acquire()
		st.segs = append(st.segs, stateSeg{meta: ss.meta.cloneCounts(), ref: ss.ref})
	}
	st.refs.Store(1)
	s.state.Store(st)
	s.readMu.Unlock()
	if old != nil {
		old.dead.Store(true)
		old.release()
	}
}

// acquireState returns a pinned snapshot and a release function.
func (s *Store) acquireState() (*state, func()) {
	s.readMu.RLock()
	st := s.state.Load()
	if st == nil {
		s.readMu.RUnlock()
		return nil, func() {}
	}
	st.refs.Add(1)
	s.readMu.RUnlock()
	return st, func() { st.release() }
}

func (st *state) release() {
	if st.refs.Add(-1) != 0 {
		return
	}
	for i := range st.segs {
		st.segs[i].ref.release()
	}
}

// releaseFiles drops the store's references without unlinking anything. Used
// on a normal Close, where the final checkpoint still names every segment.
func (s *Store) releaseFiles() {
	if st := s.state.Load(); st != nil {
		s.state.Store(nil)
		st.dead.Store(true)
		st.release()
	}
	for _, ss := range s.segs {
		ss.ref.release()
	}
}

// closeFiles is the failed-Open path: the store never became usable, so its
// files are not part of any committed checkpoint and can be removed.
func (s *Store) closeFiles() {
	if st := s.state.Load(); st != nil {
		s.state.Store(nil)
		st.dead.Store(true)
		st.release()
	}
	for _, ss := range s.segs {
		ss.ref.retired.Store(true)
		ss.ref.release()
	}
}

// Close stops background work and releases resources. Confirmed commits are
// already durable; Close only flushes a final checkpoint.
func (s *Store) Close() error {
	s.writeMu.Lock()
	if s.closed {
		s.writeMu.Unlock()
		return nil
	}
	close(s.stopCh)
	s.closed = true
	s.writeMu.Unlock()
	<-s.bgDone
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	var errs []error
	if err := s.checkpointLocked(); err != nil {
		errs = append(errs, err)
	}
	if s.wal != nil {
		if err := s.wal.close(); err != nil {
			errs = append(errs, err)
		}
		s.wal = nil
	}
	s.releaseFiles()
	s.pool.closeAll()
	return errors.Join(errs...)
}

var errClosed = func() error { return ErrClosed }

// --- background checkpointing / compaction ---

func (s *Store) background() {
	defer close(s.bgDone)
	tick := time.NewTicker(250 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-s.stopCh:
			return
		case <-tick.C:
		}
		s.writeMu.Lock()
		if s.closed {
			s.writeMu.Unlock()
			return
		}
		needCP := time.Since(s.lastCheckpoint) >= s.opts.CheckpointEvery && s.walBytes > 0
		needCompact := len(s.segs) > s.opts.CompactAfterSegments
		if !needCP && !needCompact {
			s.writeMu.Unlock()
			continue
		}
		if needCompact {
			_ = s.compactLocked()
		}
		if needCP {
			_ = s.checkpointLocked()
		}
		s.publishState()
		s.writeMu.Unlock()
	}
}
