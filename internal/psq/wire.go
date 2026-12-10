// Package psq implements the local Photo Sequence (PSQ) container format.
//
// A PSQ file is an append-only sequence of CRC-protected blocks.  The file
// starts with a fixed preamble, followed by a shoot header block and zero or
// more photo records.  A photo record is:
//
//	RecordBegin -> Annotations? -> Data* -> RecordEnd
//
// A record is only considered visible once its RecordEnd block has been read
// and validated.  A half-written record at the tail (or a damaged record in
// the middle) therefore never occupies a sequence number and never prevents
// the already committed records from being browsed or exported.
//
// All integers are little-endian.
package psq

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"hash/crc32"
	"io"
	"strings"
	"time"
)

// Format identity.
const (
	// Magic is the 8-byte file preamble magic.  The trailing "01" is the
	// format major version in ASCII; the binary version field follows.
	Magic = "PSQSEQ01"

	// FormatVersion is the supported binary format version.
	FormatVersion uint16 = 1

	// BlockMagic prefixes every block so a scanner can resynchronise after
	// losing frame alignment.
	BlockMagic = "PSB1"

	// PreambleSize is 8 (magic) + 2 (version) + 2 (reserved).
	PreambleSize = 12

	// BlockHeaderSize is 4 (magic) + 2 (type) + 2 (flags) + 4 (length).
	BlockHeaderSize = 12

	// CRCTrailerSize is the trailing CRC-32/IEEE field.
	CRCTrailerSize = 4

	// MaxDataChunk is the maximum payload of a Data block.  Keeping data
	// chunks at 1 MiB bounds every streaming buffer used by readers and
	// exporters.
	MaxDataChunk = 1 << 20

	// MaxMetaPayload caps metadata block payloads so a bogus length field can
	// never trigger a huge allocation.
	MaxMetaPayload = 1 << 24 // 16 MiB
)

// Block types.
const (
	BlockShootHeader uint16 = 0x0001
	BlockAnnotations uint16 = 0x0002
	BlockRecordBegin uint16 = 0x0010
	BlockData        uint16 = 0x0020
	BlockRecordEnd   uint16 = 0x0011
)

// TLV tags used inside ShootHeader and RecordBegin/RecordEnd payloads.
const (
	TagShootID       uint16 = 1
	TagCreatedAtNano uint16 = 2
	TagShootNote     uint16 = 3
	TagFormatOptions uint16 = 4
	TagSeq           uint16 = 1
	TagPhotoID       uint16 = 2
	TagContentType   uint16 = 3
	TagRecordFlags   uint16 = 4
	TagPayloadSize   uint16 = 1
	TagPayloadSHA256 uint16 = 2
	TagChunkCount    uint16 = 3
)

// Diagnostic codes.  They are stable, machine-readable identifiers surfaced
// through JSON output and tests.
const (
	CodeEmptyFile          = "empty_file"
	CodeBadMagic           = "bad_magic"
	CodeUnsupportedVersion = "unsupported_version"
	CodeTruncatedPreamble  = "truncated_preamble"
	CodeTruncatedHeader    = "truncated_block_header"
	CodeTruncatedPayload   = "truncated_payload"
	CodeTruncatedRecord    = "truncated_record"
	CodeBadBlockMagic      = "bad_block_magic"
	CodeBlockTooLarge      = "block_too_large"
	CodeChecksumMismatch   = "checksum_mismatch"
	CodeUnknownBlock       = "unknown_block_type"
	CodeUnknownAnnotation  = "unknown_annotation"
	CodeDuplicateHeader    = "duplicate_header"
	CodeInvalidMetadata    = "invalid_metadata"
	CodeStrayBlock         = "stray_block"
	CodeRecordHashMismatch = "record_hash_mismatch"
	CodeRecordSizeMismatch = "record_size_mismatch"
	CodeDuplicateRecord    = "duplicate_record"
	CodeResynced           = "resynced"
	CodeInputMissing       = "input_missing"
	CodeInputIntegrity     = "input_integrity"
	CodeInputUnreadable    = "input_unreadable"
	CodeConflict           = "conflicting_record"
)

