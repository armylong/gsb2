# Illustration Annotation Stream Format (IASF)

A design file embeds one or more illustration annotation *sections*. The parser
reads them as a stream: bytes may arrive in chunks of any size, including one
byte at a time, and every split must produce identical output.

## Grammar

```
document   := ws* section* ws*
section    := header ( attribute | note | revision | blank )* end
header     := "##figure" ws id linefeed
id         := bare-token                  ; e.g. FIG-012 or 插图7
attribute  := key ws? "=" ws? value linefeed
key        := bare-token (no '=')
note       := "@" ws? value linefeed
revision   := "revision" ws version ( ws timestamp )? ws? ":" ws? value linefeed
value      := quoted | heredoc | bare
quoted     := '"' ( char | escape )* '"'
            | "'" ( char | escape )* "'"
escape     := "\" ( 'n' | 'r' | 't' | '\' | '"' | "'" | '`' | '/' | '0'
            | 'u' 4HEX | 'u{' 1..6HEX '}' | 'x' 2HEX | any )
heredoc    := "<<-" ws? tag linefeed  content linefeed tag-only-line
end        := "##end" ws id ws? linefeed   ; id must equal the header id
```

* A line is terminated by LF or CRLF. A lone CR is content.
* `bare-token` runs until whitespace or one of `"` `'` `` ` `` `=` `#` `@`;
  a backslash escapes the next character.
* Leading and trailing whitespace on a line is ignored. A blank line is
  ignored. `#` at line start (other than a header/end marker) begins a comment
  running to end of line.
* A value that begins with `@` is a bare token containing `@` only when it is
  the note marker at the start of a line; inside a value `@` is a delimiter, so
  quote values that need one.
* Unknown `key = value` attributes are kept verbatim. Unknown line kinds
  produce a diagnostic but do not end the section, except as noted below.
* A heredoc's closing line is exactly the tag, optionally surrounded by
  whitespace, with no other content.
* Long content is never held whole: values whose raw content exceeds the
  inline limit are streamed with `field-open` / `field-chunk` / `field-close`
  events whose chunk boundaries depend only on the configured chunk size and
  on values that have already been confirmed, never on how the input was
  split.

## End-marker damage

The end line must be `##end <id>` with the same id as the header. If the
section is closed by something else (`##end` with a different or missing id, a
bare `##end` followed by text, a truncated marker at end of input, or a new
`##figure` header), the parser reports `damaged-end-marker` with a range that
begins at the end of the last well-formed record and ends at the first
contradicting byte. The damaged section's records before that point are kept
and its final revision is reported. Parsing then resumes at the next
`##figure` line, which is a fully independent section.

A section that never terminates before end of input is reported as
`unterminated`; if the only thing missing is trailing whitespace or the
newline after an otherwise valid end marker, it is not an error.

## Guarantee

For any byte string that is a valid document, feeding it as one chunk, as
random slices, or as single bytes yields the same events, the same source
positions, and the same final revision. The parser never resolves ambiguous
bytes early: an incomplete UTF-8 sequence or an unfinished quoted value is
held until more bytes arrive.
