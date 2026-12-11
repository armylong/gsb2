package checklist

import (
	"errors"
	"time"
)

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

var (
	// ErrClosed is returned after the store has been closed.
	ErrClosed = errors.New("checklist: store is closed")
	// ErrVersionInvalid is returned when a cursor, version handle or sign-off
	// names a read version that no longer has its trusted snapshot records
	// (retention eviction or a recovery gap). Callers must restart against a
	// current version instead of reading newer state under the old name.
	ErrVersionInvalid = errors.New("checklist: read version is invalid or reclaimed")
	// ErrVersionLimit is returned when creating a version would exceed
	// Options.MaxVersions while every existing version is still open.
	ErrVersionLimit = errors.New("checklist: read-version limit reached; close or delete a version first")
	// ErrBadCursor is returned when a pagination token is malformed, bound to
	// another version/scope, or otherwise unusable.
	ErrBadCursor = errors.New("checklist: invalid pagination cursor")
	// ErrNotFound is returned when an explicit correction names a frame that
	// has no committed record. The whole request is rejected atomically.
	ErrNotFound = errors.New("checklist: frame not found")
	// ErrAlreadyOpen is returned when a second process tries to open the same
	// data directory.
	ErrAlreadyOpen = errors.New("checklist: data directory is already open")
	// ErrCorrupt is returned when a persisted block or frame fails its
	// checksum in a way recovery cannot truncate away.
	ErrCorrupt = errors.New("checklist: corrupted persisted record")
)

// ---------------------------------------------------------------------------
// Domain values
// ---------------------------------------------------------------------------

// Status of a frame marker in the review list.
type Status uint8

const (
	// StatusActive means the marker is on the current checklist page.
	StatusActive Status = 0
	// StatusVoid means the marker was revoked (for example by the
	// condensation batch) and is excluded from default pages.
	StatusVoid Status = 1
)

func (s Status) String() string {
	switch s {
	case StatusActive:
		return "active"
	case StatusVoid:
		return "void"
	default:
		return "unknown"
	}
}

// FocusState describes the kind of focus result attached to a frame.
type FocusState uint8

const (
	FocusUnknown   FocusState = 0 // no focus result recorded
	FocusSharp     FocusState = 1 // automatic focus judged sharp
	FocusCorrected FocusState = 2 // a reviewer/operator corrected the result
	FocusPoor      FocusState = 3 // focus failed / out of focus
)

func (f FocusState) String() string {
	switch f {
	case FocusSharp:
		return "sharp"
	case FocusCorrected:
		return "corrected"
	case FocusPoor:
		return "poor"
	default:
		return "unknown"
	}
}

// Focus is the focus-result payload of a frame.
type Focus struct {
	Score float64    `json:"score"` // e.g. AF contrast/score; 0 when unset
	State FocusState `json:"state"`
	Note  string     `json:"note,omitempty"`
}

// Ref identifies the committed transaction that last produced a field value.
type Ref struct {
	Seq       uint64 `json:"seq"`
	Group     string `json:"group"`
	RequestID string `json:"request_id"`
}

// FrameView is one frame as seen through a read version.
type FrameView struct {
	Key          FrameKey `json:"key"`
	Status       Status   `json:"status"`
	VoidReason   string   `json:"void_reason,omitempty"`
	Focus        Focus    `json:"focus"`
	BornSeq      uint64   `json:"born_seq"`
	StatusWinner Ref      `json:"status_winner"`
	FocusWinner  Ref      `json:"focus_winner,omitempty"`
}

// Touch is one version of a frame in its commit history, used by sign-off
// evidence to show exactly which group's submission affected the key.
type Touch struct {
	Seq       uint64 `json:"seq"`
	Op        string `json:"op"` // add | void | correct
	Group     string `json:"group"`
	RequestID string `json:"request_id"`
	Status    Status `json:"status"`
	Focus     Focus  `json:"focus"`
}

// KeyEvidence is the per-key proof attached to a sign-off.
type KeyEvidence struct {
	Key          FrameKey `json:"key"`
	Status       Status   `json:"status"`
	VoidReason   string   `json:"void_reason,omitempty"`
	Focus        Focus    `json:"focus"`
	StatusWinner Ref      `json:"status_winner"`
	FocusWinner  Ref      `json:"focus_winner,omitempty"`
	TouchChain   []Touch  `json:"touch_chain"`
}

