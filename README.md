# linebook

`linebook` archives the marking log books ("划线记忆册") that come off the
rail-marking robot, validates them, lets you spot-check a huge book without
loading it, and salvages whatever is independently recoverable from a damaged
one.  Everything here is C11 with no third-party dependencies.

## Build

```
make            # builds ./linebook
make test       # unit + integration tests
make fuzz       # deterministic mutation-fuzz smoke test
```

## Commands

```
linebook import   <legacy.bin> <archive.lbx> [--salvage] [--tmp DIR]
linebook verify   <archive.lbx> [--jump]
linebook list     <archive.lbx> [--jump] [--limit N] [--json]
linebook find     <archive.lbx> <segment>
linebook dups     <archive.lbx>
linebook sample   <archive.lbx> [--count 10] [--seed N]
linebook export   <archive.lbx> <legacy.bin> [--version keep|1|2]
linebook bench    <archive.lbx>
```

`import` stages sorted runs and the half-written archive in `$TMPDIR` (or
`--tmp DIR`); the archive appears atomically, so a crash never leaves a
partial `.lbx` under the final name.

`--jump` drives `verify`/`list` from the archive's on-disk index instead of
walking physical pages in order.  Both paths validate every page and must
print the same segment order and the same bad-page ranges; the test suite
asserts that byte for byte.

Exit codes: `0` complete / clean, `2` archive is usable but contains damage or
holes (salvage output), `1` failure.  `find` separately returns `3` when the
segment is valid but has no records.

`list --json` emits one JSON object per record with both the raw supplier
fields and the interpreted UTC/local times.  `list --limit N` stops after N
records without marking the archive as damaged.

## Legacy supplier book

A book is a sequence of 1024-byte pages, little-endian throughout.  Two
supplier versions exist and may alternate page by page inside one book.

Page header (64 bytes):

| off | size | field |
|----:|-----:|-------|
| 0 | 4 | magic `LBPG` |
| 4 | 1 | version, 1 or 2 |
| 5 | 1 | record width, 16 or 32 |
| 6 | 2 | flags |
| 8 | 4 | declared page number (1-based) |
| 12 | 4 | supplier day counter (`raw_day_index`) |
| 16 | 8 | handover sequence (`handover_id`) |
| 24 | 8 | handover boundary, UTC seconds (`handover_epoch`) |
| 32 | 4 | local UTC offset in minutes |
| 36 | 4 | record count |
| 40 | 4 | payload length in bytes |
| 44 | 4 | page CRC32C over all 1024 bytes with bytes 44..47 zeroed |
| 48 | 4 | header CRC32C over bytes 0..47 with bytes 44..47 zeroed |
| 52 | 12 | reserved, zero |
| 64 | 960 | payload |

V1 record (16 bytes), `slot = 0..59`:

| off | size | field |
|----:|-----:|-------|
| 0 | 4 | segment number (u32) |
| 4 | 4 | signed distance, mm (i32) |
| 8 | 4 | local seconds since the handover boundary |
| 12 | 4 | record CRC32C over bytes 0..11 |

V2 record (32 bytes), `slot = 0..29`:

| off | size | field |
|----:|-----:|-------|
| 0 | 8 | segment number (u64) |
| 8 | 8 | signed distance, mm (i64) |
| 16 | 4 | local seconds since the handover boundary |
| 20 | 1 | direction: +1 / -1 / 0 |
| 21 | 1 | reserved |
| 22 | 2 | reserved |
| 24 | 4 | supplier sequence number |
| 28 | 4 | record CRC32C over bytes 0..27 |

Unused payload bytes are zero.  A page whose payload length disagrees with
`record_count * record_width` is a **length conflict**; a page whose version
and record width disagree, or whose records decode under a different version
than the magic-valid page claims, is a **version conflict**.  Both are reported
with the byte offset at which certainty ends.

### Time interpretation

`handover_epoch` is the UTC instant at which the device's logical day began
(the shift handover).  A record's absolute time is

```
abs_time = handover_epoch + raw_local_secs
```

The supplier `raw_day_index` is kept verbatim and is allowed to wrap or reset
between suppliers.  The archive stores a normalised `day_index` computed as the
local calendar day of `handover_epoch`, so a wrapping counter can never move a
record to another day.  For V1 records the direction is unknown (0); it is not
guessed from the distance sign.

### Duplicate registrations

A duplicate group is keyed by `(segment, direction, raw_local_secs)`.  Two
records in a group are the same registration when their absolute times agree,
or when they come from different supplier versions and different supplier day
counters (the known cross-day re-registration bug).  The first registration by
absolute time wins; later ones are tagged `LB_RECF_DUP` and share a group id.
The group report lists, for every member, its source page, supplier version,
handover id, handover time and interpreted time, which identifies the handover
the registration belongs to.

## Archive format (`.lbx`)

All little-endian.  Header 4096 bytes at offset 0, then data pages of 4096
bytes, then the index array, then the damage array, then a 512-byte footer.

Header:

