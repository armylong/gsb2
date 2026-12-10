# gosplit — streaming statement splitter for manifest files

`gosplit` reads a script manifest in arbitrary chunks and emits one event
stream per statement: a begin, zero or more raw data runs, and an end that
carries the exact source span plus completeness. Complete statements are the
only ones that belong in a directory; an incomplete statement carries the
byte offset of the delimiter that was never closed.

The same input produces the same statements, the same text and the same
offsets no matter how it is chunked. Statements that end on a terminator are
delivered before the next chunk, so callers can publish finished items
immediately; later input (padding, a damaged tail, EOF) never revisits,
repeats or rewrites what was already delivered.

## Building and running

```sh
go build ./...
go test ./...

go run ./cmd/gosplit -text testdata/sample.manifest
go run ./cmd/gosplit -config testdata/manifest.json -text -chunk 1 testdata/sample.manifest
```

`-chunk N` only changes how many bytes are fed per read; output must be
identical for any N. `-raw` emits `index<TAB>start<TAB>end<TAB>complete`
instead of JSON lines. Without a file argument the manifest is read from
stdin, so a pipeline can stream it without materialising it.

## Delimiter declaration

`-config` takes a JSON file layered over the built-in dialect. Every field is
optional; an explicit `[]` clears that list.

```json
{
  "terminators": ["\n", "\r\n"],
  "quotes": [
    {"open": "\"", "close": "\"", "escape": "\\"},
    {"open": "`", "close": "`"},
    {"open": "\"\"\"", "close": "\"\"\""}
  ],
  "line_comments": ["#", "##"],
  "block_comments": [{"open": "/*", "close": "*/", "nested": true}],
  "skip_bom": true
}
```

Rules the parser relies on, enforced by `Config.Validate`:

- **Longest match wins.** `##` beats `#`, `"""` beats `"`, `\r\n` beats `\r`.
  Tokens beginning at the same position must be distinct; a token may not be
  enumerated twice.
- **Delimiters relevant in several states** (terminators, quote openers,
  line comments, block openers) are prefix-free as a *set* only in the
  sense that a longer token simply wins; ambiguities that would need
  unbounded lookahead are rejected.
- A quote's `escape` is at most one byte and may not appear inside its close
  delimiter.
- A nested block comment needs distinct open and close delimiters.
- No delimiter other than a terminator may contain a line break.

Quoted regions may contain line breaks and terminators. Inside a quote every
other delimiter is literal, so `#`, `/*` and terminators do not end it.
Inside a line comment everything up to the terminator is literal, so a
block-comment opener, a quote opener, or another `#` does not end it. Inside a
block comment the closers/terminators are literal; when `nested` is set
openers balance closers, so a `*/` inside a nested pair is not the end.

## Statement model

```go
type Event struct {
    Kind EventKind   // EventBegin, EventData, EventEnd
    Stmt Statement   // Index, Start, End, Complete, Err
    Data []byte      // valid only during Handle
}
```

- `Start`/`End` are zero-based byte offsets into the whole input; `End` is
  exclusive. `Data` runs concatenate to exactly `input[Start:End]`, so callers
  may hash or copy without any parser-side buffer.
- Leading whitespace before a statement (spaces, tabs, blank lines) is not
  part of the span. A leading UTF-8 BOM is skipped when `skip_bom` is set.
- A terminator that ends a statement is not included in the span. A line
  comment's bytes *are* included, because they are part of the statement's
  own text.
- A statement that ends because the stream ends (no final terminator) is
  **complete**, as is a line comment that runs to EOF. Only an unclosed quote
  or block comment makes a statement **incomplete**; its `Err` names the
  construct and the offset of the delimiter that opened it.

The handler may return an error to abort the scan. `Write` and `Close` then
keep returning that error; no further events are produced and no earlier
statement is re-emitted.

## Memory contract

The parser retains at most one maximal delimiter across read boundaries
(held in `Scanner.hold`) and a copy of any straddling tail in an internal
work buffer; it never holds a statement body, however long. `TestHugeInput
MemoryCeiling` streams a 1 GiB manifest containing 10 MiB statements (plus a
256 MiB single statement in `TestHugeStatementNotBuffered`) and asserts
post-GC live heap stays under 32 MiB while the handler discards every byte
it is given. The throughput is roughly 400 MB/s on the test machine.

Sample input for reproduction: `testdata/sample.manifest` (multi-line quotes,
nested comments, comment/quote-masked delimiters, CRLF-able, and an unclosed
tail) and `testdata/manifest.json` (a declaration that uses longest-match
tokens).
