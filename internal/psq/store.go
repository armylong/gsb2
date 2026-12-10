package psq

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// ErrConflict is returned when a new record reuses a sequence number or
// PhotoID but carries different bytes.  Callers (notably batch ingest) treat
// it as a per-item failure and continue with the next input.
var ErrConflict = errors.New("psq: record identity conflict")

// Archive is a read-only handle to one PSQ file with an in-memory index of
// committed records.  The index is metadata only; photo bytes are always read
// on demand through bounded streaming copies.
type Archive struct {
	path    string
	f       *os.File
	result  *ScanResult
	header  Header
	records []*Record // physical (scan) order
	ordered []*Record // sequence order
	bySeq   map[uint64]*Record
}

// OpenArchive scans and indexes a PSQ file.  Damaged regions are reported in
// the scan result; complete records are still indexed.
func OpenArchive(path string) (*Archive, error) {
	res, err := ScanFile(path, DefaultScanOptions())
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	a := &Archive{
		path:    path,
		f:       f,
		result:  res,
		bySeq:   make(map[uint64]*Record),
		records: append([]*Record(nil), res.Records...),
		ordered: append([]*Record(nil), res.Records...),
	}
	if res.Header != nil {
		a.header = *res.Header
	}
	sortRecords(a.ordered)
	for _, r := range a.ordered {
		a.bySeq[r.Seq] = r
	}
	return a, nil
}

// Close releases the underlying file handle.
func (a *Archive) Close() error { return a.f.Close() }

// Path returns the archive file path.
func (a *Archive) Path() string { return a.path }

// Header returns the decoded shoot header (zero value if the header is
// missing or unreadable).
func (a *Archive) Header() Header { return a.header }

// ScanResult exposes the full scan including diagnostics.
func (a *Archive) ScanResult() *ScanResult { return a.result }

// Diagnostics returns all diagnostics collected while opening.
func (a *Archive) Diagnostics() []Diagnostic { return a.result.Diagnostics }

// Records returns the committed records sorted by sequence number (then
// offset).  The returned slice is a copy; the Record pointers are shared.
func (a *Archive) Records() []*Record {
	out := make([]*Record, len(a.ordered))
	copy(out, a.ordered)
	return out
}

// RecordBySeq returns the record with the given shoot-local sequence number.
func (a *Archive) RecordBySeq(seq uint64) (*Record, bool) {
	r, ok := a.bySeq[seq]
	return r, ok
}

func sortRecords(rs []*Record) {
	sort.SliceStable(rs, func(i, j int) bool {
		if rs[i].Seq != rs[j].Seq {
			return rs[i].Seq < rs[j].Seq
		}
		return rs[i].StartOffset < rs[j].StartOffset
	})
}

// exportTo streams one record's raw payload to dst using buf (at least
// MaxDataChunk bytes).  Block CRCs and the record SHA-256 are verified.
func (a *Archive) exportTo(rec *Record, dst io.Writer, buf []byte) error {
	length := rec.EndOffset - rec.StartOffset
	if length <= 0 {
		return fmt.Errorf("psq: record #%d has invalid offsets [%d,%d)", rec.Seq, rec.StartOffset, rec.EndOffset)
	}
	sr := io.NewSectionReader(a.f, rec.StartOffset, length)
	return extractPayload(sr, rec, dst, buf)
}

// ExportTo writes one record's raw bytes to dst.
func (a *Archive) ExportTo(rec *Record, dst io.Writer) error {
	return a.exportTo(rec, dst, make([]byte, MaxDataChunk))
}

// ExportReport summarises an ExportDir run.
type ExportReport struct {
	Dir     string          `json:"dir"`
	ShootID string          `json:"shoot_id"`
	Files   []manifestEntry `json:"files"`
	Bytes   int64           `json:"bytes"`
}

