// Package calstore is a content-addressed store for calibration payload
// bundles. Blobs are named by the lowercase hex SHA-256 of their bytes, so
// identical calibration results deduplicate and reclamation only removes a
// hash once no retained calibration record references it.
package calstore

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
)

var shaRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

// Store manages the blobs directory.
type Store struct {
	dir string
}

// New opens (creating) the blob directory.
func New(root string) (*Store, error) {
	if err := os.MkdirAll(root, 0o755); err != nil {
		return nil, err
	}
	return &Store{dir: root}, nil
}

// Dir returns the blob directory.
func (s *Store) Dir() string { return s.dir }

// Hash returns the hex SHA-256 of data.
func Hash(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

func (s *Store) path(sha string) (string, error) {
	if !shaRe.MatchString(sha) {
		return "", fmt.Errorf("calstore: invalid blob hash %q", sha)
	}
	return filepath.Join(s.dir, sha+".blob"), nil
}

// Put stores data under its content hash. If the blob already exists the call
// is a no-op (the existing bytes are not rewritten).
func (s *Store) Put(sha string, data []byte) error {
	p, err := s.path(sha)
	if err != nil {
		return err
	}
	if _, err := os.Stat(p); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	tmp, err := os.CreateTemp(s.dir, ".blob-tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	keep := false
	defer func() {
		if !keep {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, p); err != nil {
		return err
	}
	keep = true
	if d, err := os.Open(s.dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

// Get returns the blob bytes.
func (s *Store) Get(sha string) ([]byte, error) {
	p, err := s.path(sha)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(p)
}

// Open opens a blob for streaming reads.
func (s *Store) Open(sha string) (*os.File, error) {
	p, err := s.path(sha)
	if err != nil {
		return nil, err
	}
	return os.Open(p)
}

// Exists reports whether the blob is present.
func (s *Store) Exists(sha string) bool {
	p, err := s.path(sha)
	if err != nil {
		return false
	}
	_, err = os.Stat(p)
	return err == nil
}

// Size returns the blob size, or -1 if absent.
func (s *Store) Size(sha string) int64 {
	p, err := s.path(sha)
	if err != nil {
		return -1
	}
	fi, err := os.Stat(p)
	if err != nil {
		return -1
	}
	return fi.Size()
}

// Remove deletes a blob. Removing a missing blob is not an error.
func (s *Store) Remove(sha string) error {
	p, err := s.path(sha)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// List returns the content hashes of all present blobs.
func (s *Store) List() ([]string, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || len(name) != 69 || name[64:] != ".blob" {
			continue
		}
		sha := name[:64]
		if shaRe.MatchString(sha) {
			out = append(out, sha)
		}
	}
	return out, nil
}

// Verify checks a blob's checksum against its name.
func (s *Store) Verify(sha string) error {
	f, err := s.Open(sha)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return err
	}
	got := hex.EncodeToString(h.Sum(nil))
	if got != sha {
		return fmt.Errorf("calstore: blob %s checksum mismatch (got %s)", sha, got)
	}
	return nil
}
