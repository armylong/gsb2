package filterreg

import (
	"errors"
	"time"
)

// Domain identifiers are plain strings so that receipts, logs and external
// tooling can all read them. Calibration and read versions carry monotonic
// numeric ids derived from the global commit sequence.
type (
	// BatchID identifies one scan batch (one filter-change night/window).
	BatchID string
	// CameraID identifies a camera participating in a batch.
	CameraID string
	// FrameID globally identifies one registered frame.
	FrameID string
	// ReadingSetID identifies a previous set of readings invalidated by a batch.
	ReadingSetID string
)

// FrameKind distinguishes raw science frames from calibration frames.
type FrameKind uint8

const (
	// FrameRaw is an original science frame.
	FrameRaw FrameKind = 1
	// FrameCal is a calibration frame (bias/dark/flat/...).
	FrameCal FrameKind = 2
)

// Sentinel errors. Callers can use errors.Is to classify failures.
var (
	// ErrClosed is returned after the DB has been closed.
	ErrClosed = errors.New("filterreg: database closed")
	// ErrNotFound means the requested entity does not exist.
	ErrNotFound = errors.New("filterreg: not found")
	// ErrConflict is returned by optimistic calibration swaps whose expected
	// parent version is no longer the head.
	ErrConflict = errors.New("filterreg: calibration version conflict")
	// ErrReadVersionReleased means the signed read version was released and no
	// open view still pins it.
	ErrReadVersionReleased = errors.New("filterreg: read version released")
	// ErrCalibrationReclaimed means a calibration payload was garbage collected
	// and its blob is no longer present.
	ErrCalibrationReclaimed = errors.New("filterreg: calibration payload reclaimed")
	// ErrValidation means a registration violated referential or format rules.
	ErrValidation = errors.New("filterreg: validation failed")
	// ErrCorrupt means on-disk data failed checksum or structural validation.
	ErrCorrupt = errors.New("filterreg: corrupt registry data")
	// ErrBusy means a single-flight operation is already running.
	ErrBusy = errors.New("filterreg: operation already running")
)

// Frame is the registered metadata of one frame. The image bytes themselves
// stay on the acquisition disk; Path/Size/SHA256 locate and verify them.
type Frame struct {
	ID     FrameID
	Batch  BatchID
	Camera CameraID
	// Seq is the camera-local sequence number within its camera sequence.
	Seq  uint32
	Kind FrameKind
	// Time is the capture time in Unix milliseconds.
	Time int64
	Path string
	Size int64
	// SHA256 is the hex checksum of the frame file on the acquisition disk.
	SHA256 string
	// CalID is the calibration version this frame is bound to. For raw frames
	// it is the binding at registration; later swaps add versioned associations.
	CalID uint64
	Note  string
}

// FrameInput is a frame as supplied at registration.
type FrameInput struct {
	// ID may be empty; the store derives "<batch>/<camera>/<seq>".
	ID     FrameID
	Seq    uint32
	Time   int64
	Path   string
	Size   int64
	SHA256 string
	Note   string
}

// Calibration is an immutable calibration result version for one camera of a
// batch. A new swap creates a new Calibration; old versions stay queryable.
type Calibration struct {
	ID     uint64
	Batch  BatchID
	Camera CameraID
	// Parent is the previous head calibration of the same batch/camera chain.
	Parent    uint64
	Committer string
	Note      string
	CreatedAt time.Time
	// Seq is the global commit sequence that created this version.
	Seq         uint64
	PayloadSHA  string
	PayloadSize int64
	// Params holds the calibration result parameters (gain, threshold, ...).
	Params map[string]string
	// CalFrames are the calibration frame ids constituting this result.
	CalFrames []FrameID
}

// CalInput supplies a new calibration result.
type CalInput struct {
	// Payload is the serialized calibration bundle stored in the local
	// content-addressed blob store. Empty means no inline payload (metadata
	// only); CalFrames still register the calibration plates.
	Payload []byte
	Params  map[string]string
	Note    string
	// Frames are the calibration plates belonging to this result.
	Frames []FrameInput
}

