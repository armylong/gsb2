package streamyaml

import (
	"fmt"
	"strings"
)

// flowComplete reports whether raw contains one complete top-level flow
// collection starting at raw[0] ('[' or '{'), with only whitespace and
// comments after its closing bracket. It returns false (with nil error)
// when more input lines are needed (unbalanced brackets or an open quote).
func flowComplete(raw string) (bool, *ParseError) {
	depth := 0
	var quote byte
	opened := false
	i := 0
	for i < len(raw) {
		c := raw[i]
		if quote != 0 {
			if quote == '"' {
				if c == '\\' && i+1 < len(raw) {
					i += 2
					continue
				}
				if c == '"' {
					quote = 0
				}
			} else {
				if c == '\'' {
					if i+1 < len(raw) && raw[i+1] == '\'' {
						i += 2
						continue
					}
					quote = 0
				}
			}
			i++
			continue
		}
		switch c {
		case '\'', '"':
			quote = c
		case '#':
			if i == 0 || raw[i-1] == ' ' || raw[i-1] == '\t' || raw[i-1] == '\n' || raw[i-1] == '\r' {
				for i < len(raw) && raw[i] != '\n' {
					i++
				}
			}
		case '[', '{':
			depth++
			opened = true
		case ']', '}':
			depth--
			if opened && depth == 0 {
				// Top-level collection closed; the rest must be blank/comment.
				rest := raw[i+1:]
				if !flowTrailingOK(rest) {
					return true, &ParseError{Msg: "unexpected content after flow collection"}
				}
				return true, nil
			}
			if depth < 0 {
				return true, &ParseError{Msg: "unbalanced flow collection closing bracket"}
			}
		}
		i++
	}
	if quote != 0 {
		return false, nil
	}
	return false, nil
}

// flowTrailingOK reports whether rest consists only of whitespace and
// comments.
func flowTrailingOK(rest string) bool {
	for i := 0; i < len(rest); {
		c := rest[i]
		if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
			i++
			continue
		}
		if c == '#' && (i == 0 || rest[i-1] == ' ' || rest[i-1] == '\t' || rest[i-1] == '\n' || rest[i-1] == '\r') {
			for i < len(rest) && rest[i] != '\n' {
				i++
			}
			continue
		}
		return false
	}
	return true
}

// flowScanner is a recursive-descent parser for a complete flow fragment.
type flowScanner struct {
	p         *Parser
	s         string
	pos       int
	baseLine  int
	baseCol   int
	baseDepth int
	maxDepth  int
	depth     int
}

func (fs *flowScanner) loc(off int) (int, int) {
	return lineColAt(fs.s, off, fs.baseLine, fs.baseCol)
}

func (fs *flowScanner) errAt(off int, format string, args ...any) error {
	line, col := fs.loc(off)
	return &ParseError{Line: line, Column: col, Msg: fmt.Sprintf(format, args...)}
}

func (fs *flowScanner) skipWS() {
	for fs.pos < len(fs.s) {
		c := fs.s[fs.pos]
		if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
			fs.pos++
			continue
		}
		if c == '#' && (fs.pos == 0 || fs.s[fs.pos-1] == ' ' || fs.s[fs.pos-1] == '\t' || fs.s[fs.pos-1] == '\n' || fs.s[fs.pos-1] == '\r') {
			for fs.pos < len(fs.s) && fs.s[fs.pos] != '\n' {
				fs.pos++
			}
			continue
		}
		break
	}
}

// parseFlowValue parses one flow value at fs.pos and emits its events.
// path is the full path of the value node.
func (fs *flowScanner) parseValue(path Path) error {
	fs.skipWS()
	if fs.pos >= len(fs.s) {
		return errIncomplete
	}
	c := fs.s[fs.pos]
	switch c {
	case '[':
		return fs.parseSeq(path)
	case '{':
		return fs.parseMap(path)
	case '\'', '"':
		start := fs.pos
		val, end, style, err := scanQuotedInline(fs.s[fs.pos:])
		if err == errIncomplete {
			return errIncomplete
		}
		if pe, ok := err.(*ParseError); ok && pe.Msg != "" && strings.Contains(pe.Msg, "escape") {
			line, col := fs.loc(start + 1)
			return &ParseError{Line: line, Column: col, Msg: pe.Msg}
		}
		if err != nil {
			return fs.errAt(start, "%v", err)
		}
		line, col := fs.loc(start)
		fs.p.emit(Event{Kind: Value, Path: path.Clone(), Value: val, Style: style, Line: line, Column: col, Null: false})
		fs.pos += end
		return nil
	default:
		return fs.parsePlainValue(path)
	}
}

