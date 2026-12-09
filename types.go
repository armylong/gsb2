package lsm

import (
	"encoding/binary"
	"errors"
	"sort"
)

// Sentinel errors.
var (
	ErrClosed         = errors.New("lsm: database closed")
	ErrCFNotFound     = errors.New("lsm: column family not found")
	ErrCFExists       = errors.New("lsm: column family already exists")
	ErrInvalidBatch   = errors.New("lsm: invalid batch")
	ErrSnapshotClosed = errors.New("lsm: snapshot closed")
	ErrExportExists   = errors.New("lsm: export destination already exists")
)

// Kind of an internal record, stored in the low byte of the seq trailer.
const (
	kindDelete uint8 = 0
	kindValue  uint8 = 1
)

// Options tunes memtable rotation and per-CF compaction. Tests shrink the
// thresholds so flushes and compactions happen aggressively.
type Options struct {
	// MemTableBytes triggers a memtable rotation once the approximate encoded
	// size reaches it. Default 1 MiB.
	MemTableBytes int64
	// L0Trigger is the number of L0 files that triggers an L0->L1 compaction.
	L0Trigger int
	// LevelBaseBytes is the target size of L1; higher levels grow 2x per level.
	LevelBaseBytes int64
	// MaxLevels is the number of levels (L0..L(MaxLevels-1)).
	MaxLevels int
	// SyncWrites fsyncs every WAL frame before a batch is visible. Default true.
	SyncWrites bool
	// Logger receives engine diagnostics; nil uses stderr.
	Logger func(format string, args ...any)
}

// DefaultOptions returns production-ish defaults.
func DefaultOptions() *Options {
	return &Options{
		MemTableBytes:  1 << 20,
		L0Trigger:      4,
		LevelBaseBytes: 4 << 20,
		MaxLevels:      5,
		SyncWrites:     true,
	}
}

func (o *Options) normalize() {
	d := DefaultOptions()
	if o.MemTableBytes <= 0 {
		o.MemTableBytes = d.MemTableBytes
	}
	if o.L0Trigger <= 0 {
		o.L0Trigger = d.L0Trigger
	}
	if o.LevelBaseBytes <= 0 {
		o.LevelBaseBytes = d.LevelBaseBytes
	}
	if o.MaxLevels < 2 {
		o.MaxLevels = d.MaxLevels
	}
}

func (o *Options) levelTargetBytes(level int) int64 {
	if level <= 1 {
		return o.LevelBaseBytes
	}
	return o.LevelBaseBytes << (level - 1)
}

// Op is one mutation inside a Batch.
type Op struct {
	CF     string
	Key    []byte
	Value  []byte
	Delete bool
}

// Batch is an atomic set of mutations across one or more column families.
// A batch is committed as a single WAL frame and becomes visible at one
// global sequence number: either every op is applied or none is.
type Batch struct {
	ops []Op
}

// NewBatch creates an empty batch.
func NewBatch() *Batch { return &Batch{} }

// Put appends a put operation to cf/key.
func (b *Batch) Put(cf string, key, value []byte) *Batch {
	b.ops = append(b.ops, Op{CF: cf, Key: append([]byte(nil), key...), Value: append([]byte(nil), value...)})
	return b
}

// Delete appends a deletion (tombstone) operation.
func (b *Batch) Delete(cf string, key []byte) *Batch {
	b.ops = append(b.ops, Op{CF: cf, Key: append([]byte(nil), key...), Delete: true})
	return b
}

// Len returns the number of operations.
func (b *Batch) Len() int { return len(b.ops) }

// Ops returns a copy of the batch operations.
func (b *Batch) Ops() []Op {
	out := make([]Op, len(b.ops))
	copy(out, b.ops)
	return out
}

// --- internal key encoding -------------------------------------------------
//
// Internal key = userKey || trailer(8 bytes, big endian)
// trailer      = (seq << 8) | kind
//
// Iteration order: userKey ascending; for equal userKey, sequence descending
// (newest version first). Fixed 8-byte trailer keeps prefix ordering sane.

const trailerLen = 8

func encodeTrailer(seq uint64, kind uint8) []byte {
	t := make([]byte, trailerLen)
	binary.BigEndian.PutUint64(t, (seq<<8)|uint64(kind))
	return t
}

func makeInternalKey(userKey []byte, seq uint64, kind uint8) []byte {
	ik := make([]byte, len(userKey)+trailerLen)
	copy(ik, userKey)
	binary.BigEndian.PutUint64(ik[len(userKey):], (seq<<8)|uint64(kind))
	return ik
}

func userKeyOf(ik []byte) []byte {
	if len(ik) < trailerLen {
		return ik
	}
	return ik[:len(ik)-trailerLen]
}

func trailerOf(ik []byte) uint64 {
	if len(ik) < trailerLen {
		return 0
	}
	return binary.BigEndian.Uint64(ik[len(ik)-trailerLen:])
}

func seqOf(ik []byte) uint64 { return trailerOf(ik) >> 8 }
func kindOf(ik []byte) uint8 { return uint8(trailerOf(ik) & 0xff) }

// compareInternal orders keys in iteration order: user key asc, then seq/kind
// trailer descending. Returns -1 if a < b, 0 if equal, +1 if a > b.
func compareInternal(a, b []byte) int {
	ua, ub := userKeyOf(a), userKeyOf(b)
	if c := compareBytes(ua, ub); c != 0 {
		return c
	}
	ta, tb := trailerOf(a), trailerOf(b)
	switch {
	case ta > tb:
		return -1
	case ta < tb:
		return 1
	default:
		return 0
	}
}

func compareBytes(a, b []byte) int {
	// bytes.Compare without importing bytes everywhere keeps call sites short.
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i] != b[i] {
			if a[i] < b[i] {
				return -1
			}
			return 1
		}
	}
	switch {
	case len(a) < len(b):
		return -1
	case len(a) > len(b):
		return 1
	default:
		return 0
	}
}

// seekUserKey builds an internal key that sorts at the first record of userKey
// (newest version), for use with sorted seek searches.
func seekUserKey(userKey []byte) []byte {
	ik := make([]byte, len(userKey)+trailerLen)
	copy(ik, userKey)
	for i := len(userKey); i < len(ik); i++ {
		ik[i] = 0xff
	}
	return ik
}

// sortInternalKeys sorts internal keys in engine iteration order.
func sortInternalKeys(keys [][]byte) {
	sort.Slice(keys, func(i, j int) bool { return compareInternal(keys[i], keys[j]) < 0 })
}
