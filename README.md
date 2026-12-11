# lampread — incremental supplier lamp-list reader (Go)

`lampread` reads supplier lamp lists into one import entry point. Each batch
arrives as its own byte stream and declares its own character encoding, column
order and separator conventions; batches may differ from each other and may be
uploaded from several sources at once.

The reader parses the **original bytes** rather than transcoding the batch, so
every position it reports is a byte offset into the file the supplier sent.
Remark text is decoded and handed over in pieces as it arrives, so a record
with an arbitrarily long, multi-line remark costs the reader no growing
memory. Any split of the network stream gives the same delivered items and the
same positions.

## Building and testing

```sh
go build ./...
go test ./...              # includes a 512 MiB streaming memory test
go test -short ./...       # skips the long memory test
go test ./lamp -bench .
```

## Declaring a batch

```go
type Dialect struct {
    Batch, Source string   // batch id, source id (defaults to Batch)
    Encoding      string   // utf-8 (default), gbk, gb18030, big5, shift_jis,
                           // euc-jp, euc-kr, iso-8859-1, windows-1252,
                           // utf-16le, utf-16be
    Columns       []string // declared order; must name lamp, qty and remark
    Delimiter     string   // default ","
    Quote         string   // default `"`; NoQuote disables quoting
    Escape        string   // optional, e.g. `\`
    Newline       string   // auto (default), lf, crlf, cr
    HasHeader     bool
    SkipBlank     *bool    // default true
    TrimSpace     *bool
    KeyColumns    []string // business key; defaults to the lamp column
}
```

Column names are matched by role (`lamp` / `灯号` / `编号` …, `qty` / `数量` …,
`remark` / `备注` / `说明` …); a batch may put them in any order and add extra
columns. A declaration that cannot be used returns a `*DialectError` carrying
the batch and source id, and never affects other batches.

## Reading

```go
im := lamp.New(lamp.Options{Handler: func(ev lamp.Event) error { ... }})
b, err := im.BeginBatch(dialect)   // *DialectError on a bad declaration
b.Feed(chunk)                      // any split, including one byte at a time
b.Close()                          // reports a record cut off by end of batch
```

`Importer` is the single entry point shared by every batch. `Collect` is a
convenience wrapper for tests and small inputs; for real imports use `New`
with a handler and let the caller retain the results.

Events:

- `EventItem` — a complete record: `Batch`, `Source`, `Lamp`, `Quantity`,
  `QuantityRaw`, `RemarkLen`, `Complete`, `Confirmed`, `Duplicate`, and
  `Fields []Field` with each field's `Start`/`End` byte span.
- `EventError` — a rejected record: `ErrorInfo` with `Batch`, `Source`, `Code`,
  `RowStart`, `RowEnd`, and the offending field's index and span.
- `EventPairData` / `EventPairEnd` — the decoded remark as fixed-size pieces
  (default 32 KiB, cut on UTF-8 rune boundaries). Piece boundaries depend only
  on the decoded remark, never on how the network split the input.

Rows and errors also carry `RowStart`/`RowEnd` and the logical `Line` of the
record start. `RowEnd` excludes the terminating newline; for a record cut off
by the end of the stream it is the stream length.

## What counts as an error

`field_count` (a row has more or fewer fields than declared), `missing_lamp`,
`bad_quantity`, `header_mismatch` (the header row disagrees with the declared
column order or count), `junk_after_quote`, `field_too_long` (a non-remark
value over 64 KiB), `unterminated_quote` and `truncated_record` (end of stream
inside a record). Every error names the batch, the source, the row start and
the field span where that is meaningful. One bad record never suppresses the
records after it, and one bad batch never suppresses another batch.

A remark may contain newlines, quotes, and text identical to the delimiter
inside a quoted field. A newline in an unquoted field always ends the row; that
is the declared convention, not a continuation.

## Confirming business items

`Provenance` (`MemoryStore` by default) keeps every observation, including
incomplete and rejected ones, keyed by the business key. `Observe` confirms an
item only when the observation is complete and the key has never been confirmed
before:

```go
obs := store.Lookup("L-101") // both the cut-off upload and the retransmission
```

So a batch that was cut off and later retransmitted in full leaves both sources
discoverable, and each business item is confirmed exactly once. `Record.Confirmed`
says this observation is the confirmation; `Record.Duplicate` says a confirmation
already existed.

## Memory

The parser holds at most one pending token (delimiter, quote, escape or newline,
whichever is longest) plus the tail of the latest feed, and remark pieces of
`PieceSize` decoded bytes. It never buffers a record's remark. The acceptance
run (`TestLongRemarkMemory`, 512 MiB of single-record batches with 512 KiB
multi-line remarks) stays about 3 MiB above baseline heap. The provenance index
is caller-retained result data: its size follows the number of distinct
business keys, not the input size; a disk-backed `Provenance` can be supplied
for a fixed budget with millions of keys.

## Command line

```sh
go run ./cmd/lampread -chunk 4096 testdata/basic.csv
go run ./cmd/lampread -decls ':|\' -chunk 1 testdata/pipe.txt
```

`-decls` takes one `encoding:delimiter:quote:escape:newline` entry per file,
in order; `\t`, `\n`, `\r` and `\\` are understood. Items print as JSON lines,
errors go to stderr, and `-stats` prints a summary.