func (fs *flowScanner) checkDepth(openOff int) error {
	// fs.depth is the number of already-open flow brackets; the bracket
	// being opened adds one more nesting level.
	if fs.baseDepth+fs.depth+1 > fs.maxDepth {
		return fs.errAt(openOff, "nesting depth exceeds limit %d", fs.maxDepth)
	}
	return nil
}

// flowDepth reports the current flow bracket nesting.
func (fs *flowScanner) flowDepth() int { return fs.depth }

func (fs *flowScanner) parseSeq(path Path) error {
	openOff := fs.pos
	if err := fs.checkDepth(openOff); err != nil {
		return err
	}
	line, col := fs.loc(openOff)
	fs.p.emit(Event{Kind: SeqStart, Path: path.Clone(), Line: line, Column: col})
	fs.pos++ // consume '['
	fs.depth++
	defer func() { fs.depth-- }()

	fs.skipWS()
	if fs.pos < len(fs.s) && fs.s[fs.pos] == ']' {
		fs.pos++
		fs.p.emit(Event{Kind: SeqEnd, Path: path.Clone(), Line: line, Column: col})
		return nil
	}
	idx := 0
	for {
		itemPath := path.Append(IndexSeg(idx))
		if err := fs.parseValue(itemPath); err != nil {
			return err
		}
		idx++
		fs.skipWS()
		if fs.pos >= len(fs.s) {
			return errIncomplete
		}
		switch fs.s[fs.pos] {
		case ',':
			fs.pos++
			fs.skipWS()
			if fs.pos < len(fs.s) && fs.s[fs.pos] == ']' {
				fs.pos++
				fs.p.emit(Event{Kind: SeqEnd, Path: path.Clone(), Line: line, Column: col})
				return nil
			}
			if fs.pos >= len(fs.s) {
				return errIncomplete
			}
		case ']':
			fs.pos++
			fs.p.emit(Event{Kind: SeqEnd, Path: path.Clone(), Line: line, Column: col})
			return nil
		default:
			return fs.errAt(fs.pos, "expected ',' or ']' in flow sequence")
		}
	}
}

func (fs *flowScanner) parseMap(path Path) error {
	openOff := fs.pos
	if err := fs.checkDepth(openOff); err != nil {
		return err
	}
	line, col := fs.loc(openOff)
	fs.p.emit(Event{Kind: MapStart, Path: path.Clone(), Line: line, Column: col})
	fs.pos++ // consume '{'
	fs.depth++
	defer func() { fs.depth-- }()

	fs.skipWS()
	if fs.pos < len(fs.s) && fs.s[fs.pos] == '}' {
		fs.pos++
		fs.p.emit(Event{Kind: MapEnd, Path: path.Clone(), Line: line, Column: col})
		return nil
	}
	for {
		fs.skipWS()
		if fs.pos >= len(fs.s) {
			return errIncomplete
		}
		key, keyStyle, keyLine, keyCol, err := fs.parseFlowKey(path)
		if err != nil {
			return err
		}
		keyPath := path.Append(KeySeg(key))
		fs.p.emit(Event{Kind: Key, Path: path.Clone(), Key: key, Style: keyStyle, Line: keyLine, Column: keyCol})

		fs.skipWS()
		if fs.pos >= len(fs.s) {
			return errIncomplete
		}
		if fs.s[fs.pos] != ':' {
			// Flow set entry "{key}" is a mapping with null value.
			fs.p.emit(Event{Kind: Value, Path: keyPath.Clone(), Value: "", Style: Plain, Line: keyLine, Column: keyCol, Null: true})
		} else {
			fs.pos++ // consume ':'
			fs.skipWS()
			if fs.pos >= len(fs.s) {
				return errIncomplete
			}
			if fs.s[fs.pos] == ',' || fs.s[fs.pos] == '}' {
				fs.p.emit(Event{Kind: Value, Path: keyPath.Clone(), Value: "", Style: Plain, Line: keyLine, Column: keyCol, Null: true})
			} else if err := fs.parseValue(keyPath); err != nil {
				return err
			}
		}

		fs.skipWS()
		if fs.pos >= len(fs.s) {
			return errIncomplete
		}
		switch fs.s[fs.pos] {
		case ',':
			fs.pos++
			fs.skipWS()
			if fs.pos < len(fs.s) && fs.s[fs.pos] == '}' {
				fs.pos++
				fs.p.emit(Event{Kind: MapEnd, Path: path.Clone(), Line: line, Column: col})
				return nil
			}
			if fs.pos >= len(fs.s) {
				return errIncomplete
			}
		case '}':
			fs.pos++
			fs.p.emit(Event{Kind: MapEnd, Path: path.Clone(), Line: line, Column: col})
			return nil
		default:
			return fs.errAt(fs.pos, "expected ',' or '}' in flow mapping")
		}
	}
}

