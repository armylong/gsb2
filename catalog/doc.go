package catalog

// Package catalog implements an offline, batch-oriented directory store with
// copy-on-write versions.
//
// # Store layout
//
// A store is a directory:
//
//	<dir>/catalog.lock          advisory writer lock (one writer per store)
//	<dir>/catalog-<gen>.dat     data file; every commit in gen N writes here
//
// Each data file contains:
//
//	[0, superSize)              two page-sized superblock slots (one current)
//	[superSize, EOF)            pages; page p lives at superSize + p*PageSize
//
// # Commit protocol
//
// A commit never overwrites a page that a retained version can reach. New
// pages go at ids >= the published allocator mark, the file is synced, the new
// superblock is written into the inactive slot, and the file is synced again.
//
//	A crash before the superblock write   -> previous state; new pages are
//	                                         unreachable and truncated away
//	                                         open, so restart is idempotent.
//	A torn superblock write              -> CRC fails, sibling slot wins.
//	A crash after the second sync         -> new state.
//
// There is no redo log to replay: recovery is "choose the newest superblock
// whose CRC validates and whose file has the published length". Repeating it
// always produces the same result, and a batch's changes are either all
// visible or all absent.
//
// # Versions and readers
//
// Each commit publishes a root with a new sequence. Up to MaxReadVersions
// roots stay addressable, each pinning its generation file. Pages are
// immutable, so a cursor walking an old root reads precisely that commit's
// records regardless of concurrent swaps, deletes, or compaction.

// PageSize is the fixed on-disk size of every page.
const PageSize = 8192

// superSize is the space reserved at the start of a data file for the two
// superblock slots.
const superSize = 2 * PageSize

const (
	superMagic    = "GSCATLG3"
	formatVersion = 3
	lockName      = "catalog.lock"
	filePrefix    = "catalog-"
	fileSuffix    = ".dat"
	defaultMaxVer = 20
)

// defaultMemoryBudget is the resident cap when Options does not set one.
const defaultMemoryBudget = 96 << 20