// ExportDir exports the given sequence numbers (all records when seqs is
// empty) into dir using deterministic file names and a manifest.  Every
// byte is streamed through a 1 MiB buffer; no photo is fully buffered.
func (a *Archive) ExportDir(dir string, seqs []uint64) (*ExportReport, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	chosen, err := a.choose(seqs)
	if err != nil {
		return nil, err
	}
	rep := &ExportReport{Dir: dir, ShootID: a.header.ShootID, Files: []manifestEntry{}}
	manifest := exportManifest{Format: "PSQ-EXPORT", Version: 1, ShootID: a.header.ShootID,
		Order: "sequence-ascending", Photos: []manifestEntry{}}
	buf := make([]byte, MaxDataChunk)
	for _, rec := range chosen {
		name := PhotoFileName(rec)
		full := filepath.Join(dir, name)
		out, err := os.OpenFile(full, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return nil, fmt.Errorf("create %s: %w", full, err)
		}
		if err := a.exportTo(rec, out, buf); err != nil {
			out.Close()
			return nil, fmt.Errorf("export #%d: %w", rec.Seq, err)
		}
		if err := out.Close(); err != nil {
			return nil, err
		}
		entry := manifestEntry{Seq: rec.Seq, PhotoID: rec.PhotoID, File: name,
			ContentType: rec.ContentType, Size: rec.Size, SHA256: rec.SHA256}
		manifest.Photos = append(manifest.Photos, entry)
		rep.Files = append(rep.Files, entry)
		rep.Bytes += rec.Size
	}
	mb, err := writeJSON(manifest)
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "export-manifest.json"), mb, 0o644); err != nil {
		return nil, err
	}
	return rep, nil
}

func (a *Archive) choose(seqs []uint64) ([]*Record, error) {
	if len(seqs) == 0 {
		return a.Records(), nil
	}
	out := make([]*Record, 0, len(seqs))
	for _, seq := range seqs {
		r, ok := a.bySeq[seq]
		if !ok {
			return nil, fmt.Errorf("psq: shoot %q has no photo with sequence %d", a.header.ShootID, seq)
		}
		out = append(out, r)
	}
	sortRecords(out)
	return out, nil
}

// PreviewResult summarises a bounded-memory middle preview.
type PreviewResult struct {
	Dir         string          `json:"dir"`
	MiddleCount int             `json:"middle_count"`
	StartIndex  int             `json:"start_index"`
	FirstSeq    uint64          `json:"first_seq"`
	LastSeq     uint64          `json:"last_seq"`
	Files       []manifestEntry `json:"files"`
	TotalBytes  int64           `json:"total_bytes"`
	BufferBytes int             `json:"buffer_bytes"`
}

// MiddleSelection returns the zero-based indices of the n central records in
// sequence order.  For total==26,n==3 this yields [11,12,13].
func MiddleSelection(total, n int) (start int, ok bool) {
	if n <= 0 || total < n {
		return 0, false
	}
	return (total - n) / 2, true
}

// PreviewMiddle streams the n central photos into dir.  Only the metadata
// index and one reusable 1 MiB copy buffer are resident; photo bytes are
// never loaded whole.
func (a *Archive) PreviewMiddle(n int, dir string) (*PreviewResult, error) {
	total := len(a.ordered)
	start, ok := MiddleSelection(total, n)
	if !ok {
		return nil, fmt.Errorf("psq: shoot has %d committed photos; cannot select middle %d", total, n)
	}
	chosen := make([]*Record, n)
	copy(chosen, a.ordered[start:start+n])
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	res := &PreviewResult{Dir: dir, MiddleCount: n, StartIndex: start,
		BufferBytes: MaxDataChunk, Files: []manifestEntry{}}
	manifest := exportManifest{Format: "PSQ-PREVIEW", Version: 1, ShootID: a.header.ShootID,
		Order: "middle-sequence-ascending", Photos: []manifestEntry{}}
	buf := make([]byte, MaxDataChunk)
	for _, rec := range chosen {
		name := PhotoFileName(rec)
		out, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return nil, err
		}
		if err := a.exportTo(rec, out, buf); err != nil {
			out.Close()
			return nil, fmt.Errorf("preview #%d: %w", rec.Seq, err)
		}
		if err := out.Close(); err != nil {
			return nil, err
		}
		e := manifestEntry{Seq: rec.Seq, PhotoID: rec.PhotoID, File: name,
			ContentType: rec.ContentType, Size: rec.Size, SHA256: rec.SHA256}
		manifest.Photos = append(manifest.Photos, e)
		res.Files = append(res.Files, e)
		res.TotalBytes += rec.Size
		if res.FirstSeq == 0 {
			res.FirstSeq = rec.Seq
		}
		res.LastSeq = rec.Seq
	}
	mb, err := writeJSON(manifest)
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(dir, "preview-manifest.json"), mb, 0o644); err != nil {
		return nil, err
	}
	return res, nil
}

