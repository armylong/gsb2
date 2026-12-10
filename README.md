# gsb2 — segmented local time-series store

A C++20 embedded storage engine for time-series metrics: high-concurrency
batch appends on the write path, range scans by `(series, time-window)` on the
read path, and periodic compaction/archival underneath. Built so that
out-of-order backfill points and range-delete tombstones survive multi-level
merges and crash recovery without resurrecting deleted data or losing the
newest point.

## Layout

```
include/tsdb/     public API (tsdb.h) and internal headers
src/
  codec.cpp       CRC-32C, record / segment / sparse-index / manifest formats
  format.cpp      fs primitives, crash-hooked temp+fsync+rename persistence
  wal.cpp         append-only WAL with per-frame CRC and prefix-only replay
  merge.cpp       LSN-aware resolution of points, overwrites and tombstones
  segment.cpp     immutable segment, lazily loaded, indexed seek
  engine.cpp      write path, recovery, flush, compaction, snapshot queries
  db.cpp          public facade
tests/
  model.h         in-memory oracle used by every differential test
  test_basic.cpp  overwrite / delete / backfill / flush / compaction / reopen
  test_model.cpp  ~140k randomized window scans vs the oracle, plus concurrent
  test_races.cpp  snapshot flush race, tombstone eviction, abort/reopen, orphans
  test_stress.cpp sustained concurrent writers + readers + maintenance
  crash_sim.cpp   independent fault injector (truncate before/after, bit flip)
scripts/
  build.sh        ASan+UBSan build (also --tsan, --release)
  run_tests.sh    runs every suite; non-zero exit on any failure
```

## Data model and API

```cpp
tsdb::Options opt; opt.dir = "/path";
auto db = tsdb::DB::Open(opt);          // recovers a crashed dir first

db->Put("cpu.load", 1'700'000'000, "0.4");
db->PutBatch({{"cpu.load", 1'700'000'001, "0.5"}, ...});
db->DeleteRange("cpu.load", 1'700'000'000, 1'700'000'100);  // inclusive
db->Range("cpu.load", t0, t1);          // ordered by ts, tombstones applied
db->Flush(); db->CompactAll(); db->WaitIdle(); db->Close();
```

* **Same timestamp, later write wins.** Every mutation gets a strictly
  increasing *LSN* while the engine lock is held, and is WAL-durable before the
  call returns. "Later write wins" means "higher LSN wins", regardless of which
  memtable, segment or level holds a copy.
* **Out-of-order backfill** is an ordinary write with a later LSN. It is
  correctly visible even inside a previously deleted range, because visibility
  is ordered by LSN, not by timestamp.
* **Range deletes** are tombstones `(series, [t0,t1], lsn T)`. A point with
  lsn P is hidden iff `P < T` and its ts lies in the range. A point written
  *after* the delete is visible.

## Why deletes never resurrect and merges never lose the newest point

All delete visibility is decided in one function, `MergeRecords` in
`src/merge.cpp`, used by both queries and compaction:

* Points at equal `(series, ts)` are reduced to the max-LSN copy.
* A tombstone hides only points with a strictly smaller LSN.
* A tombstone may be **physically dropped** (it is the only record ever
  removed) when `T <= minLSN(outside) - 1`, where `minLSN(outside)` is the
  minimum LSN of every record *not participating in that merge* — other
  segments, sealed tables, and the active table, all sampled under the same
  locks. Every record outside the merge then has lsn > T and therefore cannot
  be hidden by the dropped tombstone. If the merge covers all live records,
  the tombstones are dropped only after every point they could hide was
  resolved *inside* the merge. The bound is a function of LSN ranges only, so
  it is correct for backfilled points written long after their timestamps.

Compaction therefore **cannot** drop a tombstone while any older layer it must
shadow still exists, which is exactly the classic "deleted data reappears after
compaction" bug this engine avoids.

## Concurrency model

Locks (always acquired in this order; the last two are never nested with `mu_`
held in the opposite direction):

* `op_mu_` — serialises maintenance (flush, compaction, publish, reaping).
* `commit_mu_` — serialises LSN reservation with the WAL append; a leaf lock.
  Holding it makes a published manifest's `wal_floor` exact: every acknowledged
  record has already been applied to memory under the same lock.
* `mu_` — `shared_mutex` over in-memory state (active table, sealed list,
  segment list, counters). Queries take it *shared* and copy the record rows
  they need **under it**, then scan immutable segment files outside it.

A query captures its in-memory rows, its segment `shared_ptr` list and a reader
pin atomically under `mu_`. Segments are immutable; a `shared_ptr` keeps a
segment's data alive. Segment *files* are retired after their manifest is
published and are unlinked only in `DrainGarbageIfIdle`, which runs when the
last reader pin drops. A lazy-loading segment can therefore never lose its
backing file between "snapshot captured" and "records read".

Flushes swap the active table into the sealed list under `mu_`; since the
query captured either the table (in active/sealed) or the resulting segment
(never both), a concurrent flush is never double counted or missed.

## Durability and formatting

Every persistent file is either immutable or generation-numbered, written to a
temp name, fsynced, `rename`d into place, and read back to verify before it is
referenced:

