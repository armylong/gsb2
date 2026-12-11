package archive

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"sort"
)

// Retract withdraws consent for one or more interviewees. Matching is by
// IntervieweeID only, in every segment and every version. The retraction is
// committed as one WAL frame carrying per-segment count deltas, so a crash
// either keeps the whole withdrawal or none of it.
//
// The counts stay exact across repeated retractions: a record is newly hidden
// only when its interviewee was not already in the retracted set, which is a
// per-interviewee property, so records of an already-withdrawn interviewee are
// never counted twice.
func (s *Store) Retract(bizID string, intervieweeIDs []int64) (RetractionResult, error) {
	if bizID == "" {
		return RetractionResult{}, fmt.Errorf("%w: business id required", ErrBadRequest)
	}
	ids := normalizeIDs(intervieweeIDs)
	if len(ids) == 0 {
		return RetractionResult{}, fmt.Errorf("%w: no interviewees", ErrBadRequest)
	}
	digest := digestRetract(ids)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closed {
		return RetractionResult{}, ErrClosed
	}
	if e, ok := s.dedup[bizID]; ok {
		if e.Kind != opRetract || e.Digest != digest {
			return RetractionResult{}, ErrConflict
		}
		return RetractionResult{
			BizID: bizID, RequestedCount: e.Requested, NewlyHidden: e.Hidden, Idempotent: true,
		}, nil
	}

	oldSet := s.retracted
	deltaList := make([]segDelta, 0, len(s.segs))
	cumulative := make([]int64, len(s.groups))
	var newlyHidden int64
	for _, st := range s.segs {
		dup := make([]int64, len(st.meta.Groups))
		var changed bool
		for _, id := range ids {
			if oldSet.has(id) {
				continue // already reflected in RetractedCounts
			}
			if err := s.forEachSegInterviewee(st, id, func(gi int) {
				dup[gi]++
				changed = true
			}); err != nil {
				return RetractionResult{}, err
			}
		}
		if !changed {
			continue
		}
		for gi, d := range dup {
			if d == 0 {
				continue
			}
			newlyHidden += d
			// Segment deltas use segment-local group indexes, but the
			// version totals use global group ids, so translate by name.
			gid, _ := s.groupID(st.meta.Groups[gi], true)
			for len(cumulative) <= gid {
				cumulative = append(cumulative, 0)
			}
			cumulative[gid] += d
		}
		deltaList = append(deltaList, segDelta{SegID: st.meta.SegID, GroupCounts: dup})
	}

	frame := &walFrame{
		Seq:  s.nextSeqLocked(),
		Kind: "retract", BizID: bizID, Digest: digest,
		Interviewees: ids, Deltas: deltaList, Cumulative: cumulative,
		Hidden: newlyHidden, Requested: len(ids),
	}
	if err := s.commitFrame(frame); err != nil {
		return RetractionResult{}, err
	}
	for _, d := range deltaList {
		if st, ok := s.segByID[d.SegID]; ok {
			applyDelta(st.meta, d.GroupCounts)
		}
	}
	s.retracted = oldSet.with(ids)
	s.applyCumulativeDeltas(frame)
	s.recomputeVersionCounts()
	s.recordDedup(frame)
	s.publishState()
	return RetractionResult{
		BizID: bizID, RequestedCount: len(ids), NewlyHidden: newlyHidden,
	}, nil
}

func (s *Store) forEachSegInterviewee(st *storedSeg, ivc int64, fn func(gi int)) error {
	rd, release, err := s.poolFor(st.meta)
	if err != nil {
		return err
	}
	defer release()
	return rd.forEachInterviewee(ivc, func(off, order int64, gi int) bool {
		fn(gi)
		return true
	})
}

func applyDelta(m *SegmentMeta, d []int64) {
	if len(m.RetractedCounts) < len(m.Groups) {
		old := m.RetractedCounts
		m.RetractedCounts = make([]int64, len(m.Groups))
		copy(m.RetractedCounts, old)
	}
	for gi, v := range d {
		if gi < len(m.RetractedCounts) {
			m.RetractedCounts[gi] += v
			if m.RetractedCounts[gi] > m.GroupCounts[gi] {
				m.RetractedCounts[gi] = m.GroupCounts[gi]
			}
		}
	}
}

// recomputeVersionCounts rebuilds every retained version's cumulative group
// totals from the segments themselves. It runs after a retraction commit so
// the catalog never drifts from the durable per-segment retraction deltas.
func (s *Store) recomputeVersionCounts() {
	for _, v := range s.versions {
		tot := make([]int64, len(s.groups))
		for _, st := range s.segs {
			if st.meta.Version > v.version {
				continue
			}
			for gi, g := range st.meta.Groups {
				gid, _ := s.groupID(g, true)
				for len(tot) <= gid {
					tot = append(tot, 0)
				}
				c := st.meta.GroupCounts[gi]
				if gi < len(st.meta.RetractedCounts) {
					c -= st.meta.RetractedCounts[gi]
				}
				tot[gid] += c
			}
		}
		v.gcounts = tot
	}
}

func (s *Store) applyCumulativeDeltas(f *walFrame) {
	if len(f.Cumulative) == 0 {
		return
	}
	for _, v := range s.versions {
		for gi, d := range f.Cumulative {
			if gi < len(v.gcounts) {
				v.gcounts[gi] -= d
			}
		}
	}
}

func normalizeIDs(ids []int64) []int64 {
	out := make([]int64, 0, len(ids))
	seen := make(map[int64]struct{}, len(ids))
	for _, id := range ids {
		if id <= 0 {
			continue
		}
		if _, ok := seen[id]; ok {
			continue
		}
		seen[id] = struct{}{}
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func digestRetract(ids []int64) uint64 {
	h := sha256.New()
	var b [8]byte
	for _, id := range ids {
		binary.LittleEndian.PutUint64(b[:], uint64(id))
		h.Write(b[:])
	}
	sm := h.Sum(nil)
	return binary.LittleEndian.Uint64(sm[:8])
}