// PhotoInput is one photo payload handed to Store.Add.  SHA256 may be
// precomputed by the caller (for file ingestion); when empty and Reader is a
// seeker the store hashes for content deduplication before appending.
type PhotoInput struct {
	Reader io.Reader
	Size   int64
	SHA256 string
}

// AddOptions identifies a record.  Seq==0 asks the store to assign
// max(seq)+1.
type AddOptions struct {
	Seq         uint64
	PhotoID     string
	ContentType string
	Annotations []KV
}

// AddOutcome reports whether a record was appended or recognised as a resend.
type AddOutcome struct {
	Status   string  `json:"status"` // "added" or "duplicate"
	Reason   string  `json:"reason,omitempty"`
	Record   *Record `json:"record"`
	Existing *Record `json:"existing,omitempty"`
}

// Store is a read-write PSQ archive with idempotent ingestion.
type Store struct {
	*Archive
	wf        *os.File
	photoByID map[string]*Record
	hashByHex map[string]*Record
}

// CreateStore creates a new archive file with its preamble and shoot header.
// It fails if the path already exists.
func CreateStore(path, shootID string, createdAt time.Time, note string) (*Store, error) {
	if shootID == "" {
		return nil, fmt.Errorf("psq: shoot id is required")
	}
	if _, err := os.Stat(path); err == nil {
		return nil, fmt.Errorf("psq: archive %s already exists", path)
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return nil, err
	}
	w := NewWriter(f)
	if err := w.WritePreamble(); err != nil {
		f.Close()
		return nil, err
	}
	if err := w.WriteShootHeader(Header{ShootID: shootID, CreatedAt: createdAt.UTC(), Note: note}); err != nil {
		f.Close()
		return nil, err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return nil, err
	}
	if err := f.Close(); err != nil {
		return nil, err
	}
	return OpenStore(path)
}

// OpenStore opens an existing archive for reading and appending.
func OpenStore(path string) (*Store, error) {
	a, err := OpenArchive(path)
	if err != nil {
		return nil, err
	}
	wf, err := os.OpenFile(path, os.O_RDWR, 0o644)
	if err != nil {
		a.Close()
		return nil, err
	}
	s := &Store{Archive: a, wf: wf, photoByID: make(map[string]*Record), hashByHex: make(map[string]*Record)}
	for _, r := range a.ordered {
		if r.PhotoID != "" {
			s.photoByID[r.PhotoID] = r
		}
		if r.SHA256 != "" {
			s.hashByHex[r.SHA256] = r
		}
	}
	return s, nil
}

// OpenOrCreateStore opens path if it exists, otherwise creates it with the
// given shoot metadata.  When shootID is non-empty and the existing archive
// belongs to a different shoot, it returns an error so two shoots can never
// be mixed into one sequence file.
func OpenOrCreateStore(path, shootID string, createdAt time.Time) (*Store, error) {
	if _, err := os.Stat(path); err == nil {
		st, err := OpenStore(path)
		if err != nil {
			return nil, err
		}
		if shootID != "" && st.Header().ShootID != shootID {
			got := st.Header().ShootID
			_ = st.Close()
			return nil, fmt.Errorf("psq: archive %s belongs to shoot %q, requested %q", path, got, shootID)
		}
		return st, nil
	} else if !os.IsNotExist(err) {
		return nil, err
	}
	return CreateStore(path, shootID, createdAt, "")
}

