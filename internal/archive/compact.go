package archive

import (
	"fmt"
	"os"
	"sort"
)

// poolFor returns a reader for one segment from the shared handle pool.
func (s *Store) poolFor(m *SegmentMeta) (*segReader, func(), error) {
	return s.pool.acquire(m)
}

// compactLocked merges every segment whose version is at or before the oldest
// retained version into one immutable base segment. Because those versions are
// no longer queryable, the base can carry the newest merged version while
// every still-retained view (which is >= that version) already includes the
// same records in the same order. Retraction counts are summed into the base.
//
// Crash safety: the merged file is written and fsynced under staging, renamed
// into place, and only after that is the merge WAL frame committed. Sources are
// unlinked only after the frame is durable and the store no longer references
// them; readers still holding an older state keep their file handles alive
// through fileRef until they finish.
func (s *Store) compactLocked() error {
	if len(s.versions) == 0 {
		return nil
	}
	minRetained := s.versions[0].version
	var sources []*storedSeg
	for _, st := range s.segs {
		if st.meta.Version <= minRetained {
			sources = append(sources, st)
		}
	}
	if len(sources) < 2 {
		return nil
	}
	sort.Slice(sources, func(i, j int) bool { return sources[i].meta.MinOrder < sources[j].meta.MinOrder })

	newID := s.nextSegID
	stageDir := s.stagingDir()
	w, err := newSegWriter(stageDir, newID)
	if err != nil {
		return err
	}
	for _, st := range sources {
		rd, release, err := s.poolFor(st.meta)
		if err != nil {
			w.abort()
			return err
		}
		snap := st.meta.clone()
		err = rd.scanFrom(snap.DataStart, -1, func(order int64, e *Excerpt, gi int, off int64) bool {
			if err := w.add(order, e); err != nil {
				return false
			}
			return true
		})
		release()
		if err != nil {
			w.abort()
			return err
		}
	}
	meta, err := w.close(minRetained, "")
	if err != nil {
		return err
	}
	meta.SegID = newID
	meta.CreatedUnix = nowUnix()
	// Union retraction counts per group name across sources.
	retractedByGroup := make([]int64, len(meta.Groups))
	for _, st := range sources {
		for gi, gname := range st.meta.Groups {
			got, ok := meta.groupIndex(gname)
			if !ok {
				continue
			}
			if gi < len(st.meta.RetractedCounts) {
				retractedByGroup[got] += st.meta.RetractedCounts[gi]
			}
		}
	}
	meta.RetractedCounts = retractedByGroup

	if err := os.Rename(segPath(stageDir, newID), segPath(s.dir, newID)); err != nil {
		os.Remove(segPath(stageDir, newID))
		return err
	}
	if err := syncDir(stageDir); err != nil {
		return err
	}
	if err := syncDir(s.dir); err != nil {
		return err
	}

	sourceIDs := make([]int64, 0, len(sources))
	for _, st := range sources {
		sourceIDs = append(sourceIDs, st.meta.SegID)
	}
	frame := &walFrame{
		Seq: s.nextSeqLocked(), Kind: "merge", Segment: meta, Sources: sourceIDs,
	}
	if err := s.commitFrame(frame); err != nil {
		os.Remove(segPath(s.dir, newID))
		return err
	}
	s.nextSegID = newID + 1
	if err := s.attachSegment(meta); err != nil {
		return err
	}
	// Drop sources from the current state and, after publishing, retire files.
	removed := make([]*storedSeg, 0, len(sources))
	for _, st := range sources {
		delete(s.segByID, st.meta.SegID)
		s.removeSegPtr(st.meta.SegID)
		removed = append(removed, st)
	}
	s.publishState()
	s.retireRemovedSources(removed)
	return nil
}

func (s *Store) stagingDir() string { return s.dir + "/staging" }

// MergeNow forces one compaction pass (used by tests and maintenance commands).
func (s *Store) MergeNow() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closed {
		return ErrClosed
	}
	if err := s.compactLocked(); err != nil {
		return err
	}
	s.publishState()
	return nil
}

// CheckpointNow forces a checkpoint and WAL rotation.
func (s *Store) CheckpointNow() error {
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closed {
		return ErrClosed
	}
	if err := s.checkpointLocked(); err != nil {
		return err
	}
	return nil
}

// Stats returns lightweight counters.
func (s *Store) Stats() Stats {
	st, release := s.acquireState()
	if st == nil {
		return Stats{Directory: s.dir}
	}
	defer release()
	base := 0
	for _, ss := range st.segs {
		if len(st.versions) > 0 && ss.meta.Version <= st.versions[0].Version {
			base++
		}
	}
	out := Stats{
		Directory: s.dir, LatestVersion: st.latest, Segments: len(st.segs),
		BaseSegments: base, Orders: st.nextOrder, Retracted: len(st.retracted.list()),
	}
	if len(st.versions) > 0 {
		out.MinRetained = st.versions[0].Version
	}
	s.writeMu.Lock()
	if s.wal != nil {
		out.WALBytes = s.wal.size
	}
	s.writeMu.Unlock()
	return out
}

var _ = fmt.Sprintf
