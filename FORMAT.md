# Kiln Trial Log Format (KTL)

A trial log is a chain of kilns. Each kiln declares its number, an optional
recipe with an explicit effective sample range, and the samples that were
fired. Every record is one line, terminated by LF, CRLF or a lone CR; a mix of
terminators in one file is accepted.

```
kiln K-0912
recipe 0001..0050 "透明釉 12%"
sample 0001 1180 "升温偏快，延长保温"
sample 0002 1210
end K-0912
```

## Grammar

```
log        := blank* ( kiln-record | comment-free junk )*
kiln-record := "kiln" ws number record-end
              ( recipe | sample )*
              ( "end" ws number record-end | <missing> )
recipe     := "recipe" ws range ws note record-end
sample     := "sample" ws number ws temperature [ ws note ] record-end
end        := "end" ws number record-end
range      := number ".." number | "*..*" | "*.." number | number "..*"
number     := DIGIT+                         ; sample numbers keep leading zeros
temperature:= [ "+" | "-" ] DIGIT+ [ "." DIGIT+ ]
note       := '"' note-char* '"'
record-end := ( LF | CRLF | CR ) | end-of-input
```

* Whitespace runs of spaces and tabs separate fields. Leading and trailing
  whitespace on a line is ignored, as is a completely blank line.
* A byte-order mark at the very start of the stream is ignored.
* Sample numbers are unsigned decimal integers. They are compared numerically,
  so `0007`, `7` and `007` are the same sample number, while the record keeps
  the text exactly as written. Recipes use the numeric value, so `0007` falls
  inside `0001..0050`.
* `*` on either side of a recipe range is unbounded. A range whose start is
  greater than its end is rejected.
* Temperatures are degrees Celsius. A record keeps both the parsed number and
  the source spelling (`tempC`, `tempRaw`).

## Notes

Notes are the only field that may span lines. Their conventions are:

| Source            | Decoded value    |
| ----------------- | ---------------- |
| `""`              | `"`              |
| `\"`              | `"`              |
| `\\`              | `\`              |
| `\n` `\r` `\t`    | LF, CR, TAB      |
| `\uXXXX`          | that code point  |
| `\u{1F704}`       | that code point  |
| LF, CRLF, CR      | LF               |
| `\` + anything else | kept verbatim, reported as `bad_escape` |

A note is the last field of its record. Text other than whitespace after the
closing quote is reported as `junk_after_note`; the record itself is still
confirmed.

Anything inside a note is data, including text that looks like `end K-0912` or
`kiln K-2`. This is what stops records from leaking into the previous kiln when
a retransmitted log contains the word "end" in the middle of a note.

The one exception is deliberate: if a note is missing its closing quote and a
later line *begins* with `kiln` followed by whitespace, the parser reports
`unterminated_note` and resumes at that line, which is treated as the start of a
new, independent kiln. `end` is never a resume point, precisely because it is
legitimate note content.

## Records and positions

Every record event carries:

* `raw` — the exact source text without its terminator. For a record whose note
  was streamed, `raw` is `null`; its source is the concatenation of the note
  chunks' `raw` fields.
* `rawBytes` — the source byte count of `raw`.
* `range` — half-open byte offsets `[start, end)` into the concatenation of all
  chunks fed to the parser. `start` and `end` also carry a 1-based line and a
  1-based byte column.

Byte offsets are into the original UTF-8 bytes, so a Chinese character advances
the offset by three.

## Streaming

The parser is resumable at byte granularity. Feeding the same bytes as one
buffer, in arbitrary slices or one byte at a time produces identical events,
values, source text and ranges.

A note whose decoded size is at or below `noteInlineLimit` arrives inline as
`{ streamed: false, raw, value, rawBytes }`. A larger note is instead announced
with `note-open`, delivered as `note-chunk` pieces of at most `notePieceBytes`
decoded bytes (always ending on a code-point boundary, with escapes and doubled
quotes never split), and closed with `note-close`. Its `NoteField` is
`{ streamed: true, id, kind, rawBytes }`. Piece boundaries depend only on the
note content, never on how the input was chunked.

## Damage

A record is confirmed only when its line is complete and every field in it is
valid. When the parser reaches a point it cannot resolve it emits a
`diagnostic` with:

* `range` — the earliest source span whose meaning is undecidable;
* `confirmedThrough` — the position just past the last record that was
  delivered and is still valid.

Records before `confirmedThrough` are never retracted. The next `kiln` line
starts a fully independent kiln, so a damaged kiln never swallows its
neighbours.

Diagnostics and their usual causes:

| Code                  | Meaning                                                     |
| --------------------- | ----------------------------------------------------------- |
| `unknown_line`        | line does not start with a known record type                 |
| `record_outside_kiln` | `sample`/`recipe` before any `kiln`                          |
| `malformed_header`    | malformed `kiln` line                                        |
| `malformed_end`       | malformed `end` line                                         |
| `malformed_sample`    | extra text in a sample, or an oversized token                |
| `malformed_recipe`    | recipe without a quoted body                                 |
| `bad_sample_number`   | sample number is not digits only                             |
| `bad_temperature`     | temperature is not a decimal number                          |
| `bad_recipe_range`    | recipe range is malformed or backwards                       |
| `bad_escape`          | unknown escape inside a note (warning; kept verbatim)        |
| `junk_after_note`     | text after the closing quote (warning; record still kept)    |
| `unterminated_note`   | note not closed before a new `kiln` line or end of input     |
| `kiln_end_mismatch`   | `end` names a different kiln than the open one               |
| `missing_kiln_end`    | a kiln was superseded by another `kiln` or end of input      |
| `stray_kiln_end`      | `end` with no open kiln (warning)                            |
