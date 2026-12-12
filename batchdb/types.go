// Package batchdb is an embedded, crash-safe database for coating-line
// test-wafer batches. It stores batches of samples (试片), lets samples be
// added, corrected (补称) and voided, and hands readers immutable snapshots
// that stay stable while new work is committed.
//
// Design overview
//
//   - Writes go through a group-committed write-ahead log. A write batch is
//     signed for (签收) when Receipt.Wait returns after its WAL frame has been
//     synced. Every WAL frame holds one complete write batch, so a frame that
//     survives a crash is recovered whole and a frame that does not is lost
//     whole.
//   - Data lives in an in-memory table plus immutable sorted files on disk.
//     A snapshot is identified by a sequence number, not by pinned files: while
//     it is open, compaction retains the one version of each sample it can see
//     (its floor) and rewrites everything else, so an open report never loses
//     samples while maintenance still reclaims most of the space.
//   - All operations of one WriteBatch share one base sequence number, so
//     they become visible to readers atomically. Competing corrections to the
//     same sample are ordered by commit order, which is WAL/sign-for order.
package batchdb

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"time"
)

// BatchID identifies one coating run / batch.
type BatchID uint64

// SampleNo is the test-wafer number inside a batch.
type SampleNo uint32

// OpKind describes the payload stored for a key.
type OpKind uint8

const (
	// KindBatch is a batch header. Its key is ("b", BatchID).
	KindBatch OpKind = 1
	// KindOriginal is a first weighing of a sample.
	KindOriginal OpKind = 2
	// KindCorrected is a re-weighing (补称) of a sample.
	KindCorrected OpKind = 3
	// KindVoided retires a sample.
	KindVoided OpKind = 4
)

func (k OpKind) String() string {
	switch k {
	case KindBatch:
		return "batch"
	case KindOriginal:
		return "original"
	case KindCorrected:
		return "corrected"
	case KindVoided:
		return "voided"
	default:
		return fmt.Sprintf("op(%d)", uint8(k))
	}
}

// Sample is one visible sample version as returned by a Snapshot.
type Sample struct {
	Batch  BatchID
	No     SampleNo
	Weight float64 // grams
	Kind   OpKind
	At     time.Time
	Seq    uint64 // commits are ordered by this value
}

// BatchInfo describes a batch header written with WriteBatch.CreateBatch.
type BatchInfo struct {
	ID        BatchID
	CreatedAt time.Time
	Seq       uint64
}

// Sentinel errors.
var (
	ErrClosed      = errors.New("batchdb: store is closed")
	ErrStoreFailed = errors.New("batchdb: store entered a failed state")
	ErrInvalid     = errors.New("batchdb: invalid argument")
	ErrBatchTooBig = errors.New("batchdb: write batch has too many operations")
	ErrEmptyBatch  = errors.New("batchdb: write batch has no operations")
	ErrCorrupt     = errors.New("batchdb: corrupt data file")
	ErrAborted     = errors.New("batchdb: maintenance aborted")
)

// Options configures a Store. Zero values select the defaults shown.
type Options struct {
	// MemtableBytes is the in-memory write buffer. Default 8 MiB.
	MemtableBytes int
	// BlockCacheBytes bounds the shared read cache. Default 16 MiB.
	BlockCacheBytes int
	// BlockBytes is the target uncompressed block size of on-disk tables.
	BlockBytes int
	// L0CompactTrigger is the number of L0 tables that triggers compaction.
	L0CompactTrigger int
	// L1Bytes is the target size of level 1; deeper levels grow by ten.
	L1Bytes int64
	// TableTargetBytes is the target size of one compacted table. Default 8 MiB.
	TableTargetBytes int64
	// DisableBackgroundCompaction is intended for deterministic tests.
	DisableBackgroundCompaction bool
}

func (o Options) withDefaults() Options {
	if o.MemtableBytes <= 0 {
		o.MemtableBytes = 8 << 20
	}
	if o.BlockCacheBytes <= 0 {
		o.BlockCacheBytes = 16 << 20
	}
	if o.BlockBytes <= 0 {
		o.BlockBytes = 4 << 10
	}
	if o.L0CompactTrigger <= 0 {
		o.L0CompactTrigger = 4
	}
	if o.L1Bytes <= 0 {
		o.L1Bytes = 32 << 20
	}
	if o.TableTargetBytes <= 0 {
		o.TableTargetBytes = 8 << 20
	}
	return o
}

// Stats is a point-in-time view of the store, mainly for tests and operations
// dashboards.
type Stats struct {
	// VisibleSeq is the newest signed-for base sequence.
	VisibleSeq uint64
	// NumTables is the number of table files referenced by the current version.
	NumTables int
	// NumSnapshots is the number of snapshots that have not been closed.
	NumSnapshots int
	// MemtableBytes is the approximate heap used by all live memtables.
	MemtableBytes int64
	// WALBytes is the size of WAL segments not yet retired.
	WALBytes int64
	// LiveBytes is the size of table files referenced by the current version.
	LiveBytes int64
	// ObsoleteBytes is the size of table files no live version references;
	// they are deleted as soon as no open snapshot needs them.
	ObsoleteBytes int64
	// DiskBytes is the size of every regular file in the database directory.
	DiskBytes int64
	// BlockCacheBytes is the memory used by the read cache.
	BlockCacheBytes int64
	BlockCacheHits  uint64
	BlockCacheMiss  uint64
	Flushes         uint64
	Compactions     uint64
}

const (
	seqShift = 16
	seqMask  = (1 << seqShift) - 1
	maxOps   = seqMask
	// seqAll marks "every operation of this base sequence".
	seqAll = seqMask

	prefixBatch  = 'b'
	prefixSample = 's'
	batchKeyLen  = 9
	sampleKeyLen = 13
	valueLen     = 17
	// wireOpLen is the encoded size of one operation inside a WAL frame.
	wireOpLen = 29
)

func joinSeq(base uint64, op uint32) uint64 { return base<<seqShift | uint64(op) }

func makeBatchKey(dst []byte, id BatchID) []byte {
	dst = append(dst, prefixBatch)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(id))
	return append(dst, b[:]...)
}

func makeSampleKey(dst []byte, id BatchID, no SampleNo) []byte {
	dst = append(dst, prefixSample)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(id))
	dst = append(dst, b[:]...)
	var n [4]byte
	binary.BigEndian.PutUint32(n[:], uint32(no))
	return append(dst, n[:]...)
}

func parseSampleKey(k []byte) (BatchID, SampleNo, bool) {
	if len(k) != sampleKeyLen || k[0] != prefixSample {
		return 0, 0, false
	}
	return BatchID(binary.BigEndian.Uint64(k[1:9])), SampleNo(binary.BigEndian.Uint32(k[9:13])), true
}

func encodeValue(dst []byte, kind OpKind, weight float64, at time.Time) []byte {
	dst = append(dst, byte(kind))
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], math.Float64bits(weight))
	dst = append(dst, b[:]...)
	binary.BigEndian.PutUint64(b[:], uint64(at.UnixNano()))
	return append(dst, b[:]...)
}

func decodeValue(v []byte) (kind OpKind, weight float64, at time.Time, ok bool) {
	if len(v) != valueLen {
		return 0, 0, time.Time{}, false
	}
	kind = OpKind(v[0])
	weight = math.Float64frombits(binary.BigEndian.Uint64(v[1:9]))
	ns := int64(binary.BigEndian.Uint64(v[9:17]))
	return kind, weight, time.Unix(0, ns).UTC(), true
}
