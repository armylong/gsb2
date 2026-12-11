# 称量单增量导入器 (weigh-slip incremental importer)

A streaming, split-invariant importer for the text streams field weighing
instruments copy out. It handles quoted values with raw newlines and doubled
quotes, CJK text, leading blank lines, two decimal number dialects, and
arbitrary chunk boundaries — including a producer that reconnects at a
different byte every time.

The single requirement it is built around: **the same byte stream, cut at any
point(s), must produce exactly the same delivered records** — same values,
same order, same sequence numbers, and the same end reason. Anything still in
flight when a producer disconnects is only diagnosed; already-delivered slips
stay valid.

## Usage

```js
const { createImporter } = require('./src/importer');

const importer = createImporter({
  numberFormat: 'auto',          // 'auto' | 'dot-decimal' | 'comma-decimal'
  onRecord: (record) => sink.write(record),       // optional
  onDiagnostic: (diagnostic) => log.write(diagnostic), // optional
});

for await (const chunk of input) {   // any Buffer / Uint8Array / string slices
  for (const event of importer.push(chunk)) handle(event);
}
for (const event of importer.end()) handle(event);
```

`push()` returns the events produced by that chunk. `end()` flushes the tail
and reports an unterminated final slip. `onRecord`/`onDiagnostic` are called
as events occur. Do not keep references to records if you care about peak
memory — the importer itself does not.

CLI:

```sh
node src/cli.js fixtures/messy-stream.wslip --pretty
node src/cli.js - --records-only < big.wslip
```

## Record shape

```json
{
  "type": "record",
  "seq": 1,
  "id": "SY-0001",
  "netWeight": "1234.56",
  "netWeightSource": "1234.56",
  "unit": "kg",
  "note": "第一行\n第二行 \"复核\" 通过",
  "endReason": "terminator",
  "endMarker": "END",
  "position": { "start": 2, "end": 145, "line": 3, "endLine": 9 }
}
```

- `netWeight` is the canonical decimal string; `netWeightSource` is the raw
  field as it appeared. The exact decimal is preserved (`1.234,56` ->
  `1234.56`), never routed through a binary float.
- `position` uses absolute **byte** offsets into the input; `start` is the
  first byte of the slip's first field line and `end` is just past the
  terminator's line feed.
- `endReason` is `terminator` for delivered records. Diagnostics carry
  `endReason: "eof"` when the stream ended mid-slip.

Diagnostics: `incomplete-record`, `invalid-net-weight`, `duplicate-field`,
`unexpected-trailing-data`, `unknown-field`, `unexpected-end`,
`record-too-large`, `line-too-long`, `stray-data`.

## Grammar

```
stream      := blank* (record blank*)*
record      := field_line+ end_line
field_line  := key sep value EOL
sep         := "=" | ":" | "："
value       := quoted | bare
quoted      := '"' (any char | '""')* '"'   // may contain raw newlines
end_line    := ws* ("END" | "结束" | "===") ws* EOL
```

Field keys: `单号 / 编号 / 记录号 / 记录标识 / id / ID`, `净重 / net /
net_weight / NET`, `单位 / unit / UNIT`, `备注 / 说明 / note / remark`.
Records require `id`, `netWeight` and `unit`; a `note` is optional.

A quoted note may contain raw newlines and even a line that looks like a
field (`净重=9.99`) or an end marker (`END`); since only the record's end
marker terminates the slip, such content can never be attributed to another
slip. This is exactly the reported bug ("一条备注跨行，后面的净重跑到了另一条
单子上").

## Number dialects

| source | auto | dot-decimal | comma-decimal |
| --- | --- | --- | --- |
| `1234.56` | `1234.56` | `1234.56` | `1234.56` |
| `1,234.56` | `1234.56` | `1234.56` | `123456` |
| `1.234,56` | `1234.56` | `1234.56` | `1234.56` |
| `1234,56` | `1234.56` | `1234,56` rejected | `1234.56` |
| `1,234` | `1234` (thousands) | `1234` | `1.234` |

`auto` reads a lone comma with exactly three trailing digits as a thousands
separator. If both dialects appear and are genuinely ambiguous, pass
`numberFormat` explicitly.

## Guarantees and how they are checked

| # | requirement | check |
| --- | --- | --- |
| 1 | id, net weight, unit, note, byte position | `test/importer.test.js`, `acceptance/RESULTS.md` |
| 2 | any split -> identical values/order/seq/endReason | `tools/fuzz-split.js`: every byte offset, byte-at-a-time, random multi-splits |
| 3 | leading blanks, raw newlines/quotes/CJK, half slip only diagnostic | fixture + unit tests |
| 4 | long note interleaved with short records doesn't touch published data | unit test + fixture `SY-0004/0005` |
| 5 | 512 MB with long notes, ≤ 24 MB extra memory | `bench/memory-run.js`, `acceptance/RESULTS.md` |

### Memory

Per-record caps (`maxRecordBytes` default 4 MiB, `maxLineBytes` default 64 KiB)
mean malformed input cannot grow memory without bound: an over-long slip is
dropped with a diagnostic and the parser resynchronises at the next end marker.
Long quotes are streamed into the note and joined once; no raw input is kept.

The 512 MB acceptance run reports a **+8.1 MB live-heap delta** after forced GC
(limit 24 MB), with the caller discarding every record. RSS is also reported
for reference; it is larger because V8's allocator retains freed pages, which
is not live importer memory.

## Commands

```sh
npm test                # unit + property tests
npm run fuzz            # exhaustive split-invariance corpus
npm run acceptance      # quick acceptance (64 MB memory case)
npm run acceptance:full # + 512 MB memory case
npm run bench:memory    # standalone 512 MB memory report
node bench/generate-large.js --bytes 536870912 > big.wslip
```

## Layout

```
src/importer.js        byte-level state machine (the importer)
src/numbers.js         decimal-dialect parser
src/cli.js    streaming CLI
fixtures/              representative raw input
acceptance/            runnable acceptance + committed results
test/                  unit and property tests
tools/fuzz-split.js    split-invariance fuzzer
bench/                 deterministic 512 MB generator + memory runner
```
