package psq

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ManifestPhoto is one entry in a device-produced shoot manifest.
type ManifestPhoto struct {
	Seq         uint64            `json:"seq"`
	File        string            `json:"file"`
	PhotoID     string            `json:"photo_id,omitempty"`
	ContentType string            `json:"content_type,omitempty"`
	SHA256      string            `json:"sha256,omitempty"`
	Size        int64             `json:"size,omitempty"`
	Annotations map[string]string `json:"annotations,omitempty"`
}

// Manifest describes one reproducible long (or short) shoot input set.
type Manifest struct {
	ShootID   string          `json:"shoot_id"`
	CreatedAt string          `json:"created_at,omitempty"`
	Note      string          `json:"note,omitempty"`
	Photos    []ManifestPhoto `json:"photos"`
}

// LoadManifest reads and validates a manifest JSON file.
func LoadManifest(path string) (*Manifest, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var m Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("parse manifest %s: %w", path, err)
	}
	if m.ShootID == "" {
		return nil, fmt.Errorf("manifest %s missing shoot_id", path)
	}
	if len(m.Photos) == 0 {
		return nil, fmt.Errorf("manifest %s has no photos", path)
	}
	return &m, nil
}

// CreatedAtTime parses the manifest creation time, falling back to the zero
// time (which the writer encodes as "unset").
func (m *Manifest) CreatedAtTime() time.Time {
	if m.CreatedAt == "" {
		return time.Time{}
	}
	if t, err := time.Parse(time.RFC3339, m.CreatedAt); err == nil {
		return t
	}
	if t, err := time.Parse("2006-01-02 15:04:05", m.CreatedAt); err == nil {
		return t
	}
	return time.Time{}
}

// ItemResult is one ingest outcome.
type ItemResult struct {
	Seq     uint64  `json:"seq"`
	File    string  `json:"file"`
	Status  string  `json:"status"` // added | duplicate | failed
	Reason  string  `json:"reason,omitempty"`
	PhotoID string  `json:"photo_id,omitempty"`
	Size    int64   `json:"size,omitempty"`
	SHA256  string  `json:"sha256,omitempty"`
	Record  *Record `json:"record,omitempty"`
	Error   string  `json:"error,omitempty"`
}

// IngestReport summarises a batch ingest.
type IngestReport struct {
	Archive     string       `json:"archive"`
	ShootID     string       `json:"shoot_id"`
	Items       []ItemResult `json:"items"`
	Diagnostics []Diagnostic `json:"diagnostics"`
	Added       int          `json:"added"`
	Duplicated  int          `json:"duplicated"`
	Failed      int          `json:"failed"`
}