// parseFlowKey parses a mapping key in flow context.
func (fs *flowScanner) parseFlowKey(parent Path) (key string, style Style, line, col int, err error) {
	start := fs.pos
	ln, cl := fs.loc(start)
	if fs.s[start] == '\'' || fs.s[start] == '"' {
		val, end, st, perr := scanQuotedInline(fs.s[start:])
		if perr == errIncomplete {
			return "", 0, 0, 0, errIncomplete
		}
		if perr != nil {
			return "", 0, 0, 0, fs.errAt(start, "%v", perr)
		}
		fs.pos += end
		return val, st, ln, cl, nil
	}
	// Plain key: read until ':' (separator), ',' or '}'.
	i := fs.pos
	for i < len(fs.s) {
		c := fs.s[i]
		if c == ':' {
			break
		}
		if c == ',' || c == '}' || c == ']' {
			break
		}
		if c == '#' && i > 0 && (fs.s[i-1] == ' ' || fs.s[i-1] == '\t' || fs.s[i-1] == '\n') {
			break
		}
		i++
	}
	if i >= len(fs.s) {
		return "", 0, 0, 0, errIncomplete
	}
	rawKey := strings.TrimSpace(fs.s[fs.pos:i])
	key = normalizeFlowPlain(rawKey)
	fs.pos = i
	return key, Plain, ln, cl, nil
}

// parsePlainValue reads a plain scalar in flow context.
func (fs *flowScanner) parsePlainValue(path Path) error {
	start := fs.pos
	i := fs.pos
	for i < len(fs.s) {
		c := fs.s[i]
		if c == ',' || c == ']' || c == '}' {
			break
		}
		if c == '#' && i > 0 && (fs.s[i-1] == ' ' || fs.s[i-1] == '\t' || fs.s[i-1] == '\n' || fs.s[i-1] == '\r') {
			break
		}
		i++
	}
	if i >= len(fs.s) {
		// Could be an unclosed construct only if we are at EOF; plain
		// value itself is complete at EOF in a finished fragment, but the
		// caller checks bracket balance first.
	}
	raw := fs.s[start:i]
	val := normalizeFlowPlain(raw)
	line, col := fs.loc(start)
	fs.p.emit(Event{Kind: Value, Path: path.Clone(), Value: val, Style: Plain, Line: line, Column: col, Null: isNullToken(val)})
	fs.pos = i
	return nil
}

// normalizeFlowPlain folds runs of whitespace (including newlines) into a
// single space and trims.
func normalizeFlowPlain(s string) string {
	var b strings.Builder
	prevSpace := true
	for _, r := range s {
		if r == ' ' || r == '\t' || r == '\n' || r == '\r' {
			if !prevSpace {
				b.WriteByte(' ')
				prevSpace = true
			}
			continue
		}
		b.WriteRune(r)
		prevSpace = false
	}
	return strings.TrimSpace(b.String())
}

func isNullToken(v string) bool {
	switch v {
	case "", "~", "null", "Null", "NULL":
		return true
	}
	return false
}
