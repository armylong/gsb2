// Package rigging implements a local, embedded booking store for theater
// load-in sheets (装台单): stage rigging points (吊点) are claimed for time
// slots, one request may atomically claim several points, requests can be
// cancelled by id, every decision is durable before its receipt is returned,
// and historical receipts stay queryable after changeovers, crashes and
// history cleanup.
//
// Concurrency & ordering: a single store-wide mutex serializes all commits
// and every committed receipt gets a monotonically increasing sequence
// number, so the final occupancy and all confirmed receipts always form one
// consistent total order — two crews can never both walk away with the same
// rigging point.
//
// Durability: every mutation is appended to the write-ahead log and fsynced
// before its receipt is returned, so a receipt that was handed out survives
// a power cut; a torn WAL tail is truncated on recovery. Apply is
// idempotent by request id: a request whose outcome is unknown can be
// re-sent safely and returns its original receipt without double-booking.
//
// Snapshots: Snapshot() pins a consistent read view as of one commit
// sequence (上一班的查阅版本). Paging it to the last entry never mixes in
// later commits, and it stays readable across Cleanup until Close.
//
// Storage layout in the store directory:
//
//	wal-NNNNNN.log   append-only commit log (CRC-framed, torn tail truncated)
//	rcpt-NNNN.seg    immutable sorted receipt segments, sparse-indexed
//	ckp-NNNN.ckp     checkpoint of live occupancy
//	manifest.json    seq, checkpoint, live segments, WAL generation
//
// Memory stays bounded regardless of history size: receipts live in a
// memtable (bounded by Options.MemtableBytes, default 32 MiB) that flushes
// to disk segments, segment lookups go through a sparse footer index with
// O(1) preads, and merges stream through fixed-size buffers.
package rigging
