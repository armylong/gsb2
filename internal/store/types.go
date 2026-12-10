// Package store implements a crash-safe, snapshot-isolated warehouse
// location transfer ledger.
//
// Every committed business transaction (seed / transfer / reversal) is one
// atomic WAL record containing all of its location deltas. Commit order is
// assigned a monotonic sequence number; every read at sequence S sees exactly
// the transactions whose sequence is <= S. Snapshots pin a sequence (and are
// persisted so they survive process restart). Background compaction writes a
// snapshot-aware checkpoint and reclaims WAL segments that are fully covered
// by it.
package store

import (
	"errors"
	"time"
)

// Kind is the kind of a business transaction.
type Kind uint8

const (
	// KindSeed initialises location balances. It is one multi-location
	// transaction so seeding is all-or-nothing.
	KindSeed Kind = 1
	// KindTransfer moves Quantity from From to To.
	KindTransfer Kind = 2
	// KindReversal cancels a previously committed transfer by applying its
	// inverse deltas.
	KindReversal Kind = 3
)

// String returns the stable wire name of the kind.
func (k Kind) String() string {
	switch k {
	case KindSeed:
		return "seed"
	case KindTransfer:
		return "transfer"
	case KindReversal:
		return "reversal"
	default:
		return "unknown"
	}
}

// ParseKind parses a wire kind name.
func ParseKind(s string) (Kind, bool) {
	switch s {
	case "seed":
		return KindSeed, true
	case "transfer":
		return KindTransfer, true
	case "reversal":
		return KindReversal, true
	default:
		return 0, false
	}
}

// Sentinel errors. Callers can use errors.Is.
var (
	// ErrClosed is returned by operations on a closed store.
	ErrClosed = errors.New("store: store is closed")
	// ErrFatal is returned after an unrecoverable storage (WAL) failure;
	// the process must reopen the data directory.
	ErrFatal = errors.New("store: fatal storage failure, reopen required")
	// ErrInvalidRequest marks malformed requests (empty business id, bad
	// quantity, unknown kind, ...).
	ErrInvalidRequest = errors.New("store: invalid request")
	// ErrInsufficientBalance is returned when a debit would make a location
	// balance negative. The whole transaction is rejected.
	ErrInsufficientBalance = errors.New("store: insufficient location balance")
	// ErrBizConflict means the same business id was reused with a different
	// request payload.
	ErrBizConflict = errors.New("store: business id already used with a different request")
	// ErrRefNotFound means a reversal references a business id that has no
	// committed transaction.
	ErrRefNotFound = errors.New("store: referenced business transaction does not exist")
	// ErrSnapshotNotFound means the snapshot id is unknown (never opened or
	// already closed).
	ErrSnapshotNotFound = errors.New("store: snapshot not found")
	// ErrSequenceOutOfRange means a read asks for a sequence above the
	// committed sequence.
	ErrSequenceOutOfRange = errors.New("store: sequence is ahead of committed sequence")
)

// Op is one location delta inside a transaction. A transfer has exactly two
// ops: a negative debit on the source and a positive credit on the target.
type Op struct {
	Loc   string
	Delta int64
}

// SubmitRequest is the single entry point for all business operations.
//
// BusinessID is the client-generated idempotency key. Retrying the same
// BusinessID with the same payload returns the original result and applies
// nothing twice.
type SubmitRequest struct {
	BusinessID string
	Kind       Kind

	// Transfer fields.
	From     string
	To       string
	Quantity int64

	// Reversal field: the BusinessID of the transfer to reverse.
	RefBusinessID string

	// Ops is used by KindSeed (and low-level callers). For transfers and
	// reversals it is resolved by the store.
	Ops []Op
}

// fingerprint returns a canonical payload identity used to detect conflicting
// reuse of a business id.
func (r SubmitRequest) fingerprint() string {
	b := make([]byte, 0, 128)
	b = append(b, byte(r.Kind))
	b = appendString(b, r.BusinessID)
	b = appendString(b, r.From)
	b = appendString(b, r.To)
	b = appendVarint(b, r.Quantity)
	b = appendString(b, r.RefBusinessID)
	for _, op := range r.Ops {
		b = appendString(b, op.Loc)
		b = appendVarint(b, op.Delta)
	}
	return string(b)
}

// SubmitResult is the outcome of a Submit call.
type SubmitResult struct {
	// Sequence is the global commit sequence of the transaction.
	Sequence uint64
	// BusinessID is the echoed idempotency key.
	BusinessID string
	// Kind is the committed transaction kind.
	Kind Kind
	// Replayed is true when the call returned an already committed
	// transaction (idempotent retry) instead of committing a new one.
	Replayed bool
	// Ops are the resolved deltas that were applied.
	Ops []Op
	// CommittedAt is the commit timestamp.
	CommittedAt time.Time
}

// Version is one point on a location's version chain: after transaction Seq
// committed, the location balance was Bal.
type Version struct {
	Seq uint64
	Bal int64
}

// Record is the durable WAL record (and the in-memory committed transaction).
type Record struct {
	Seq       uint64
	BizID     string
	Kind      Kind
	RefBizID  string
	CreatedAt time.Time
	Ops       []Op
}

// Snapshot is a pinned inventory view at a commit sequence.
type Snapshot struct {
	ID       uint64
	Seq      uint64
	Label    string
	OpenedAt time.Time
}

// Stats is a point-in-time operational snapshot of the store.
type Stats struct {
	CommittedTxns     uint64
	AppliedSeq        uint64
	Locations         int
	ActiveSnapshots   int
	Compactions       uint64
	LastCheckpointSeq uint64
	WALBytes          int64
	CheckpointBytes   int64
	Fatal             bool
}

// Logger is the minimal logging surface the store needs.
type Logger interface {
	Printf(format string, args ...any)
}

// nopLogger discards log output.
type nopLogger struct{}

func (nopLogger) Printf(string, ...any) {}

// Config tunes a Store. Zero values are replaced by DefaultConfig values in
// Open.
type Config struct {
	// Dir is the data directory (created if missing).
	Dir string

	// BatchWait is how long the commit loop waits for more proposals before
	// flushing a group commit. Under contention batches fill MaxBatch
	// immediately; the wait only matters at low write rates.
	BatchWait time.Duration

	// MaxBatch caps the number of transactions merged into one WAL write and
	// fsync.
	MaxBatch int

	// CompactEvery triggers a background compaction after every N newly
	// committed transactions. 0 disables periodic compaction.
	CompactEvery uint64

	// WALMaxSegmentBytes rotates the WAL segment once the active segment
	// exceeds this size.
	WALMaxSegmentBytes int64

	// Logger receives diagnostics. nil selects the standard logger on
	// stderr.
	Logger Logger
}

// DefaultConfig returns the production-tuned configuration for dir.
func DefaultConfig(dir string) Config {
	return Config{
		Dir:                dir,
		BatchWait:          2 * time.Millisecond,
		MaxBatch:           256,
		CompactEvery:       20_000,
		WALMaxSegmentBytes: 64 << 20,
	}
}
