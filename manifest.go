package lsm

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"sync"
)

const manifestName = "MANIFEST"

const (
	manCreateCF byte = 1
	manDropCF   byte = 2
	manVersion  byte = 3
)

// manRecord is one durable metadata operation. Version edits carry the files
// added and removed in a single record, so recovery installs a complete
// version transition.
type manRecord struct {
	Cmd     byte       `json:"c"`
	CFID    uint64     `json:"id,omitempty"`
	Name    string     `json:"n,omitempty"`
	Added   []FileMeta `json:"add,omitempty"`
	Removed []uint64   `json:"rm,omitempty"`
}

// Manifest is an append-only CRC-framed log of metadata records. Appends are
// fsynced; a torn or corrupt tail is truncated during Open.
type Manifest struct {
	path string
	mu   sync.Mutex
	f    *os.File
}

func openManifest(path string) (*Manifest, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &Manifest{path: path, f: f}, nil
}

func (m *Manifest) append(rec manRecord) error {
	payload, err := json.Marshal(rec)
	if err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, err := m.f.Write(encodeFrame(payload)); err != nil {
		return err
	}
	return m.f.Sync()
}

// truncateTo discards bytes after validEnd (torn/corrupt tail).
func (m *Manifest) truncateTo(validEnd int64) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.f.Truncate(validEnd); err != nil {
		return err
	}
	return m.f.Sync()
}

func (m *Manifest) close() error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.f == nil {
		return nil
	}
	err := m.f.Close()
	m.f = nil
	return err
}

// scanManifest replays intact manifest frames. It returns the scan result.
func scanManifest(path string, fn func(manRecord) error) (*frameScanResult, error) {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return &frameScanResult{ValidEnd: 0, BadOffset: -1}, nil
		}
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	return scanFrames(f, st.Size(), func(p []byte) error {
		var rec manRecord
		if err := json.Unmarshal(p, &rec); err != nil {
			return err
		}
		return fn(rec)
	})
}

func cfDir(root string, cfID uint64) string {
	return filepath.Join(root, "cf", strconv.FormatUint(cfID, 10))
}