* **Segment** `<id>.sst`: 52-byte crc-sealed header (magic, version, LSN
  range, body length, body crc, record count), length+crc-prefixed records, a
  body crc, an end magic.
* **Sparse index** `<id>.idx`: series → first-record ordinal, crc-sealed.
* **Manifest** `meta/MANIFEST-<gen>`: crc-sealed header and a 24-byte tail
  repeating generation and count plus a body crc and its own crc. Several
  generations are retained. On restart the newest manifest that verifies
  *and* whose segments all exist and match is selected; a torn or bit-flipped
  newest manifest falls back to an older fully-verifiable one.
* **WAL** `wal/WAL-<start-lsn>`: `[magic|len|crc]` frames. Replay is
  prefix-only: the first incomplete frame ends the log. A complete frame with a
  bad CRC, or malformed framing before EOF, is treated as corruption and
  recovery refuses to open rather than silently dropping acknowledged writes —
  unless that whole WAL file lies at or below the selected manifest's floor,
  in which case its records are already in segments and damage is irrelevant.
* Each WAL append is read back and compared before acknowledgement
  (`Options::verify_wal_writes`); a corrupted commit is fumbled into an error,
  never a "successful" write whose payload silently differs.

`wal_floor` means "every WAL record with lsn <= floor is represented by this
manifest's segments". It is monotone across generations, so replaying above a
newer floor is always a subset of replaying above an older one and cannot miss
a record. Retained-manifest segment ids are protected from deletion, so any
retained manifest can still be selected on a later restart. WAL files are
deleted only when their successor epoch starts at or below the minimum floor of
all retained manifests.

On startup: torn temp files are deleted; unreferenced segment files (orphans
from a crash between write and publish, or mid-compaction) are deleted; the
selected manifest's state is loaded, WAL above its floor is replayed into an
L0 segment, and a recovered store is published and reaped.

## Crash injection

`CrashHooks` (in `tsdb.h`) is installed by the caller and consulted on every
durable write:

* `before_write(path, offset, chunk)` may edit the chunk (single-bit flip) and
  returns the number of bytes to write; returning fewer than the chunk’s length
  truncates that file at the chosen offset and aborts the operation (a torn
  temp file remains). WAL appends roll the log back to the previous size so a
  failed append never leaves a partial frame.
* `after_sync(path, &truncate_to)` runs after a file reaches its final name and
  may truncate it to any byte offset. For the WAL it can only cut bytes written
  by the current append, modelling an interrupted append.

`tests/crash_sim.cpp` is a standalone harness: it drives a randomized
workload (puts, batches, range deletes, flushes, compactions), arms one
injection at a random file/byte/chunk, abandons the handle (`Abort()`), reopens
(which recovers), and compares the entire series space against the oracle —
then **forces compaction and scans again**, then **reopens once more** to
validate the post-compaction manifest. It reports how many injections
actually fired and fails a scenario whose injection never reached its target
(a no-op scenario is a harness miss, not a pass).

```
build/crash_sim --scenarios 200
build/crash_sim --mode truncate-after --kind manifest --chunk 3 --byte 40
build/crash_sim --mode bitflip --kind wal --chunk 2 --byte 77
```

`kind` is one of `sst`, `idx`, `manifest`, `wal`, `any`; staged `*.tmp` files
are classified by their final name.

## Building and testing

```bash
scripts/build.sh                 # clang++, ASan + UBSan, -Wall -Wextra
scripts/run_tests.sh             # every suite must pass
scripts/run_tests.sh --quick     # smaller budgets
scripts/build.sh --tsan && build/test_stress   # race detector build
```

The suite covers:

* **Correctness oracle** — ~140k randomized range scans during a 30k-op history
  of puts, backfills and overlapping deletes, plus 20k post-reopen scans: zero
  mismatches.
* **Concurrency** — multiple writers, several readers, and flush/compaction
  churn in parallel; per-series exact-value comparison at the end; a dedicated
  test proves a flush is never double counted and a tombstone is never evicted
  while an older layer exists.
* **Stress** — 150k puts across 6 writer threads with 5 concurrent readers and
  ongoing maintenance, then range-delete churn under scans.
* **Crash** — 80+ injected scenarios across truncate-before / truncate-after /
  bit-flip × sst / idx / manifest / wal, each validated before and after a
  forced compaction and a final reopen.

### Sanitizer notes

ASan and UBSan run every test; TSan (`--tsan`) runs the race and stress suites
with zero reported races. LeakSanitizer (`detect_leaks`) is not supported on
this host's toolchain, so leak checking is done via TSan/ASan heap accounting
(ZERO UAF/OOB reports) and by the tests exercising both clean `Close()` and
crash-like `Abort()` teardown paths.

## Implementation notes / limits

* Segments load fully into memory on first access (bounded by
  `level_target_bytes`); the sparse index gives a series seek, and range
  tombstones force a scan of the queried series' full span so a delete that
  starts before the window still shadows points inside it.
* A single engine instance assumes one writer process; concurrent `DB` handles
  on the same directory are not coordinated with an OS lock.
* `Options::verify_wal_writes` costs one read per commit and exists so injected
  or silent payload corruption becomes a failed commit instead of a false ack.