// Severity levels for diagnostics.
const (
	SeverityError   = "error"
	SeverityWarning = "warning"
	SeverityInfo    = "info"
)

// KnownAnnotationKeys are annotation keys the format treats as first-class
// photographic metadata.  Any other key is still stored and returned, but is
// flagged as an unknown annotation so callers can distinguish forward
// compatible notes from schema-known fields.
var KnownAnnotationKeys = map[string]bool{
	"caption":      true,
	"title":        true,
	"note":         true,
	"description":  true,
	"taken_at":     true,
	"camera":       true,
	"lens":         true,
	"aperture":     true,
	"exposure":     true,
	"iso":          true,
	"focal_length": true,
	"location":     true,
	"operator":     true,
	"shoot_id":     true,
}

// KV is a string key/value pair used for annotations.
type KV struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// Diagnostic describes one malformed or noteworthy region of an input.
// OffsetStart/OffsetEnd are absolute byte ranges inside File when File is set
// (or inside the scanned stream otherwise).  When the damaged region belongs
// to a photo record, ShootID/RecordSeq/PhotoID identify the shoot and photo.
type Diagnostic struct {
	Code        string `json:"code"`
	Severity    string `json:"severity"`
	File        string `json:"file,omitempty"`
	ShootID     string `json:"shoot_id,omitempty"`
	RecordSeq   uint64 `json:"record_seq,omitempty"`
	PhotoID     string `json:"photo_id,omitempty"`
	OffsetStart int64  `json:"offset_start"`
	OffsetEnd   int64  `json:"offset_end"`
	Message     string `json:"message"`
}

func (d Diagnostic) Error() string {
	var b strings.Builder
	if d.File != "" {
		fmt.Fprintf(&b, "%s: ", d.File)
	}
	if d.ShootID != "" {
		fmt.Fprintf(&b, "shoot %s ", d.ShootID)
	}
	if d.RecordSeq != 0 {
		fmt.Fprintf(&b, "photo #%d ", d.RecordSeq)
	}
	fmt.Fprintf(&b, "[%d,%d) %s: %s", d.OffsetStart, d.OffsetEnd, d.Code, d.Message)
	return b.String()
}

// Header is the decoded shoot header block.
type Header struct {
	ShootID   string    `json:"shoot_id"`
	CreatedAt time.Time `json:"created_at"`
	Note      string    `json:"note,omitempty"`
	Options   uint32    `json:"options,omitempty"`
}

// Record is one committed photo sequence entry.
type Record struct {
	Seq                uint64 `json:"seq"`
	PhotoID            string `json:"photo_id"`
	ContentType        string `json:"content_type"`
	Annotations        []KV   `json:"annotations,omitempty"`
	UnknownAnnotations []KV   `json:"unknown_annotations,omitempty"`
	Size               int64  `json:"size"`
	SHA256             string `json:"sha256"`
	ChunkCount         uint32 `json:"chunk_count"`

	// StartOffset is the file offset of the RecordBegin block; EndOffset is
	// the offset just after the RecordEnd block.  These let readers seek
	// directly to any photo without loading its bytes.
	StartOffset int64 `json:"start_offset"`
	EndOffset   int64 `json:"end_offset"`
}

// ScanOptions controls a stream/file scan.
type ScanOptions struct {
	// VerifyRecordHash recomputes the SHA-256 of every complete record's
	// payload and compares it with RecordEnd.  Block CRCs are always
	// verified.
	VerifyRecordHash bool
	// ResyncAfterLoss searches for the next valid block marker after frame
	// loss.  It defaults to true for file scans.
	ResyncAfterLoss bool
}

// DefaultScanOptions returns the recommended scan behaviour.
func DefaultScanOptions() ScanOptions {
	return ScanOptions{VerifyRecordHash: true, ResyncAfterLoss: true}
}

// ScanResult is the outcome of scanning one PSQ stream.
type ScanResult struct {
	Path        string       `json:"path,omitempty"`
	Header      *Header      `json:"header,omitempty"`
	Records     []*Record    `json:"records"`
	Diagnostics []Diagnostic `json:"diagnostics"`
	BytesRead   int64        `json:"bytes_read"`
}

