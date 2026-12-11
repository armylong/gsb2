// Package checklist implements a local, durable, versioned inventory library
// for astronomical auto-focus image lists.
//
// The domain key is FrameKey{Station, Date, Frame}: a station code, an
// observing date (YYYY-MM-DD) and a frame number. Every committed operation
// (group add, range void, focus correction, sign-off) is one atomic,
// checksummed record. Data mutations are stored as multi-version cells in
// sorted immutable segments plus a skip-list memtable; a write-ahead log
// makes every acknowledged transaction survive process exit and power loss.
//
// Read-only versions are durable named snapshots pinned at a data commit
// watermark. Pagination uses opaque keyset cursors bound to a version, so a
// reviewer can stop and resume later without missing or repeating a frame and
// always sees the same revocation result inside one snapshot.
//
// Space is reclaimed by flushing the memtable and running anchor-aware
// compaction: cell versions that no retained version can observe are dropped,
// old segment and WAL files are removed, while every registered version
// (active, closed-but-restorable) keeps exactly the history its anchor needs.
// Versions whose history was lost to a recovery gap or an explicit retention
// eviction are marked invalid with a machine-readable reason instead of being
// silently served from a newer state.
package checklist
