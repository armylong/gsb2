package streamyaml

import (
	"fmt"
	"strconv"
	"strings"
)

// errIncomplete signals that a quoted/flow construct needs more bytes/lines.
var errIncomplete = fmt.Errorf("streamyaml: construct incomplete")

// lineInfo is one physical line with indentation pre-classified.
type lineInfo struct {
	// no is the 1-based physical line number.
	no int
	// raw is the line content without its line ending and without a
	// trailing CR.
	raw string
	// indent is the count of leading ASCII spaces.
	indent int
	// tabCol is the 1-based byte column of the first tab inside the
	// leading indentation, or 0 when there is none.
	tabCol int
	// blank reports whether the line is empty or whitespace only.
	blank bool
	// text is raw with the leading spaces removed.
	text string
}

// makeLine classifies a physical line. Columns are 1-based byte columns.
func makeLine(no int, raw string) *lineInfo {
	li := &lineInfo{no: no, raw: raw}
	i := 0
	for i < len(raw) && raw[i] == ' ' {
		i++
	}
	li.indent = i
	if i < len(raw) && raw[i] == '\t' {
		li.tabCol = i + 1
	}
	rest := raw[i:]
	li.text = rest
	li.blank = strings.Trim(rest, " \t") == ""
	return li
}

// stripComment removes a trailing YAML comment. A '#' starts a comment
// only at the beginning of the line or when preceded by whitespace, and
// never inside a quoted string. The input is a single physical line (no
// newline).
func stripComment(s string) string {
	var inSingle, inDouble bool
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case inDouble:
			if c == '\\' && i+1 < len(s) {
				i++ // skip escaped byte
				continue
			}
			if c == '"' {
				inDouble = false
			}
		case inSingle:
			if c == '\'' {
				if i+1 < len(s) && s[i+1] == '\'' {
					i++ // doubled quote is an escaped quote
					continue
				}
				inSingle = false
			}
		default:
			switch c {
			case '"':
				inDouble = true
			case '\'':
				inSingle = true
			case '#':
				if i == 0 || s[i-1] == ' ' || s[i-1] == '\t' {
					return s[:i]
				}
			}
		}
	}
	return s
}

// trimValue removes leading/trailing spaces and tabs from a value fragment.
func trimValue(s string) string { return strings.Trim(s, " \t") }

// findMapSeparator finds the colon that separates a plain mapping key from
// its value. The colon must be followed by a space, a tab or end of input.
// It returns the byte index of the colon, or -1.
func findMapSeparator(s string) int {
	for i := 0; i < len(s); i++ {
		if s[i] != ':' {
			continue
		}
		if i+1 == len(s) || s[i+1] == ' ' || s[i+1] == '\t' {
			return i
		}
	}
	return -1
}

// scanQuotedInline scans a quoted scalar that is entirely contained in s,
// where s[0] is the opening quote. It returns the decoded value, the index
// immediately after the closing quote and the style. It returns
// errIncomplete when the quote is not closed within s.
func scanQuotedInline(s string) (value string, end int, style Style, err error) {
	if len(s) == 0 {
		return "", 0, Plain, errIncomplete
	}
	switch s[0] {
	case '\'':
		var raw strings.Builder
		i := 1
		for i < len(s) {
			c := s[i]
			if c == '\'' {
				if i+1 < len(s) && s[i+1] == '\'' {
					raw.WriteByte('\'')
					i += 2
					continue
				}
				return foldQuotedNewlines(raw.String()), i + 1, SingleQuoted, nil
			}
			raw.WriteByte(c)
			i++
		}
		return "", 0, SingleQuoted, errIncomplete
	case '"':
		dec, closeRel, derr := decodeDoubleQuoted(s[1:])
		if derr != nil {
			return "", 0, DoubleQuoted, derr
		}
		// closeRel is the closing quote's index within body = s[1:];
		// its index in s is 1+closeRel, so the first byte after it is
		// at index closeRel+2.
		return dec, closeRel + 2, DoubleQuoted, nil
	default:
		return "", 0, Plain, fmt.Errorf("not a quoted scalar")
	}
}