// ErrorDiagnostics returns only error-severity diagnostics.
func (s *ScanResult) ErrorDiagnostics() []Diagnostic {
	var out []Diagnostic
	for _, d := range s.Diagnostics {
		if d.Severity == SeverityError {
			out = append(out, d)
		}
	}
	return out
}

// HasErrors reports whether the scan found structural errors.
func (s *ScanResult) HasErrors() bool { return len(s.ErrorDiagnostics()) > 0 }

// briefRecord is the compact record view embedded in directory scan JSON.
type briefRecord struct {
	Seq         uint64 `json:"seq"`
	PhotoID     string `json:"photo_id"`
	ContentType string `json:"content_type"`
	Size        int64  `json:"size"`
	SHA256      string `json:"sha256"`
}

// FileScan pairs a scanned path with its result.
type FileScan struct {
	Path        string        `json:"path"`
	ShootID     string        `json:"shoot_id,omitempty"`
	Records     []briefRecord `json:"records"`
	Diagnostics []Diagnostic  `json:"diagnostics"`
	BytesRead   int64         `json:"bytes_read"`
	ScanError   string        `json:"scan_error,omitempty"`
}

// ScanReport is the JSON-friendly result of scanning a directory or a list of
// paths.  Scanning never aborts the whole batch because one file is bad.
type ScanReport struct {
	Files        []FileScan   `json:"files"`
	Diagnostics  []Diagnostic `json:"diagnostics"`
	HealthyFiles int          `json:"healthy_files"`
	DamagedFiles int          `json:"damaged_files"`
	Records      int          `json:"records"`
}

// ---- low level block codec -------------------------------------------------

var errShortRead = errors.New("psq: short read")

// blockEncoder writes framed blocks and accumulates the block CRC.
type blockEncoder struct {
	w   io.Writer
	crc hash.Hash32
	pos int64 // absolute or relative position tracked by the caller via base
}

func newBlockEncoder(w io.Writer) *blockEncoder {
	return &blockEncoder{w: w, crc: crc32.NewIEEE()}
}

// begin writes the 12-byte block header and initialises the CRC over it.
// payloadLen may exceed the real writes if the caller streams the payload;
// the length field is declared up front.
func (e *blockEncoder) begin(typ, flags uint16, payloadLen uint32) error {
	hdr := make([]byte, BlockHeaderSize)
	copy(hdr[0:4], BlockMagic)
	binary.LittleEndian.PutUint16(hdr[4:6], typ)
	binary.LittleEndian.PutUint16(hdr[6:8], flags)
	binary.LittleEndian.PutUint32(hdr[8:12], payloadLen)
	e.crc.Reset()
	e.crc.Write(hdr)
	if _, err := e.w.Write(hdr); err != nil {
		return err
	}
	return nil
}

// payload writes one payload fragment into the block and CRC.
func (e *blockEncoder) payload(p []byte) error {
	if len(p) == 0 {
		return nil
	}
	e.crc.Write(p)
	_, err := e.w.Write(p)
	return err
}

// end writes the CRC trailer.
func (e *blockEncoder) end() error {
	sum := e.crc.Sum32()
	var crcBuf [CRCTrailerSize]byte
	binary.LittleEndian.PutUint32(crcBuf[:], sum)
	_, err := e.w.Write(crcBuf[:])
	return err
}

// WriteBlock writes one complete framed block with CRC.  It is exported for
// tooling and fixture generators that need to emit raw block types.
func WriteBlock(w io.Writer, typ, flags uint16, payload []byte) error {
	return writeBlock(w, typ, flags, payload)
}

// writeBlock writes a complete small block whose payload is already assembled.
func writeBlock(w io.Writer, typ, flags uint16, payload []byte) error {
	if uint64(len(payload)) > uint64(^uint32(0)) {
		return fmt.Errorf("psq: block payload too large: %d", len(payload))
	}
	e := newBlockEncoder(w)
	if err := e.begin(typ, flags, uint32(len(payload))); err != nil {
		return err
	}
	if err := e.payload(payload); err != nil {
		return err
	}
	return e.end()
}

