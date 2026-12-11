# illustration-annotation-stream

A streaming parser for the annotation sections embedded in illustration design
files. Written in TypeScript, no runtime dependencies.

Design files interleave a section header, key/value attributes, free-form author
notes, and a chain of numbered revisions. Uploads arrive in chunks, and a
preview is shown while the file is still arriving. Two things are therefore
non-negotiable:

* **Any byte slicing yields the same result.** Feeding a file as one buffer, in
  random slices, or one byte at a time produces identical records, identical
  source positions, and the same final revision.
* **Memory does not scale with input.** A 100 MB file with notes of tens of
  megabytes parses with a few megabytes of retained memory.

## Format

See [FORMAT.md](FORMAT.md). A section looks like this:

```
##figure FIG-012
title = "冬夜海报"
palette = warm
@ "作者备注：光要更暖"
revision r1 2026-01-02: "初稿"
revision r2 2026-01-04: "调整了光源"
##end FIG-012
```

Values may be bare, single-quoted, double-quoted, or heredocs (`<<-TAG`). Text
inside a value that happens to look like `##end` is data. An end marker must
repeat the header's image number.

## Requirements coverage

1. **图号、属性、作者备注、每版修订** — every record carries the image number,
   its index, the author note text, and per-revision version/timestamp.
   Quoted values keep `raw` (source escapes intact), `source` (delimiters
   included) and decoded `value`; multibyte text and heredocs are preserved
   verbatim.
2. **任意字节分片等价** — the state machine only consumes characters whose
   meaning is settled; partial keywords, half a CRLF, unfinished escapes and
   incomplete UTF-8 sequences are held. Positions are exact UTF-8 byte offsets,
   1-based line and code-point column. Verified byte-by-byte and with random
   chunk patterns in `test/parser.test.ts` and `test/diagnostics.test.ts`.
3. **直播预览只发布已确认部分** — `parser.preview()` describes only closed
   sections and, for the open one, the counts of completed records plus the
   kind of segment currently in progress. No value text is exposed until it is
   complete. Verified in `test/streaming.test.ts`.
4. **说明结束位置损坏** — when an end marker contradicts its header (wrong id,
   trailing text, truncation, or a new header with no end marker at all), the
   parser reports the first contradicting range, keeps the records before it,
   records the final revision so far, and resumes at the next `##figure` as a
   fully independent section. See `test/diagnostics.test.ts`.
5. **百 MB 混合输入、额外内存 ≤ 24 MB** — `npm run bench` generates a 100 MB
   corpus (three long notes of 10/24/40 MB plus ~117k small sections with
   revisions) and streams it. `npm test` includes a 30 MB variant. Retained
   memory is reported as live heap + external after forced collection; raw RSS
   includes V8 arena and uncollected garbage and is printed for context only.

## Usage

```ts
import { AnnotationParser } from 'illustration-annotation-stream';

const parser = new AnnotationParser({
  inlineLimit: 64 * 1024, // values up to this size arrive inline
  chunkBytes: 16 * 1024,  // deterministic streamed chunk size
  onEvent(event) {
    switch (event.type) {
      case 'section-start': /* event.imageNo */ break;
      case 'attribute':     /* event.key, event.text */ break;
      case 'note':          /* event.text */ break;
      case 'revision':      /* event.version, event.timestamp, event.text */ break;
      case 'field-open':
      case 'field-chunk':
      case 'field-close':   /* assemble or discard a long field */ break;
      case 'diagnostic':    /* event.diagnostic.range */ break;
      case 'section-end':   /* event.status, event.finalRevision */ break;
    }
  },
});

for await (const chunk of upload) {
  parser.write(chunk);
  renderPreview(parser.preview()); // confirmed records only
}
parser.end();
```

Whole-document helpers:

```ts
import { collect, parseAsync, collectAsync } from 'illustration-annotation-stream';

const doc = collect(bytes);                        // sections + diagnostics
const { parser, done } = parseAsync(upload, {      // async iterable
  onPreview: (preview) => renderPreview(preview),
});
```

Long values are never buffered whole. A field larger than `inlineLimit` is
announced with `field-open`, delivered in deterministic `field-chunk` events,
and closed with `field-close`; its record's `text` is then a descriptor
carrying `id` and `rawBytes`. Chunk boundaries depend only on the field content
and `chunkBytes`, never on input chunking.

`TextField` is a discriminated union:

* `{ streamed: false, kind, quote, heredocTag, raw, source, value, rawBytes }`
* `{ streamed: true, id, kind, quote, heredocTag, rawBytes }`

## CLI

```
npm run build
node dist/src/cli.js FILE                 # summary
node dist/src/cli.js FILE --events        # one JSON event per line
node dist/src/cli.js FILE --json          # collected document
cat FILE | node dist/src/cli.js           # stdin
```

## Tests and benchmarks

```
npm test                 # chunk-invariance, diagnostics, streaming, memory
npm run bench            # 100 MB mixed corpus, live-memory budget check
npm run bench:big        # 400 MB
```

The memory benchmark exits non-zero if retained memory exceeds the budget. It is
strongest when the V8 heap is capped, which proves nothing proportional to the
input is retained:

```
node --expose-gc --max-old-space-size=32 dist/bench/memory.js --mb 100 --budget 24
```

## Layout

```
src/utf8.ts     chunk-split-invariant UTF-8 decoding with exact invalid spans
src/input.ts    resumable cursor with exact byte/line/column tracking
src/scanner.ts  character classes and escape decoding
src/field.ts    inline vs. streamed value assembly with deterministic chunks
src/parser.ts   the state machine, preview, diagnostics, recovery
src/collect.ts  optional incremental document assembly (bounded)
src/async.ts    async iterable adapters
src/cli.ts      command line front end
bench/          corpus generator and 100 MB memory check
test/           node:test suites
```