// Sync flushes appended bytes to stable storage.
func (s *Store) Sync() error { return s.wf.Sync() }

// Close closes both the read and write handles.
func (s *Store) Close() error {
	err1 := s.wf.Close()
	err2 := s.Archive.Close()
	if err1 != nil {
		return err1
	}
	return err2
}

func (s *Store) nextSeq() uint64 {
	var max uint64
	for seq := range s.bySeq {
		if seq > max {
			max = seq
		}
	}
	return max + 1
}

// Add appends one photo unless it is a resend.  Duplicates are detected by
// PhotoID, sequence number or payload SHA-256 and reported without writing.
// Reusing an identity with different content returns ErrConflict.
func (s *Store) Add(in PhotoInput, opt AddOptions) (*AddOutcome, error) {
	if in.Reader == nil {
		return nil, fmt.Errorf("psq: payload reader is required")
	}
	if opt.Seq == 0 {
		opt.Seq = s.nextSeq()
	}
	if opt.PhotoID == "" {
		opt.PhotoID = fmt.Sprintf("%s-%06d", s.header.ShootID, opt.Seq)
	}
	hashHex := in.SHA256
	if hashHex == "" {
		if sr, ok := in.Reader.(io.ReadSeeker); ok {
			h := sha256.New()
			if _, err := io.Copy(h, sr); err != nil {
				return nil, err
			}
			if _, err := sr.Seek(0, io.SeekStart); err != nil {
				return nil, err
			}
			hashHex = fmt.Sprintf("%x", h.Sum(nil))
		}
	}

	// Identity / duplicate checks, in precedence order.
	if existing := s.photoByID[opt.PhotoID]; existing != nil {
		if sameRecord(existing, opt.Seq, hashHex) {
			return &AddOutcome{Status: "duplicate", Reason: "photo_id", Record: existing, Existing: existing}, nil
		}
		return nil, fmt.Errorf("%w: photo_id %q already belongs to seq %d", ErrConflict, opt.PhotoID, existing.Seq)
	}
	if existing := s.bySeq[opt.Seq]; existing != nil {
		if sameRecord(existing, opt.Seq, hashHex) {
			return &AddOutcome{Status: "duplicate", Reason: "seq", Record: existing, Existing: existing}, nil
		}
		return nil, fmt.Errorf("%w: seq %d already exists as %q with different bytes", ErrConflict, opt.Seq, existing.PhotoID)
	}
	if hashHex != "" {
		if existing := s.hashByHex[hashHex]; existing != nil {
			return &AddOutcome{Status: "duplicate", Reason: "content", Record: existing, Existing: existing}, nil
		}
	}

	end, err := s.wf.Seek(0, io.SeekEnd)
	if err != nil {
		return nil, err
	}
	wr := NewWriterAt(s.wf, end)
	rec, err := wr.WriteRecord(RecordSpec{
		Seq: opt.Seq, PhotoID: opt.PhotoID, ContentType: opt.ContentType,
		Annotations: append([]KV(nil), opt.Annotations...),
	}, in.Reader)
	if err != nil {
		return nil, err
	}
	// The writer computed the hash while streaming; prefer the observed hash.
	if rec.SHA256 != "" {
		hashHex = rec.SHA256
	}

	s.result.Records = append(s.result.Records, rec)
	s.records = append(s.records, rec)
	s.ordered = append(s.ordered, rec)
	sortRecords(s.ordered)
	s.bySeq[rec.Seq] = rec
	s.photoByID[rec.PhotoID] = rec
	s.hashByHex[rec.SHA256] = rec
	return &AddOutcome{Status: "added", Record: rec}, nil
}

func sameRecord(r *Record, seq uint64, hashHex string) bool {
	if r.Seq != seq {
		return false
	}
	if hashHex != "" && r.SHA256 != "" {
		return r.SHA256 == hashHex
	}
	return true
}
