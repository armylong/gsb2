// Package manifest persists the authoritative database metadata: table list,
// durable sequence high-water mark, named reading snapshots and the garbage
// collection ledger. It is rewritten atomically (temp file + rename + fsync),
// so a crash can never leave a half-written manifest.
package manifest

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// Table describes one SSTable on disk.
type Table struct {
	ID     uint64 `json:"id"`
	File   string `json:"file"`
	MinSeq uint64 `json:"min_seq"`
	MaxSeq uint64 `json:"max_seq"`
}

// Snapshot is a named, pinned reading view.
type Snapshot struct {
	ID        uint64 `json:"id"`
	Name      string `json:"name"`
	Seq       uint64 `json:"seq"`
	BookID    uint64 `json:"book_id"`
	VolumeID  uint32 `json:"volume_id"`
	Page      uint32 `json:"page"`
	Slot      uint32 `json:"slot"`
	Kind      byte   `json:"kind"`
	CreatedAt int64  `json:"created_at"`
	// InvalidAt is the GC watermark after which no version at or below this
	// snapshot remains readable; zero while the snapshot is healthy.
	InvalidAt     uint64 `json:"invalid_at,omitempty"`
	InvalidReason string `json:"invalid_reason,omitempty"`
}

// GCEvent records one old-version garbage collection pass.
type GCEvent struct {
	ID              uint64 `json:"id"`
	AtUnix          int64  `json:"at_unix"`
	Watermark       uint64 `json:"watermark"`
	VersionsRemoved int64  `json:"versions_removed"`
	BytesReclaimed  int64  `json:"bytes_reclaimed"`
}

// Manifest is the full on-disk metadata document.
type Manifest struct {
	Version      int        `json:"version"`
	NextSeq      uint64     `json:"next_seq"`
	NextTxnID    uint64     `json:"next_txn_id"`
	NextSnapshot uint64     `json:"next_snapshot"`
	NextGC       uint64     `json:"next_gc"`
	Tables       []Table    `json:"tables"`
	Snapshots    []Snapshot `json:"snapshots"`
	GCHistory    []GCEvent  `json:"gc_history"`
	LastFlushSeq uint64     `json:"last_flush_seq"`
}

const currentVersion = 1

// New returns an empty manifest.
func New() *Manifest {
	return &Manifest{Version: currentVersion, NextSeq: 1, NextTxnID: 1, NextSnapshot: 1, NextGC: 1}
}

// Load reads and validates the manifest at path; ErrNotExist if absent.
var ErrNotExist = errors.New("manifest: not found")

func Load(path string) (*Manifest, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, ErrNotExist
	}
	if err != nil {
		return nil, err
	}
	m := New()
	if err := json.Unmarshal(data, m); err != nil {
		return nil, err
	}
	if m.Version != currentVersion {
		return nil, errors.New("manifest: unsupported version")
	}
	if m.Tables == nil {
		m.Tables = []Table{}
	}
	return m, nil
}

// Save atomically replaces the manifest file.
func (m *Manifest) Save(path string) error {
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	if err := syncFile(tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	return syncDir(filepath.Dir(path))
}

func syncFile(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// SnapshotByName looks up a reading snapshot by name.
func (m *Manifest) SnapshotByName(name string) (Snapshot, bool) {
	for i := range m.Snapshots {
		if m.Snapshots[i].Name == name {
			return m.Snapshots[i], true
		}
	}
	return Snapshot{}, false
}