// ParseSeqFilter parses expressions like "", "1-6", "1,3,7-9".  Empty means
// all sequences.
func ParseSeqFilter(expr string) (map[uint64]bool, error) {
	expr = strings.TrimSpace(expr)
	if expr == "" {
		return nil, nil
	}
	out := make(map[uint64]bool)
	for _, part := range strings.Split(expr, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if strings.Contains(part, "-") {
			bits := strings.SplitN(part, "-", 2)
			lo, err := strconv.ParseUint(strings.TrimSpace(bits[0]), 10, 64)
			if err != nil {
				return nil, fmt.Errorf("bad seq range %q: %w", part, err)
			}
			hi, err := strconv.ParseUint(strings.TrimSpace(bits[1]), 10, 64)
			if err != nil {
				return nil, fmt.Errorf("bad seq range %q: %w", part, err)
			}
			if lo == 0 || hi < lo {
				return nil, fmt.Errorf("bad seq range %q", part)
			}
			if hi-lo > 1_000_000 {
				return nil, fmt.Errorf("seq range %q too large", part)
			}
			for s := lo; s <= hi; s++ {
				out[s] = true
			}
		} else {
			s, err := strconv.ParseUint(part, 10, 64)
			if err != nil || s == 0 {
				return nil, fmt.Errorf("bad sequence %q", part)
			}
			out[s] = true
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("seq filter %q selected nothing", expr)
	}
	return out, nil
}

var leadingSeqRe = regexp.MustCompile(`^0*([0-9]+)`)

func seqFromFileName(name string) (uint64, bool) {
	stem := strings.TrimSuffix(name, filepath.Ext(name))
	m := leadingSeqRe.FindStringSubmatch(stem)
	if m == nil {
		return 0, false
	}
	n, err := strconv.ParseUint(m[1], 10, 64)
	if err != nil || n == 0 {
		return 0, false
	}
	return n, true
}

// sidecarMeta is the optional <photo>.meta.json description file.
type sidecarMeta struct {
	PhotoID     string            `json:"photo_id"`
	ContentType string            `json:"content_type"`
	Annotations map[string]string `json:"annotations"`
}

// IngestManifest ingests the photos listed in a manifest.  manifestPath is
// used to resolve relative File entries; seqFilter may select a subset for
// staged arrival simulations.  One bad entry is recorded and skipped; the
// batch continues.
func IngestManifest(st *Store, manifestPath string, seqFilter map[uint64]bool) (*IngestReport, error) {
	m, err := LoadManifest(manifestPath)
	if err != nil {
		return nil, err
	}
	baseDir := filepath.Dir(manifestPath)
	rep := &IngestReport{Archive: st.Path(), ShootID: m.ShootID, Items: []ItemResult{}}

	photos := append([]ManifestPhoto(nil), m.Photos...)
	sort.SliceStable(photos, func(i, j int) bool { return photos[i].Seq < photos[j].Seq })

	for _, mp := range photos {
		if seqFilter != nil && !seqFilter[mp.Seq] {
			continue
		}
		photoPath := mp.File
		if !filepath.IsAbs(photoPath) {
			photoPath = filepath.Join(baseDir, mp.File)
		}
		item := ingestOne(st, photoPath, AddOptions{
			Seq:         mp.Seq,
			PhotoID:     mp.PhotoID,
			ContentType: mp.ContentType,
			Annotations: stringMapToKVs(mp.Annotations),
		}, mp.SHA256, mp.Size, rep)
		rep.Items = append(rep.Items, item)
	}
	finalizeReport(rep)
	return rep, nil
}

// IngestDirectory ingests every regular photo file in dir whose name starts
// with a sequence number (e.g. 00001.jpg).  Optional sidecar files named
// <photo>.meta.json carry photo_id/content_type/annotations.
func IngestDirectory(st *Store, dir string, seqFilter map[uint64]bool) (*IngestReport, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	rep := &IngestReport{Archive: st.Path(), ShootID: st.Header().ShootID, Items: []ItemResult{}}
	var paths []string
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasSuffix(name, ".meta.json") || name == "manifest.json" {
			continue
		}
		if _, ok := seqFromFileName(name); !ok {
			continue
		}
		if seqFilter != nil {
			if seq, ok := seqFromFileName(name); ok && !seqFilter[seq] {
				continue
			}
		}
		paths = append(paths, filepath.Join(dir, name))
	}
	sort.Strings(paths)
	for _, p := range paths {
		seq, _ := seqFromFileName(filepath.Base(p))
		opts := AddOptions{Seq: seq, ContentType: contentTypeForPath(p)}
		if sm, err := loadSidecar(p + ".meta.json"); err == nil && sm != nil {
			if sm.PhotoID != "" {
				opts.PhotoID = sm.PhotoID
			}
			if sm.ContentType != "" {
				opts.ContentType = sm.ContentType
			}
			opts.Annotations = stringMapToKVs(sm.Annotations)
		}
		item := ingestOne(st, p, opts, "", 0, rep)
		rep.Items = append(rep.Items, item)
	}
	finalizeReport(rep)
	return rep, nil
}

func loadSidecar(path string) (*sidecarMeta, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var sm sidecarMeta
	if err := json.Unmarshal(b, &sm); err != nil {
		return nil, err
	}
	return &sm, nil
}

func stringMapToKVs(m map[string]string) []KV {
	if len(m) == 0 {
		return nil
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]KV, 0, len(keys))
	for _, k := range keys {
		out = append(out, KV{Key: k, Value: m[k]})
	}
	return out
}

func contentTypeForPath(p string) string {
	switch strings.ToLower(filepath.Ext(p)) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	case ".tiff", ".tif":
		return "image/tiff"
	case ".bmp":
		return "image/bmp"
	case ".photo", ".psraw":
		return "application/x-ps-photo"
	default:
		return "application/octet-stream"
	}
}

