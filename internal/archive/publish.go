package archive

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// Publish appends a batch of excerpts as a new version. BusinessID makes the
// call idempotent: replaying the same batch with the same business id returns
// the original version and never publishes twice.
//
// Crash safety: every excerpt is written and fsynced into a staging file with
// external-sorted indexes, then renamed into the store directory, and only then
// is the commit frame fsynced to the WAL. A crash before the WAL frame leaves
// only an unreferenced file, removed on recovery; a crash after it replays the
// full metadata.
func (s *Store) Publish(bizID string, items []Excerpt) (PublishResult, error) {
	if bizID == "" {
		return PublishResult{}, fmt.Errorf("%w: business id required", ErrBadRequest)
	}
	digest := digestPublish(items)
	s.writeMu.Lock()
	defer s.writeMu.Unlock()
	if s.closed {
		return PublishResult{}, ErrClosed
	}
	if e, ok := s.dedup[bizID]; ok {
		if e.Kind != opPublish || e.Digest != digest {
			return PublishResult{}, ErrConflict
		}
		return PublishResult{BizID: bizID, Version: e.Version, Count: e.Count, Idempotent: true}, nil
	}
	if len(items) == 0 {
		return PublishResult{}, fmt.Errorf("%w: publish contained no excerpts", ErrBadRequest)
	}
	if err := validateItems(items); err != nil {
		return PublishResult{}, err
	}

	version := s.nextVersion
	segID := s.nextSegID
	firstOrder := s.nextOrder

	stageDir := filepath.Join(s.dir, "staging")
	if err := os.MkdirAll(stageDir, 0o755); err != nil {
		return PublishResult{}, err
	}
	w, err := newSegWriter(stageDir, segID)
	if err != nil {
		return PublishResult{}, err
	}
	order := firstOrder
	for i := range items {
		if err := w.add(order, &items[i]); err != nil {
			w.abort()
			return PublishResult{}, err
		}
		order++
	}
	meta, err := w.close(version, bizID)
	if err != nil {
		return PublishResult{}, err
	}
	finalPath := segPath(s.dir, segID)
	if err := os.Rename(segPath(stageDir, segID), finalPath); err != nil {
		os.Remove(segPath(stageDir, segID))
		return PublishResult{}, err
	}
	if err := syncDir(stageDir); err != nil {
		return PublishResult{}, err
	}
	if err := syncDir(s.dir); err != nil {
		return PublishResult{}, err
	}
	meta.SegID = segID
	meta.Version = version

	// Next order advances past every record; the version becomes visible only
	// after the WAL frame below is durable.
	nextOrder := order
	nextSeg := segID + 1
	nextVer := version + 1

	frame := &walFrame{
		Seq:  s.nextSeqLocked(),
		Kind: "publish", BizID: bizID, Digest: digest,
		Version: version, Count: meta.Count,
		Segment: meta,
	}
	if err := s.commitFrame(frame); err != nil {
		// Commit did not become durable; remove the orphan file.
		os.Remove(finalPath)
		return PublishResult{}, err
	}
	s.nextOrder = nextOrder
	s.nextSegID = nextSeg
	s.nextVersion = nextVer
	s.seq = frame.Seq + 1
	if err := s.attachSegment(meta); err != nil {
		return PublishResult{}, err
	}
	s.addVersionLocked(version, meta)
	s.recordDedup(frame)
	s.publishState()
	return PublishResult{BizID: bizID, Version: version, Count: meta.Count}, nil
}

func validateItems(items []Excerpt) error {
	seen := make(map[int64]struct{}, len(items))
	for i := range items {
		e := &items[i]
		if e.ID <= 0 {
			return fmt.Errorf("%w: excerpt id must be positive", ErrBadRequest)
		}
		if _, dup := seen[e.ID]; dup {
			return fmt.Errorf("%w: duplicate excerpt id %d in batch", ErrBadRequest, e.ID)
		}
		seen[e.ID] = struct{}{}
		if e.IntervieweeID <= 0 {
			return fmt.Errorf("%w: excerpt %d has no interviewee", ErrBadRequest, e.ID)
		}
	}
	return nil
}