// readFull is io.ReadFull but distinguishes a clean EOF at a boundary from a
// truncated read.  It returns the number of bytes read.
func readFull(r io.Reader, buf []byte) (int, error) {
	n, err := io.ReadFull(r, buf)
	if errors.Is(err, io.ErrUnexpectedEOF) {
		return n, errShortRead
	}
	return n, err
}

// ---- tiny TLV codec --------------------------------------------------------

func encodeTLV(buf []byte, tag uint16, value []byte) []byte {
	var hdr [6]byte
	binary.LittleEndian.PutUint16(hdr[0:2], tag)
	binary.LittleEndian.PutUint32(hdr[2:6], uint32(len(value)))
	buf = append(buf, hdr[:]...)
	buf = append(buf, value...)
	return buf
}

func encodeTLVString(buf []byte, tag uint16, s string) []byte {
	return encodeTLV(buf, tag, []byte(s))
}

func encodeTLVUint64(buf []byte, tag uint16, v uint64) []byte {
	var b [8]byte
	binary.LittleEndian.PutUint64(b[:], v)
	return encodeTLV(buf, tag, b[:])
}

func encodeTLVUint32(buf []byte, tag uint16, v uint32) []byte {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], v)
	return encodeTLV(buf, tag, b[:])
}

// tlvField is one decoded TLV entry.  Unknown tags are returned to the
// caller instead of being dropped.
type tlvField struct {
	Tag   uint16
	Value []byte
}

// decodeTLV parses a TLV payload.  On a malformed trailing entry it returns
// the fields decoded so far plus an error.
func decodeTLV(p []byte) ([]tlvField, error) {
	var out []tlvField
	for len(p) > 0 {
		if len(p) < 6 {
			return out, fmt.Errorf("psq: truncated TLV header at %d remaining bytes", len(p))
		}
		tag := binary.LittleEndian.Uint16(p[0:2])
		n := binary.LittleEndian.Uint32(p[2:6])
		p = p[6:]
		if uint64(n) > uint64(len(p)) {
			return out, fmt.Errorf("psq: TLV tag %d declares %d bytes but %d remain", tag, n, len(p))
		}
		v := make([]byte, n)
		copy(v, p[:n])
		out = append(out, tlvField{Tag: tag, Value: v})
		p = p[n:]
	}
	return out, nil
}

func tlvString(fields []tlvField, tag uint16) string {
	for _, f := range fields {
		if f.Tag == tag {
			return string(f.Value)
		}
	}
	return ""
}

func tlvUint64(fields []tlvField, tag uint16) (uint64, bool) {
	for _, f := range fields {
		if f.Tag == tag && len(f.Value) == 8 {
			return binary.LittleEndian.Uint64(f.Value), true
		}
	}
	return 0, false
}

func tlvUint32(fields []tlvField, tag uint16) (uint32, bool) {
	for _, f := range fields {
		if f.Tag == tag && len(f.Value) == 4 {
			return binary.LittleEndian.Uint32(f.Value), true
		}
	}
	return 0, false
}

// ---- annotation KV codec ---------------------------------------------------

func encodeKVs(kvs []KV) ([]byte, error) {
	var buf []byte
	for _, kv := range kvs {
		if len(kv.Key) == 0 {
			return nil, errors.New("psq: annotation key must not be empty")
		}
		if len(kv.Key) > 1<<16 || len(kv.Value) > 1<<32-1 {
			return nil, fmt.Errorf("psq: annotation %q too large", kv.Key)
		}
		var l2 [2]byte
		binary.LittleEndian.PutUint16(l2[:], uint16(len(kv.Key)))
		buf = append(buf, l2[:]...)
		buf = append(buf, kv.Key...)
		var l4 [4]byte
		binary.LittleEndian.PutUint32(l4[:], uint32(len(kv.Value)))
		buf = append(buf, l4[:]...)
		buf = append(buf, kv.Value...)
	}
	return buf, nil
}

