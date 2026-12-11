// Package relib is the persistent, continuously-verifiable revision store for
// the book repair room. It provides serialized multi-key revisions
// (transactions), named reading snapshots with jump bookmarks, crash-proof
// WAL recovery, watermark-based garbage collection of unreferenced versions,
// and a compact LSM layout sized for a million multi-version locations in a
// small resident-memory budget.
package relib

import "errors"

// Errors returned by store operations.
var (
	ErrClosed = errors.New("relib: store closed")
	// ErrConflict is wrapped by commit failures under first-committer-wins.
	ErrConflict = errors.New("relib: overlapping revision committed first")
	// ErrNoSuchTxn covers unknown ids and transactions that already committed
	// or aborted; callers wanting the generic case can also match
	// ErrTxnFinished, which is retained as a stable sentinel.
	ErrNoSuchTxn      = errors.New("relib: transaction not found")
	ErrTxnFinished    = errors.New("relib: transaction already finished")
	ErrNoSuchSnapshot = errors.New("relib: reading snapshot not found")
	// ErrInvalidSnapshot is wrapped by *SnapshotInvalidError (see its Unwrap),
	// so errors.Is works against both the typed and sentinel forms.
	ErrInvalidSnapshot = errors.New("relib: reading snapshot invalidated by garbage collection")
	ErrNoSuchEntry     = errors.New("relib: entry not found at this view")
	ErrBadLocation     = errors.New("relib: malformed location")
	ErrNoTail          = errors.New("relib: no torn tail to discard")
)

// Location addresses a revision/mark inside a book and volume.
type Location struct {
	BookID   uint64
	VolumeID uint32
	Page     uint32
	Slot     uint32
	Kind     byte
}

// Revision is one application-level change in a transaction.
type Revision struct {
	Loc      Location
	Text     string
	Note     string // 区间说明
	Revision uint64
	Delete   bool // 撤销已失效的旧标记/文字
}

// Entry is a visible version as returned by reads.
type Entry struct {
	Loc       Location
	AuthorID  uint64
	Seq       uint64
	Revision  uint64
	Text      string
	Note      string
	Deleted   bool
	CreatedAt int64
}

// Options configures a store.
type Options struct {
	// MemtableFlushBytes triggers an automatic flush to an SSTable.
	MemtableFlushBytes int64
	// CacheBytes bounds the shared SSTable block cache.
	CacheBytes int64
	// SyncCommit fsyncs the WAL on every commit.
	SyncCommit bool
	// NowUnix supplies timestamps; defaults to time.Now().Unix().
	NowUnix func() int64
}

func (o *Options) withDefaults() Options {
	c := *o
	if c.MemtableFlushBytes <= 0 {
		c.MemtableFlushBytes = 32 << 20
	}
	if c.CacheBytes <= 0 {
		c.CacheBytes = 32 << 20
	}
	if c.NowUnix == nil {
		c.NowUnix = nowUnix
	}
	return c
}