func digestPublish(items []Excerpt) uint64 {
	h := sha256.New()
	var b [8]byte
	for i := range items {
		e := &items[i]
		binary.LittleEndian.PutUint64(b[:], uint64(e.ID))
		h.Write(b[:])
		binary.LittleEndian.PutUint64(b[:], uint64(e.IntervieweeID))
		h.Write(b[:])
		h.Write([]byte(e.IntervieweeName))
		h.Write([]byte{0})
		h.Write([]byte(e.Group))
		h.Write([]byte{0})
		h.Write([]byte(e.Text))
		h.Write([]byte{0xff})
	}
	sum := h.Sum(nil)
	return binary.LittleEndian.Uint64(sum[:8])
}

func (s *Store) nextSeqLocked() uint64 { return s.seq }

// commitFrame writes and fsyncs one WAL frame. Caller holds writeMu.
func (s *Store) commitFrame(f *walFrame) error {
	if s.wal == nil {
		if err := s.openWALLocked(); err != nil {
			return err
		}
	}
	payload, err := encodeFramePayload(f)
	if err != nil {
		return err
	}
	if err := s.wal.append(payload); err != nil {
		return err
	}
	s.walBytes += int64(len(payload)) + walFrameLen
	s.walOff = s.wal.size
	s.seq = f.Seq + 1
	return nil
}

func (s *Store) openWALLocked() error {
	if s.walID == 0 {
		s.walID = 1
	}
	w, err := openWAL(s.dir, s.walID, s.walOff)
	if err != nil {
		return err
	}
	s.wal = w
	return nil
}

// rotateWALLocked starts a fresh WAL file after a checkpoint has captured the
// previous one's offset.
func (s *Store) rotateWALLocked() error {
	if s.wal != nil {
		if err := s.wal.close(); err != nil {
			return err
		}
		s.wal = nil
	}
	if s.walID != 0 {
		_ = os.Remove(walPath(s.dir, s.walID-1))
	}
	s.walID++
	s.walOff = 0
	if err := os.MkdirAll(filepath.Join(s.dir, "wal"), 0o755); err != nil {
		return err
	}
	w, err := openWAL(s.dir, s.walID, 0)
	if err != nil {
		return err
	}
	s.wal = w
	return nil
}

// checkpointLocked snapshots current metadata to disk and rotates the WAL.
func (s *Store) checkpointLocked() error {
	cp := &checkpointState{
		Seq:         s.nextSeqLocked(),
		WALID:       s.walID,
		WALOffset:   s.walOff,
		NextVersion: s.nextVersion,
		NextOrder:   s.nextOrder,
		NextSegID:   s.nextSegID,
		Groups:      append([]string(nil), s.groups...),
		Retracted:   s.retracted.list(),
	}
	for _, st := range s.segs {
		cp.Segments = append(cp.Segments, st.meta.clone())
	}
	for _, v := range s.versions {
		cp.Versions = append(cp.Versions, versionState{
			Version: v.version, CreatedUnix: v.createdUnix, Cumulative: append([]int64(nil), v.gcounts...),
		})
	}
	for _, d := range s.dedup {
		cp.Dedup = append(cp.Dedup, dedupRecord{
			BizID: d.BizID, Kind: d.Kind.String(), Digest: d.Digest,
			Version: d.Version, Count: d.Count, Hidden: d.Hidden, Requested: d.Requested,
		})
	}
	sort.Slice(cp.Dedup, func(i, j int) bool { return cp.Dedup[i].BizID < cp.Dedup[j].BizID })
	if err := writeCheckpoint(s.dir, cp); err != nil {
		return err
	}
	// The checkpoint now covers everything through WALOffset. Rotating makes
	// the previous file sealed and reclaimable.
	if err := s.rotateWALLocked(); err != nil {
		return err
	}
	s.walBytes = 0
	s.lastCheckpoint = time.Now()
	return nil
}