// CameraSequence is one camera's sequence inside a batch registration.
type CameraSequence struct {
	Camera CameraID
	// Raw are the original frames of this camera sequence.
	Raw []FrameInput
	// Cal is the new calibration result that takes effect together with Raw.
	// Exactly one of Cal and BindExisting must be set.
	Cal *CalInput
	// BindExisting binds the raw frames to an already registered CalID.
	BindExisting uint64
}

// ReadingSetInput registers a previous set of readings that may later be
// invalidated by a batch.
type ReadingSetInput struct {
	ID    ReadingSetID
	Label string
	Note  string
}

// BatchRegistration is one atomic scan-batch registration: every camera
// sequence, its calibration and the invalidation of prior reading sets become
// visible at a single commit sequence.
type BatchRegistration struct {
	BatchID   BatchID
	Committer string
	Note      string
	Sequences []CameraSequence
	// Invalidates lists previous reading sets declared void by this batch.
	Invalidates []ReadingSetID
	// ReadingSets optionally registers the named prior sets in the same txn.
	ReadingSets []ReadingSetInput
}

// CalSwap replaces the calibration result of one batch/camera chain. It is
// serialized across processes by the inter-process lock; every swap is kept
// in the version chain and the last serialized swap is the queryable head.
type CalSwap struct {
	Batch     BatchID
	Camera    CameraID
	Committer string
	Note      string
	Cal       CalInput
	// ExpectParent, when non-zero, is an optimistic CAS guard: the commit
	// fails with ErrConflict unless the current head equals ExpectParent.
	ExpectParent uint64
	// Rebind are raw frame ids whose association is moved to the new version
	// in the same atomic transaction. Empty leaves existing bindings intact
	// (the new calibration is still the chain head for new registrations).
	Rebind []FrameID
}

// ReadVersion is a durable, signed snapshot point. A View pinned to it always
// sees exactly the commits at or before AsOfSeq, including the calibration
// associations visible then.
type ReadVersion struct {
	ID        uint64
	Name      string
	Signer    string
	Note      string
	AsOfSeq   uint64
	CreatedAt time.Time
	// CalRefs is the set of calibration ids referenced by raw frames visible
	// in this snapshot; GC roots them until the version is released.
	CalRefs []uint64
}

// SignInput signs a new read version at the current head.
type SignInput struct {
	Name   string
	Signer string
	Note   string
}

// Receipt is the durable proof returned by a commit. Its Hash fingerprints the
// canonical transaction operations; VerifyReceipt checks it after restart.
type Receipt struct {
	Seq         uint64
	TxID        string
	Kind        string
	BatchID     BatchID
	Committer   string
	CommittedAt time.Time
	Hash        string
	CalIDs      []uint64
	// CalID/Parent/Head describe a calibration swap receipt.
	CalID  uint64
	Parent uint64
	Head   bool
}

// FrameResult is one frame as seen through a read version together with the
// calibration binding visible in that version.
type FrameResult struct {
	Frame Frame
	CalID uint64
	Cal   *Calibration
}

// Page is one page of a camera/time query.
type Page struct {
	Items      []FrameResult
	NextCursor string
	RV         ReadVersion
}

// Query selects frames by camera and capture time within a pinned read version.
type Query struct {
	Camera  CameraID
	StartMS int64
	EndMS   int64
	// Kind optionally restricts to FrameRaw or FrameCal; zero returns all.
	Kind     FrameKind
	PageSize int
	// Cursor is opaque; an empty cursor starts at the beginning.
	Cursor string
}

// GCReport summarizes one reclamation pass.
type GCReport struct {
	ReachableCals  int
	ReachableBlobs int
	Candidates     int
	DeletedBlobs   int
	DeletedBytes   int64
	SkippedLeased  int
	Duration       time.Duration
	DeletedHashes  []string
}

// IntegrityReport is the result of a full offline verification.
type IntegrityReport struct {
	Segments       int
	EntriesChecked uint64
	Frames         int
	Calibrations   int
	ReadVersions   int
	Problems       []string
}
