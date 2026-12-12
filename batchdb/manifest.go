package batchdb

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// manifest is the single source of truth for the current version: the table
// files it references, and the WAL segments that back unflushed memtables.
type manifest struct {
	FormatVersion int           `json:"format_version"`
	NextFile      uint64        `json:"next_file"`
	Tables        []tableRecord `json:"tables"`
	// LastBase is the newest base sequence covered by Tables or WAL.
	LastBase uint64 `json:"last_base"`
}

type tableRecord struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Entries uint64 `json:"entries"`
	Level   int    `json:"level"`
	// Oldest/Newest hold the sequence range; 0 means "not tracked".
	Oldest uint64 `json:"oldest_seq"`
	Newest uint64 `json:"newest_seq"`
}

const manifestName = "MANIFEST.json"

func loadManifest(dir string) (*manifest, error) {
	b, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		return nil, err
	}
	var m manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, ErrCorrupt
	}
	if m.FormatVersion != 1 {
		return nil, ErrCorrupt
	}
	return &m, nil
}

// saveManifest writes the manifest atomically: temporary file, fsync, rename,
// fsync of the directory.
func saveManifest(dir string, m *manifest) error {
	b, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "MANIFEST.json.tmp")
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(dir, manifestName)); err != nil {
		return err
	}
	return syncDir(dir)
}