| off | size | field |
|----:|-----:|-------|
| 0 | 8 | magic `LBARCH01` |
| 8 | 4 | format version (1) |
| 12 | 4 | page size (4096) |
| 16 | 4 | record size (72) |
| 20 | 4 | flags (bit0: salvage/source had damage) |
| 24 | 8 | data page offset (4096) |
| 32 | 8 | data page count |
| 40 | 8 | record count |
| 48 | 8 | index offset |
| 56 | 8 | index entries (= data page count) |
| 64 | 8 | damage offset |
| 72 | 8 | damage entries |
| 80 | 8 | footer offset |
| 88 | 8 | source size |
| 96 | 8 | source pages (complete 1024-byte units) |
| 104 | 8 | source pages good |
| 112 | 8 | source pages bad |
| 120 | 8 | duplicate groups |
| 128 | 8 | created epoch (UTC seconds) |
| 136 | 8 | reserved |
| 144 | 56 | reserved |
| 200 | 16 | archive uuid |
| 216 | 8 | index hash |
| 224 | 8 | damage hash |
| 232 | 4 | header CRC32C over bytes 0..231 with this field zeroed |
| 236 | 3760 | zero |

Data page header (64 bytes), followed by 56 records of 72 bytes:

| off | size | field |
|----:|-----:|-------|
| 0 | 4 | magic `LBAP` |
| 4 | 1 | format version (1) |
| 5 | 1 | kind (0 data) |
| 6 | 2 | header size (64) |
| 8 | 8 | physical page number (1-based) |
| 16 | 8 | record count |
| 24 | 4 | source page (0 when none) |
| 28 | 1 | source version (0 mixed) |
| 29 | 1 | flags: 1 salvaged, 2 continued from previous archive page |
| 30 | 1 | reserved |
| 31 | 1 | reserved |
| 32 | 8 | handover epoch |
| 40 | 8 | handover id |
| 48 | 4 | normalised day index |
| 52 | 4 | raw day index |
| 56 | 4 | utc offset, minutes |
| 60 | 4 | page CRC32C over the whole page with bytes 60..63 zeroed |

Archive record (72 bytes):

| off | size | field |
|----:|-----:|-------|
| 0 | 8 | segment |
| 8 | 8 | signed distance, mm |
| 16 | 8 | absolute time, UTC seconds |
| 24 | 8 | handover epoch |
| 32 | 8 | handover id |
| 40 | 4 | raw local seconds |
| 44 | 4 | raw day index |
| 48 | 4 | normalised day index |
| 52 | 4 | utc offset, minutes (signed) |
| 56 | 1 | direction |
| 57 | 1 | source version |
| 58 | 1 | supplier record slot |
| 59 | 1 | flags: 1 duplicate, 2 salvaged |
| 60 | 2 | duplicate group |
| 62 | 2 | source_index (16-bit slot) |
| 64 | 4 | supplier source page |
| 68 | 4 | reserved |

Index entry (32 bytes): `first_segment u64`, `last_segment u64`,
`page_no u64`, `page_offset u64`.  One entry per data page.  Entries are in
physical page order; the jump path binary-searches on `first_segment`/`last_segment`
and then validates the candidate pages exactly as the sequential path does.

Damage entry (32 bytes): `source_page_first u32`, `source_page_last u32`,
`source_offset u64`, `code u32`, `reserved u32`, `extra u64`.  A range of
supplier pages that could not be recovered; `code` is the `lb_diag_code`
value that made the range unusable.  No synthetic page is ever produced to
stand in for a hole.

Footer (512 bytes): magic `LBFTR001`, duplicate of index/damage offsets and
counts, page count, record count, index hash, damage hash, footer CRC32C.
Opening an archive validates header CRC, footer CRC, index hash, damage hash
and every referenced offset; a mismatch is reported, never silently repaired.

## Damage handling

`import` is all-or-nothing by default: the first byte whose meaning is no
longer certain stops the import, a diagnostic names that byte, the supplier
page and the declared page, and no archive is written.

`import --salvage` keeps every supplier page whose header and page checksum
validate, plus the leading records of a truncated last page whose individual
record CRCs still pass.  It never fills a hole with a synthetic page: the hole
is written to the damage table as the declared page range it covers, and a
missing page is simply absent.  The command reports `source-hole:` lines and
exits 2.

When the archive itself is later found to have a bad data page (bit rot,
partial copy), `verify`/`list` report the page number, the range it belongs
to, and continue with the pages on either side.  The index is advisory: if an
index entry disagrees with the physical page layout, the physical page is read
and an `index-mismatch` line is printed, so sequential and jump reads can
never disagree about which records exist or which pages are bad.

## Performance and memory

* Sequential walk uses one 1 MiB read buffer and one 4 KiB page; `bench`
  reports MiB/s over the whole file and on a warm cache comfortably exceeds
  the 180 MB/s target.
* `sample` picks `count` non-adjacent data pages with a seeded splitmix64
  PRNG and reads only those pages.  Peak extra memory is the 4 KiB page
  buffer plus `count` 64-bit page numbers (plus small table blocks), so ten
  samples cost well under 24 MB on any archive size.
* Jump lookups use the index through a 64 KiB block cache (32 bytes per
  4 KiB page, ~0.8% of the file) and touch only the candidate pages.
* Import sorts records with an external merge sort: a bounded in-memory
  buffer, sorted runs in unlinked temp files, then a heap-based k-way merge.
  A 2.2 GB, 35-million-record book imports with a ~110 MB peak RSS.
* `tests/lb_memory` asserts the sampling budget; `tests/fuzz.sh` runs 200
  deterministic mutations and requires no crash or signal in either module.

## Testing

```
make test   # unit, archive-contract, CLI contract, memory budget
make fuzz   # deterministic mutation fuzz
```