func decodeKVs(p []byte) ([]KV, error) {
	var out []KV
	for len(p) > 0 {
		if len(p) < 2 {
			return out, errors.New("psq: truncated annotation key length")
		}
		kl := int(binary.LittleEndian.Uint16(p[0:2]))
		p = p[2:]
		if kl > len(p) {
			return out, fmt.Errorf("psq: annotation key needs %d bytes, %d remain", kl, len(p))
		}
		key := string(p[:kl])
		p = p[kl:]
		if len(p) < 4 {
			return out, errors.New("psq: truncated annotation value length")
		}
		vl := int(binary.LittleEndian.Uint32(p[0:4]))
		p = p[4:]
		if vl > len(p) {
			return out, fmt.Errorf("psq: annotation value needs %d bytes, %d remain", vl, len(p))
		}
		out = append(out, KV{Key: key, Value: string(p[:vl])})
		p = p[vl:]
	}
	return out, nil
}

// classifyAnnotations splits KVs into known and unknown keys.  Unknown keys
// are preserved on the record and reported separately; they never invalidate
// a record.
func classifyAnnotations(kvs []KV) (known, unknown []KV) {
	for _, kv := range kvs {
		if KnownAnnotationKeys[kv.Key] {
			known = append(known, kv)
		} else {
			unknown = append(unknown, kv)
		}
	}
	return known, unknown
}

// extForContentType maps a MIME type to a deterministic filename extension.
func extForContentType(ct string) string {
	switch strings.ToLower(strings.TrimSpace(ct)) {
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/gif":
		return ".gif"
	case "image/webp":
		return ".webp"
	case "image/tiff":
		return ".tiff"
	case "image/bmp":
		return ".bmp"
	case "application/x-ps-photo", "application/octet-stream", "":
		return ".photo"
	default:
		if i := strings.Index(ct, "/"); i >= 0 {
			suffix := strings.ReplaceAll(ct[i+1:], " ", "")
			if safeExt(suffix) {
				return "." + suffix
			}
		}
		return ".bin"
	}
}

func safeExt(s string) bool {
	if s == "" || len(s) > 16 {
		return false
	}
	for _, r := range s {
		if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '+' || r == '-' || r == '.') {
			return false
		}
	}
	return true
}

var sanitizeReplacer = strings.NewReplacer(
	"/", "_", "\\", "_", ":", "_", "*", "_", "?", "_", "\"", "_",
	"<", "_", ">", "_", "|", "_", " ", "_", "\x00", "_",
)

// safeName turns a PhotoID into a path-safe filename stem.
func safeName(id string) string {
	id = strings.TrimSpace(id)
	if id == "" {
		return "photo"
	}
	id = sanitizeReplacer.Replace(id)
	var b strings.Builder
	for _, r := range id {
		if r >= 0x20 && r != 0x7f {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	out := b.String()
	if len(out) > 80 {
		out = out[:80]
	}
	return out
}

// PhotoFileName returns the deterministic export file name for a record.
// The zero-padded sequence prefix makes ordering and repeated exports stable.
func PhotoFileName(r *Record) string {
	stem := safeName(r.PhotoID)
	if r.PhotoID == "" {
		stem = "photo"
	}
	return fmt.Sprintf("%06d-%s%s", r.Seq, stem, extForContentType(r.ContentType))
}

// manifestEntry is one row of the deterministic export manifest.
type manifestEntry struct {
	Seq         uint64 `json:"seq"`
	PhotoID     string `json:"photo_id"`
	File        string `json:"file"`
	ContentType string `json:"content_type"`
	Size        int64  `json:"size"`
	SHA256      string `json:"sha256"`
}

type exportManifest struct {
	Format  string          `json:"format"`
	Version int             `json:"version"`
	ShootID string          `json:"shoot_id"`
	Order   string          `json:"order"`
	Photos  []manifestEntry `json:"photos"`
}

// writeJSON is a small helper for CLI/report output.
func writeJSON(v any) ([]byte, error) {
	return json.MarshalIndent(v, "", "  ")
}