// hashFile streams a file and returns size and hex SHA-256.
func hashFile(path string) (int64, string, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

// ingestOne validates an optional expected hash/size, then adds the file to
// the store.  All failures become ItemResult(status=failed) plus a diagnostic
// carrying the file path and byte range; it never panics or aborts the batch.
func ingestOne(st *Store, path string, opts AddOptions, expectSHA string, expectSize int64, rep *IngestReport) ItemResult {
	item := ItemResult{Seq: opts.Seq, File: path}
	fi, err := os.Stat(path)
	if err != nil {
		item.Status = "failed"
		item.Error = err.Error()
		rep.Diagnostics = append(rep.Diagnostics, Diagnostic{
			Code: CodeInputMissing, Severity: SeverityError, File: path,
			RecordSeq: opts.Seq, OffsetStart: 0, OffsetEnd: 0, Message: err.Error(),
		})
		return item
	}
	size, sum, err := hashFile(path)
	if err != nil {
		item.Status = "failed"
		item.Error = err.Error()
		rep.Diagnostics = append(rep.Diagnostics, Diagnostic{
			Code: CodeInputUnreadable, Severity: SeverityError, File: path,
			RecordSeq: opts.Seq, OffsetStart: 0, OffsetEnd: fi.Size(), Message: err.Error(),
		})
		return item
	}
	item.Size = size
	item.SHA256 = sum

	if expectSize != 0 && expectSize != size {
		item.Status = "failed"
		item.Error = fmt.Sprintf("size mismatch: manifest says %d, file is %d", expectSize, size)
		rep.Diagnostics = append(rep.Diagnostics, Diagnostic{
			Code: CodeInputIntegrity, Severity: SeverityError, File: path,
			ShootID: st.Header().ShootID, RecordSeq: opts.Seq,
			OffsetStart: 0, OffsetEnd: size,
			Message: item.Error,
		})
		return item
	}
	if expectSHA != "" && !strings.EqualFold(expectSHA, sum) {
		item.Status = "failed"
		item.Error = fmt.Sprintf("sha256 mismatch: manifest says %s, computed %s", expectSHA, sum)
		rep.Diagnostics = append(rep.Diagnostics, Diagnostic{
			Code: CodeInputIntegrity, Severity: SeverityError, File: path,
			ShootID: st.Header().ShootID, RecordSeq: opts.Seq,
			OffsetStart: 0, OffsetEnd: size,
			Message: item.Error,
		})
		return item
	}

	f, err := os.Open(path)
	if err != nil {
		item.Status = "failed"
		item.Error = err.Error()
		return item
	}
	defer f.Close()
	out, err := st.Add(PhotoInput{Reader: f, Size: size, SHA256: sum}, opts)
	if err != nil {
		item.Status = "failed"
		item.Error = err.Error()
		code := CodeInputUnreadable
		if errors.Is(err, ErrConflict) {
			code = CodeConflict
		}
		rep.Diagnostics = append(rep.Diagnostics, Diagnostic{
			Code: code, Severity: SeverityError, File: path,
			ShootID: st.Header().ShootID, RecordSeq: opts.Seq,
			OffsetStart: 0, OffsetEnd: size, Message: err.Error(),
		})
		return item
	}
	item.Status = out.Status
	item.Reason = out.Reason
	item.Record = out.Record
	item.PhotoID = out.Record.PhotoID
	if out.Status == "duplicate" {
		rep.Diagnostics = append(rep.Diagnostics, Diagnostic{
			Code: CodeDuplicateRecord, Severity: SeverityInfo, File: path,
			ShootID: st.Header().ShootID, RecordSeq: out.Record.Seq, PhotoID: out.Record.PhotoID,
			OffsetStart: out.Record.StartOffset, OffsetEnd: out.Record.EndOffset,
			Message: fmt.Sprintf("resend detected (%s); existing photo #%d unchanged", out.Reason, out.Record.Seq),
		})
	}
	return item
}

func finalizeReport(rep *IngestReport) {
	for _, it := range rep.Items {
		switch it.Status {
		case "added":
			rep.Added++
		case "duplicate":
			rep.Duplicated++
		case "failed":
			rep.Failed++
		}
	}
}