// ---------------------------------------------------------------------------
// Requests and results
// ---------------------------------------------------------------------------

// FrameInput is one explicit frame in an Add request. A nil Focus records no
// focus result.
type FrameInput struct {
	Key   FrameKey `json:"key"`
	Focus *Focus   `json:"focus,omitempty"`
}

// AddRequest adds a group of frames. Frames may be given explicitly and/or as
// a contiguous Range; the two are merged by canonical key. The request is one
// atomic transaction. RequestID is an idempotency key: a retry with the same
// RequestID returns the original commit result.
type AddRequest struct {
	Group      string       `json:"group"`
	RequestID  string       `json:"request_id"`
	Frames     []FrameInput `json:"frames,omitempty"`
	Range      *FrameRange  `json:"range,omitempty"`
	RangeFocus *Focus       `json:"range_focus,omitempty"`
}

// VoidRangeRequest atomically revokes every existing frame in [Range.From,
// Range.To] for one station/date. Frames not yet present are not affected;
// their future fate is decided by later commits in commit order.
type VoidRangeRequest struct {
	Group     string     `json:"group"`
	RequestID string     `json:"request_id"`
	Range     FrameRange `json:"range"`
	Reason    string     `json:"reason"`
}

// FocusItem is one explicit focus correction.
type FocusItem struct {
	Key   FrameKey `json:"key"`
	Focus Focus    `json:"focus"`
}

// CorrectFocusRequest corrects focus results for explicit Items and/or for
// every existing frame in Range (using RangeFocus). Every named explicit key
// must already exist or the whole request fails with ErrNotFound.
type CorrectFocusRequest struct {
	Group      string      `json:"group"`
	RequestID  string      `json:"request_id"`
	Items      []FocusItem `json:"items,omitempty"`
	Range      *FrameRange `json:"range,omitempty"`
	RangeFocus *Focus      `json:"range_focus,omitempty"`
}

// CommitResult is the durable outcome of a write request.
type CommitResult struct {
	Seq       uint64 `json:"seq"`
	RequestID string `json:"request_id"`
	Kind      string `json:"kind"`
	Affected  int    `json:"affected"`
	// Replayed is true when the RequestID was already committed and the
	// original result is returned without applying anything again.
	Replayed bool `json:"replayed,omitempty"`
}

// PageQuery selects one keyset page inside a version. Either VersionID (with
// an optional opaque Cursor) or Cursor alone (the token binds the version) is
// used. Start is an inclusive arbitrary frame anchor used when no cursor is
// supplied.
type PageQuery struct {
	VersionID   string    `json:"version_id,omitempty"`
	Cursor      string    `json:"cursor,omitempty"`
	Start       *FrameKey `json:"start,omitempty"`
	Scope       *KeyScope `json:"scope,omitempty"`
	Limit       int       `json:"limit,omitempty"`
	IncludeVoid bool      `json:"include_void,omitempty"`
	// WithEvidence attaches full touch chains; used internally by sign-off.
	WithEvidence bool `json:"-"`
}

// Page is one immutable page of a version snapshot.
type Page struct {
	VersionID  string        `json:"version_id"`
	AnchorSeq  uint64        `json:"anchor_seq"`
	Items      []FrameView   `json:"items"`
	NextCursor string        `json:"next_cursor,omitempty"`
	HasMore    bool          `json:"has_more"`
	Evidence   []KeyEvidence `json:"evidence,omitempty"`
}

// SignOffRequest signs the exact page materialized from a held version.
type SignOffRequest struct {
	Reviewer  string    `json:"reviewer"`
	RequestID string    `json:"request_id"`
	VersionID string    `json:"version_id"`
	Cursor    string    `json:"cursor,omitempty"`
	Start     *FrameKey `json:"start,omitempty"`
	Scope     *KeyScope `json:"scope,omitempty"`
	Limit     int       `json:"limit,omitempty"`
	// IncludeVoid signs revoked frames too (needed to prove overlapping
	// void/correct resolution over a disputed range).
	IncludeVoid bool   `json:"include_void,omitempty"`
	PageNo      int    `json:"page_no,omitempty"`
	Note        string `json:"note,omitempty"`
}