// decodeDoubleQuoted decodes the body of a double-quoted scalar (the bytes
// after the opening quote up to and including the closing quote is NOT
// expected; end is the index within body of the closing quote). It returns
// the decoded string and the index of the closing quote relative to body.
// Real newlines are folded using YAML-like rules.
func decodeDoubleQuoted(body string) (string, int, error) {
	var b strings.Builder
	i := 0
	for i < len(body) {
		c := body[i]
		if c == '"' {
			return b.String(), i, nil
		}
		if c == '\n' || c == '\r' {
			// Fold a raw line break (and following indentation) to a space;
			// a blank line becomes a newline.
			i = appendFoldedBreak(&b, body, i)
			continue
		}
		if c != '\\' {
			b.WriteByte(c)
			i++
			continue
		}
		// Escape sequence.
		i++
		if i >= len(body) {
			return "", 0, &ParseError{Offset: i, Msg: "unterminated escape sequence"}
		}
		esc := body[i]
		switch esc {
		case '0':
			b.WriteByte(0)
			i++
		case 'a':
			b.WriteByte(7)
			i++
		case 'b':
			b.WriteByte(8)
			i++
		case 't':
			b.WriteByte('\t')
			i++
		case 'n':
			b.WriteByte('\n')
			i++
		case 'v':
			b.WriteByte(11)
			i++
		case 'f':
			b.WriteByte(12)
			i++
		case 'r':
			b.WriteByte('\r')
			i++
		case 'e':
			b.WriteByte(27)
			i++
		case ' ':
			b.WriteByte(' ')
			i++
		case '"':
			b.WriteByte('"')
			i++
		case '/':
			b.WriteByte('/')
			i++
		case '\\':
			b.WriteByte('\\')
			i++
		case 'N':
			b.WriteRune('\u0085') // U+0085 next line
			i++
		case '_':
			b.WriteRune('\u00a0') // U+00A0 non-breaking space
			i++
		case 'L':
			b.WriteRune('\u2028') // U+2028 line separator
			i++
		case 'P':
			b.WriteRune('\u2029') // U+2029 paragraph separator
			i++
		case 'x':
			v, ni, ok := hexEscape(body, i+1, 2)
			if !ok {
				return "", 0, &ParseError{Offset: i + 1, Msg: fmt.Sprintf("invalid \\x escape at offset %d", i)}
			}
			b.WriteRune(rune(v))
			i = ni
		case 'u':
			v, ni, ok := hexEscape(body, i+1, 4)
			if !ok {
				return "", 0, &ParseError{Offset: i + 1, Msg: fmt.Sprintf("invalid \\u escape at offset %d", i)}
			}
			b.WriteRune(rune(v))
			i = ni
		case 'U':
			v, ni, ok := hexEscape(body, i+1, 8)
			if !ok {
				return "", 0, &ParseError{Offset: i + 1, Msg: fmt.Sprintf("invalid \\U escape at offset %d", i)}
			}
			b.WriteRune(rune(v))
			i = ni
		case '\n', '\r':
			// Escaped line continuation: drop the break and leading whitespace.
			if esc == '\r' && i+1 < len(body) && body[i+1] == '\n' {
				i += 2
			} else {
				i++
			}
			for i < len(body) && (body[i] == ' ' || body[i] == '\t') {
				i++
			}
		default:
			return "", 0, &ParseError{Offset: i, Msg: fmt.Sprintf("unknown escape sequence \\%c", esc)}
		}
	}
	return "", 0, errIncomplete
}

// hexEscape reads n hex digits starting at body[start], returning the value
// and the index after the digits.
func hexEscape(body string, start, n int) (int, int, bool) {
	if start+n > len(body) {
		return 0, start, false
	}
	s := body[start : start+n]
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		return 0, start, false
	}
	return int(v), start + n, true
}

// foldQuotedNewlines applies YAML-like line folding to a quoted scalar body
// that has no backslash escapes (single-quoted style): a single raw line
// break plus following indentation folds to one space; runs of blank lines
// become newlines.
func foldQuotedNewlines(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); {
		if s[i] == '\n' || s[i] == '\r' {
			i = appendFoldedBreak(&b, s, i)
		} else {
			b.WriteByte(s[i])
			i++
		}
	}
	return b.String()
}

// appendFoldedBreak processes a raw CR/LF at body[i], appends the folded
// separator to b and returns the index after the consumed break, the
// following indentation and any blank lines.
func appendFoldedBreak(b *strings.Builder, body string, i int) int {
	nl := 1
	if body[i] == '\r' && i+1 < len(body) && body[i+1] == '\n' {
		nl = 2
	}
	j := i + nl
	blanks := 0
	for j < len(body) {
		if body[j] == ' ' || body[j] == '\t' {
			j++
			continue
		}
		if body[j] == '\n' || body[j] == '\r' {
			blanks++
			if body[j] == '\r' && j+1 < len(body) && body[j+1] == '\n' {
				j += 2
			} else {
				j++
			}
			continue
		}
		break
	}
	if blanks > 0 {
		b.WriteString(strings.Repeat("\n", blanks))
	} else {
		b.WriteByte(' ')
	}
	return j
}

// lineColAt maps a byte offset in a accumulated multi-line fragment to
// 1-based line/column. raw[0] is located at baseLine/baseCol.
func lineColAt(raw string, off, baseLine, baseCol int) (int, int) {
	line, col := baseLine, baseCol
	if off > len(raw) {
		off = len(raw)
	}
	for i := 0; i < off; i++ {
		if raw[i] == '\n' {
			line++
			col = 1
		} else {
			col++
		}
	}
	return line, col
}
