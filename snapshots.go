package relib

import (
	"errors"

	"relib/internal/codes"
	"relib/internal/manifest"
	"relib/internal/wal"
)

const (
	snapOpCreate = "create"
	snapOpDelete = "delete"
)

type snapshotEvent struct {
	Op   string            `json:"op"`
	Name string            `json:"name,omitempty"`
	Snap manifest.Snapshot `json:"snap,omitempty"`
}

type gcEventLog struct {
	Event                 manifest.GCEvent `json:"event"`
	InvalidatedSnapshotID uint64           `json:"invalidated_snapshot_id,omitempty"`
}

// SaveSnapshot pins the current committed view under name, remembering a jump
// location so a reader can reopen straight at a book/volume/page later.
func (s *Store) SaveSnapshot(name string, jump Location) (manifest.Snapshot, error) {
	if _, err := locToKey(jump); err != nil {
		return manifest.Snapshot{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return manifest.Snapshot{}, ErrClosed
	}
	if _, exists := s.man.SnapshotByName(name); exists {
		return manifest.Snapshot{}, errors.New("relib: snapshot name already exists: " + name)
	}
	snap := manifest.Snapshot{
		ID:        s.man.NextSnapshot,
		Name:      name,
		Seq:       s.man.NextSeq - 1,
		BookID:    jump.BookID,
		VolumeID:  jump.VolumeID,
		Page:      jump.Page,
		Slot:      jump.Slot,
		Kind:      jump.Kind,
		CreatedAt: s.opts.NowUnix(),
	}
	s.man.NextSnapshot++
	if err := s.wal.Append(wal.Frame{Type: wal.TypeSnapshot, Seq: snap.Seq, Payload: encodeJSON(snapshotEvent{Op: snapOpCreate, Snap: snap})}); err != nil {
		return manifest.Snapshot{}, err
	}
	s.man.Snapshots = append(s.man.Snapshots, snap)
	if err := s.persistManifestLocked(); err != nil {
		return manifest.Snapshot{}, err
	}
	return snap, nil
}

// DeleteSnapshot releases a named reading view.
func (s *Store) DeleteSnapshot(name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	if _, ok := s.man.SnapshotByName(name); !ok {
		return ErrNoSuchSnapshot
	}
	if err := s.wal.Append(wal.Frame{Type: wal.TypeSnapshot, Payload: encodeJSON(snapshotEvent{Op: snapOpDelete, Name: name})}); err != nil {
		return err
	}
	n := s.man.Snapshots[:0]
	for _, sp := range s.man.Snapshots {
		if sp.Name != name {
			n = append(n, sp)
		}
	}
	s.man.Snapshots = n
	return s.persistManifestLocked()
}

// ListSnapshots returns all named reading views with their health and jump
// bookmark.
func (s *Store) ListSnapshots() []manifest.Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]manifest.Snapshot, len(s.man.Snapshots))
	copy(out, s.man.Snapshots)
	return out
}

// InvalidateSnapshot marks a named reading view as expired at the given GC
// watermark. After this, reopening the view fails with SnapshotInvalidError,
// which reports exactly where (which watermark) the old version expired. The
// decision is recorded in both the WAL and the manifest, so it survives
// restart.
func (s *Store) InvalidateSnapshot(name string, watermark uint64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return ErrClosed
	}
	idx := -1
	for i := range s.man.Snapshots {
		if s.man.Snapshots[i].Name == name {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ErrNoSuchSnapshot
	}
	s.man.Snapshots[idx].InvalidAt = watermark
	s.man.Snapshots[idx].InvalidReason = "gc-watermark"
	ev := manifest.GCEvent{
		ID:        s.man.NextGC,
		AtUnix:    s.opts.NowUnix(),
		Watermark: watermark,
	}
	s.man.NextGC++
	s.man.GCHistory = append(s.man.GCHistory, ev)
	payload := encodeJSON(gcEventLog{Event: ev, InvalidatedSnapshotID: s.man.Snapshots[idx].ID})
	if err := s.wal.Append(wal.Frame{Type: wal.TypeGC, Seq: watermark, Payload: payload}); err != nil {
		return err
	}
	return s.persistManifestLocked()
}

// OpenReader opens a long-lived reading session on a named snapshot. The
// returned Reader is fixed at the snapshot's sequence and also acts as a GC
// pin until Close is called.
func (s *Store) OpenReader(snapshotName string) (*Reader, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	snap, ok := s.man.SnapshotByName(snapshotName)
	if !ok {
		return nil, ErrNoSuchSnapshot
	}
	if snap.InvalidAt != 0 {
		return nil, &SnapshotInvalidError{Name: snapshotName, Watermark: snap.InvalidAt, Seq: snap.Seq}
	}
	id := s.nextReader
	s.nextReader++
	s.readers[id] = &readerSession{id: id, seq: snap.Seq}
	return &Reader{store: s, id: id, snap: snap}, nil
}

// OpenReaderAt opens an unnamed, pinned reading session at an arbitrary
// committed sequence.
func (s *Store) OpenReaderAt(seq uint64) (*Reader, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil, ErrClosed
	}
	if seq >= s.man.NextSeq {
		return nil, errors.New("relib: reader sequence beyond committed view")
	}
	id := s.nextReader
	s.nextReader++
	s.readers[id] = &readerSession{id: id, seq: seq}
	snap := manifest.Snapshot{ID: id, Seq: seq}
	return &Reader{store: s, id: id, snap: snap, unnamed: true}, nil
}

// Reader is a fixed-sequence reading session.
type Reader struct {
	store   *Store
	id      uint64
	snap    manifest.Snapshot
	unnamed bool
	closed  bool
}

// Seq returns the pinned commit sequence.
func (r *Reader) Seq() uint64 { return r.snap.Seq }

// Jump returns the bookmark stored with the snapshot.
func (r *Reader) Jump() Location {
	return Location{BookID: r.snap.BookID, VolumeID: r.snap.VolumeID, Page: r.snap.Page, Slot: r.snap.Slot, Kind: r.snap.Kind}
}

// Get reads at the pinned view.
func (r *Reader) Get(loc Location) (Entry, error) { return r.store.GetAt(r.snap.Seq, loc) }

// Range reads at the pinned view.
func (r *Reader) Range(start, end Location) ([]Entry, error) {
	return r.store.RangeAt(r.snap.Seq, start, end)
}

// Close releases the GC pin.
func (r *Reader) Close() error {
	r.store.mu.Lock()
	defer r.store.mu.Unlock()
	if r.closed {
		return nil
	}
	r.closed = true
	delete(r.store.readers, r.id)
	return nil
}

// SnapshotInvalidError identifies a reading view whose data was collected.
type SnapshotInvalidError struct {
	Name      string
	Seq       uint64
	Watermark uint64
}

func (e *SnapshotInvalidError) Error() string {
	return "relib: snapshot " + e.Name + " invalidated: GC watermark " + uitoa(e.Watermark) + " covers seq " + uitoa(e.Seq)
}

// Unwrap lets errors.Is(err, ErrInvalidSnapshot) match this typed error.
func (e *SnapshotInvalidError) Unwrap() error { return ErrInvalidSnapshot }

func uitoa(x uint64) string {
	if x == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for x > 0 {
		i--
		buf[i] = byte('0' + x%10)
		x /= 10
	}
	return string(buf[i:])
}

var _ = codes.KindText