// SignOffRecord is the durable receipt of a signed page, including per-key
// provenance that proves which submitting group's effects are live.
type SignOffRecord struct {
	ID          string        `json:"id"`
	RequestID   string        `json:"request_id"`
	Reviewer    string        `json:"reviewer"`
	VersionID   string        `json:"version_id"`
	AnchorSeq   uint64        `json:"anchor_seq"`
	CommittedAt time.Time     `json:"committed_at"`
	PageNo      int           `json:"page_no,omitempty"`
	Note        string        `json:"note,omitempty"`
	Limit       int           `json:"limit"`
	Cursor      string        `json:"cursor,omitempty"`
	Start       *FrameKey     `json:"start,omitempty"`
	Scope       *KeyScope     `json:"scope,omitempty"`
	ContentHash string        `json:"content_hash"`
	ItemCount   int           `json:"item_count"`
	IncludeVoid bool          `json:"include_void,omitempty"`
	Groups      []string      `json:"groups"`
	Items       []KeyEvidence `json:"items"`
}

// SignOffMeta is the index entry returned by ListSignOffs.
type SignOffMeta struct {
	ID          string    `json:"id"`
	RequestID   string    `json:"request_id"`
	Reviewer    string    `json:"reviewer"`
	VersionID   string    `json:"version_id"`
	AnchorSeq   uint64    `json:"anchor_seq"`
	ItemCount   int       `json:"item_count"`
	ContentHash string    `json:"content_hash"`
	CommittedAt time.Time `json:"committed_at"`
	PageNo      int       `json:"page_no,omitempty"`
	Note        string    `json:"note,omitempty"`

	// ledgerOffset is the frame offset in ledger.wal for GetSignOff.
	ledgerOffset int64 `json:"-"`
}

// SignOffVerification reports whether a stored sign-off still reproduces its
// content hash from the retained version.
type SignOffVerification struct {
	ID             string `json:"id"`
	Matches        bool   `json:"matches"`
	StoredHash     string `json:"stored_hash"`
	RecomputedHash string `json:"recomputed_hash"`
	Reason         string `json:"reason,omitempty"`
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

// VersionState is the lifecycle state of a durable read version.
type VersionState uint8

const (
	// VersionActive has a live handle in the current process.
	VersionActive VersionState = 1
	// VersionClosed has no live handle but its snapshot history is retained
	// and the version can be restored or addressed by its cursor.
	VersionClosed VersionState = 2
	// VersionInvalid is marked explicitly: its history was evicted by the
	// retention limit or lost in a recovery gap. Any use returns
	// ErrVersionInvalid with the reason.
	VersionInvalid VersionState = 3
)

func (s VersionState) String() string {
	switch s {
	case VersionActive:
		return "active"
	case VersionClosed:
		return "closed"
	case VersionInvalid:
		return "invalid"
	default:
		return "unknown"
	}
}

// VersionInfo is the persisted/registry view of a read version.
type VersionInfo struct {
	ID        string       `json:"id"`
	AnchorSeq uint64       `json:"anchor_seq"`
	State     VersionState `json:"state"`
	Reason    string       `json:"reason,omitempty"`
	CreatedAt time.Time    `json:"created_at"`
	UpdatedAt time.Time    `json:"updated_at"`
	Recovered bool         `json:"recovered,omitempty"`
}

// Version is a handle to a fixed read-only snapshot. It is safe for concurrent
// use by pagers; the snapshot itself is immutable.
type Version struct {
	store *Store
	info  VersionInfo
}

// ID returns the durable version identifier.
func (v *Version) ID() string { return v.info.ID }

// AnchorSeq returns the data commit watermark this version is pinned at.
func (v *Version) AnchorSeq() uint64 { return v.info.AnchorSeq }

// Info returns a copy of the version registry entry.
func (v *Version) Info() VersionInfo { return v.info }

// Page reads one keyset page from this version.
func (v *Version) Page(q PageQuery) (*Page, error) {
	q.VersionID = v.info.ID
	return v.store.Page(q)
}

// Get fetches one frame at this version.
func (v *Version) Get(key FrameKey) (*FrameView, error) {
	return v.store.Get(v.info.ID, key)
}

// Close releases the process handle. The durable version stays restorable and
// keeps its retention anchor until deleted or evicted.
func (v *Version) Close() error {
	if v == nil || v.store == nil {
		return nil
	}
	return v.store.CloseVersion(v.info.ID)
}

// ---------------------------------------------------------------------------
// Options, stats and recovery reporting
// ---------------------------------------------------------------------------

// Crash hook stages; tests and the CLI fault mode use them. A non-nil error
// returned by the hook aborts the current commit.
const (
	StageDataWritten = "data-frame-written"
	StageDataSynced  = "data-frame-synced"
	StageMemApplied  = "memtable-applied"
	StageLedger      = "ledger-appended"
	StageManifest    = "manifest-published"
	StageRecovery    = "recovery-replayed"
)

// Options configures a Store.
type Options struct {
	// MaxVersions is the maximum number of non-invalid registered versions.
	// Zero means the default (32). When a new version would exceed the limit,
	// the oldest closed version is evicted (marked invalid); if every version
	// is active, CreateVersion returns ErrVersionLimit.
	MaxVersions int
	// CacheBytes bounds the shared decoded block cache. Zero means 48 MiB.
	CacheBytes int64
	// MemFlushCells flushes the memtable after this many version cells.
	// Zero means 120_000.
	MemFlushCells int
	// DisableFsync skips durable sync barriers. It is for benchmarks and
	// tests only; crash recovery correctness does not depend on it for
	// atomicity, but power-loss durability does.
	DisableFsync bool
	// CrashHook is invoked at commit/recovery milestones.
	CrashHook func(stage string) error
}

func (o Options) withDefaults() Options {
	if o.MaxVersions <= 0 {
		o.MaxVersions = 32
	}
	if o.CacheBytes <= 0 {
		o.CacheBytes = 48 << 20
	}
	if o.MemFlushCells <= 0 {
		o.MemFlushCells = 120_000
	}
	return o
}

// Stats is a point-in-time operational summary.
type Stats struct {
	DataSeq         uint64 `json:"data_seq"`
	SegmentFiles    int    `json:"segment_files"`
	SegmentBytes    int64  `json:"segment_bytes"`
	DataWALBytes    int64  `json:"data_wal_bytes"`
	LedgerBytes     int64  `json:"ledger_bytes"`
	CacheBytes      int64  `json:"cache_bytes"`
	VersionsActive  int    `json:"versions_active"`
	VersionsClosed  int    `json:"versions_closed"`
	VersionsInvalid int    `json:"versions_invalid"`
	SignOffs        int    `json:"signoffs"`
	Compactions     uint64 `json:"compactions"`
	Flushes         uint64 `json:"flushes"`
	RecoveryTrusted uint64 `json:"recovery_trusted_seq"`
}

// BoundaryReport describes the trusted end of one append-only log after
// recovery.
type BoundaryReport struct {
	File       string `json:"file"`
	GoodOffset int64  `json:"good_offset"`
	GoodSeq    uint64 `json:"good_seq"`
	BadOffset  int64  `json:"bad_offset"`
	LostBytes  int64  `json:"lost_bytes"`
	Cause      string `json:"cause,omitempty"`
	Repaired   bool   `json:"repaired"`
}

// RecoveryReport records what recovery could trust and exactly where trusted
// records end when a tail was torn or a frame failed checksum.
type RecoveryReport struct {
	OpenedAt           time.Time        `json:"opened_at"`
	CheckpointSeq      uint64           `json:"checkpoint_seq"`
	TrustedDataSeq     uint64           `json:"trusted_data_seq"`
	DataBoundaries     []BoundaryReport `json:"data_boundaries,omitempty"`
	LedgerBoundary     *BoundaryReport  `json:"ledger_boundary,omitempty"`
	InvalidVersions    []string         `json:"invalid_versions,omitempty"`
	OrphanFilesRemoved []string         `json:"orphan_files_removed,omitempty"`
	Notes              []string         `json:"notes,omitempty"`
}

// CompactStats reports a compaction/GC run.
type CompactStats struct {
	SegmentsBefore  int   `json:"segments_before"`
	SegmentsAfter   int   `json:"segments_after"`
	CellsKept       int64 `json:"cells_kept"`
	CellsDropped    int64 `json:"cells_dropped"`
	BytesReclaimed  int64 `json:"bytes_reclaimed"`
	WALFilesRemoved int   `json:"wal_files_removed"`
	DurationMS      int64 `json:"duration_ms"`
}
