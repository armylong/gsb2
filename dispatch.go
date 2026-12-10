package streamyaml

import (
	"io"
	"strings"
)

// structuralLine handles a physical line while no multi-line scalar/flow
// construct is open.
func (p *Parser) structuralLine(li *lineInfo) error {
	if li.tabCol != 0 {
		return &ParseError{Line: li.no, Column: li.tabCol, Msg: "tab character is not allowed for indentation"}
	}
	trimmed := strings.TrimSpace(stripComment(li.text))
	if trimmed == "" {
		return nil // blank or comment-only line
	}
	if trimmed == "---" || trimmed == "..." {
		return p.docMarker(li, trimmed)
	}
	if strings.HasPrefix(trimmed, "%") {
		return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "YAML directives (%) are not supported by this parser"}
	}
	if p.docStarted && !p.docActive {
		return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "unexpected content after document end marker '...'"}
	}
	if !p.docStarted {
		p.docStarted = true
		p.docActive = true
		p.docSeq = 0
		p.emit(Event{Kind: DocStart, Doc: 0, Line: li.no, Column: li.indent + 1})
	}

	ind := li.indent
	for len(p.stack) > 0 {
		f := p.top()
		if ind >= f.indent {
			break
		}
		if len(p.stack) == 1 {
			// Dedent below the root container is not a valid continuation
			// of the same document.
			p.closeFrame(f)
			p.stack = p.stack[:0]
			return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "indentation is less than the document root indentation"}
		}
		p.closeFrame(f)
		p.stack = p.stack[:len(p.stack)-1]
	}

	top := p.top()
	if top == nil {
		return p.startRoot(li)
	}
	if ind > top.indent {
		return p.childLine(li, top)
	}
	// ind == top.indent
	if top.kind == fSeq {
		if !isDashLine(li.text) {
			return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "expected a sequence item starting with '-'"}
		}
		return p.seqDashLine(li, top)
	}
	if isDashLine(li.text) {
		return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "sequence dash '-' is not allowed as a mapping key at this indentation"}
	}
	return p.mapKeyLine(li, top)
}

func (p *Parser) docMarker(li *lineInfo, m string) error {
	if m == "..." {
		if p.docActive {
			p.finalizeDocument()
		}
		return nil
	}
	// "---"
	if !p.docStarted {
		p.docStarted = true
		p.docActive = true
		p.docSeq = 0
		p.emit(Event{Kind: DocStart, Doc: 0, Line: li.no, Column: 1})
		return nil
	}
	if p.docActive {
		p.finalizeDocument()
	}
	p.docSeq++
	p.docActive = true
	p.emit(Event{Kind: DocStart, Doc: p.docSeq, Line: li.no, Column: 1})
	return nil
}

func isDashLine(text string) bool {
	if text == "-" {
		return true
	}
	if len(text) >= 2 && text[0] == '-' && (text[1] == ' ' || text[1] == '\t') {
		return true
	}
	return false
}

// dashContent returns the content after the leading dash and the byte offset
// of that content within text.
func dashContent(text string) (string, int) {
	i := 1
	for i < len(text) && (text[i] == ' ' || text[i] == '\t') {
		i++
	}
	return text[i:], i
}

// lineLooksMapEntry reports whether a deeper-indented line introduces a
// mapping (key: value) rather than a plain scalar continuation.
func lineLooksMapEntry(text string) bool {
	if len(text) == 0 {
		return false
	}
	if text[0] == '\'' || text[0] == '"' {
		_, end, _, err := scanQuotedInline(text)
		if err != nil {
			return false
		}
		rest := text[end:]
		i := 0
		for i < len(rest) && (rest[i] == ' ' || rest[i] == '\t') {
			i++
		}
		return i < len(rest) && rest[i] == ':'
	}
	return findMapSeparator(text) >= 0
}

func (p *Parser) startRoot(li *lineInfo) error {
	if isDashLine(li.text) {
		f, err := p.pushSeq(Path{}, li.indent, li.no, li.indent+1)
		if err != nil {
			return err
		}
		if f == nil {
			return nil
		}
		return p.seqDashLine(li, f)
	}
	f, err := p.pushMap(Path{}, li.indent, li.no, li.indent+1)
	if err != nil {
		return err
	}
	if f == nil {
		return nil
	}
	return p.mapKeyLine(li, f)
}

// childLine handles a line indented deeper than the current frame's entry
// indent: it is the block value of the frame's pending key or bare dash.
func (p *Parser) childLine(li *lineInfo, top *frame) error {
	if top.kind == fMap {
		pk := top.pendingKey
		if pk == nil {
			return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "unexpected indentation: no pending mapping key"}
		}
		valuePath := top.path.Append(KeySeg(pk.key))
		top.pendingKey = nil
		if isDashLine(li.text) {
			sf, err := p.pushSeq(valuePath, li.indent, li.no, li.indent+1)
			if err != nil {
				return err
			}
			if sf == nil {
				return nil
			}
			return p.seqDashLine(li, sf)
		}
		if lineLooksMapEntry(li.text) {
			mf, err := p.pushMap(valuePath, li.indent, li.no, li.indent+1)
			if err != nil {
				return err
			}
			if mf == nil {
				return nil
			}
			return p.mapKeyLine(li, mf)
		}
		// A plain scalar may start on the next, more-indented line.
		p.startPlainFragment(li.text, valuePath, pk.line, pk.col, top.indent, top)
		return nil
	}

	// Sequence frame.
	pi := top.pendingItem
	if pi == nil {
		return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "unexpected indentation: no pending sequence item"}
	}
	itemPath := top.path.Append(IndexSeg(pi.index))
	top.pendingItem = nil
	if isDashLine(li.text) {
		sf, err := p.pushSeq(itemPath, li.indent, li.no, li.indent+1)
		if err != nil {
			return err
		}
		if sf == nil {
			return nil
		}
		return p.seqDashLine(li, sf)
	}
	if lineLooksMapEntry(li.text) {
		mf, err := p.pushMap(itemPath, li.indent, li.no, li.indent+1)
		if err != nil {
			return err
		}
		if mf == nil {
			return nil
		}
		return p.mapKeyLine(li, mf)
	}
	p.startPlainFragment(li.text, itemPath, pi.line, pi.col, top.indent, top)
	return nil
}

// mapKeyLine parses one "key: value" line belonging to map frame f.
func (p *Parser) mapKeyLine(li *lineInfo, f *frame) error {
	return p.processMapEntry(li.text, f, li.no, li.indent+1)
}

// processMapEntry parses a mapping entry whose key starts at s[0], located
// at 1-based column keyCol on physical line lineNo.
func (p *Parser) processMapEntry(s string, f *frame, lineNo, keyCol int) error {
	// Quoted key?
	if len(s) > 0 && (s[0] == '\'' || s[0] == '"') {
		val, end, style, err := scanQuotedInline(s)
		if err == errIncomplete {
			qs := &quoteState{
				owner: f, asKey: true,
				parentPath: f.path.Clone(), keyStyle: styleOfQuote(s[0]),
				startLine: lineNo, startCol: keyCol, baseLine: lineNo, baseCol: keyCol,
			}
			qs.raw.WriteString(s)
			p.quote = qs
			p.mode = mQuote
			return nil
		}
		if err != nil {
			return &ParseError{Line: lineNo, Column: keyCol, Msg: err.Error()}
		}
		rest := s[end:]
		i := 0
		for i < len(rest) && (rest[i] == ' ' || rest[i] == '\t') {
			i++
		}
		if i >= len(rest) || rest[i] != ':' {
			return &ParseError{Line: lineNo, Column: keyCol + end + i, Msg: "expected ':' after quoted mapping key"}
		}
		colonOff := end + i
		valuePart := rest[i+1:]
		p.emit(Event{Kind: Key, Path: f.path, Key: val, Style: style, Line: lineNo, Column: keyCol})
		return p.finishKeyValue(f, val, style, lineNo, keyCol, colonOff+1, s, valuePart)
	}

	ci := findMapSeparator(s)
	if ci < 0 {
		return &ParseError{Line: lineNo, Column: keyCol, Msg: "expected mapping key followed by ':'"}
	}
	key := strings.TrimRight(s[:ci], " \t")
	keyStyle := Plain
	p.emit(Event{Kind: Key, Path: f.path, Key: key, Style: keyStyle, Line: lineNo, Column: keyCol})
	valuePart := s[ci+1:]
	return p.finishKeyValue(f, key, keyStyle, lineNo, keyCol, ci+1, s, valuePart)
}

// finishKeyValue extracts the value fragment after the colon and either
// records a pending empty key or parses the inline value.
//
// colonByteOff is the byte offset in s of the byte immediately after the
// colon; valuePart is s[colonByteOff:].
func (p *Parser) finishKeyValue(f *frame, key string, keyStyle Style, lineNo, keyCol, colonByteOff int, s, valuePart string) error {
	_ = colonByteOff
	// Strip a trailing comment while keeping leading whitespace so we can
	// compute the value's column.
	vp := stripComment(valuePart)
	lead := 0
	for lead < len(vp) && (vp[lead] == ' ' || vp[lead] == '\t') {
		lead++
	}
	vrest := vp[lead:]
	valCol := keyCol + colonByteOff + lead // s index of first value char = colonByteOff+lead; column = keyCol + index
	valuePath := f.path.Append(KeySeg(key))

	if vrest == "" {
		f.pendingKey = &pairState{key: key, style: keyStyle, line: lineNo, col: keyCol}
		return nil
	}
	return p.parseScalarOrCollect(vrest, valuePath, lineNo, valCol, f.indent, f)
}

// seqDashLine processes the line of a block sequence dash.
func (p *Parser) seqDashLine(li *lineInfo, f *frame) error {
	text := li.text
	rest, contentOff := dashContent(text)
	itemIndex := f.nextIndex
	f.nextIndex++
	itemPath := f.path.Append(IndexSeg(itemIndex))
	dashCol := li.indent + 1
	if rest == "" {
		f.pendingItem = &itemState{index: itemIndex, line: li.no, col: dashCol}
		return nil
	}
	valCol := li.indent + contentOff + 1
	return p.parseScalarOrCollect(rest, itemPath, li.no, valCol, f.indent, f)
}

// parseScalarOrCollect dispatches an inline value fragment to the scalar
// decoder, a multi-line gatherer (quote/flow/block/plain) or an inline map
// introduced by "key:" after a dash.
//
// entryIndent is the indentation of the owning container frame; it drives
// plain-scalar continuation detection and block-content validation.
func (p *Parser) parseScalarOrCollect(vrest string, path Path, line, col, entryIndent int, owner *frame) error {
	if len(vrest) == 0 {
		p.emit(Event{Kind: Value, Path: path, Value: "", Style: Plain, Null: true, Line: line, Column: col})
		return nil
	}

	c := vrest[0]
	switch {
	case c == '|' || c == '>':
		return p.startBlock(vrest, path, line, col, entryIndent, owner)
	case c == '[' || c == '{':
		return p.startFlow(vrest, path, line, col, owner)
	case c == '\'' || c == '"':
		val, end, style, err := scanQuotedInline(vrest)
		if err == errIncomplete {
			qs := &quoteState{
				owner: owner, path: path.Clone(),
				keyStyle: styleOfQuote(c), startLine: line, startCol: col,
				baseLine: line, baseCol: col,
			}
			qs.raw.WriteString(vrest)
			p.quote = qs
			p.mode = mQuote
			return nil
		}
		if err != nil {
			if pe, ok := err.(*ParseError); ok {
				if pe.Offset > 0 {
					pe.Line, pe.Column = lineColAt(vrest, 1+pe.Offset, line, col)
				} else {
					pe.Line, pe.Column = line, col
				}
				return pe
			}
			return &ParseError{Line: line, Column: col, Msg: err.Error()}
		}
		tail := vrest[end:]
		if !flowTrailingOK(tail) {
			return &ParseError{Line: line, Column: col + end, Msg: "unexpected trailing content after quoted scalar"}
		}
		p.emit(Event{Kind: Value, Path: path, Value: val, Style: style, Line: line, Column: col, Null: isNullToken(val)})
		return nil
	default:
		// A "key: value" fragment after a dash means the sequence item is
		// an inline mapping (e.g. "- name: first").
		if isMapEntryFragment(vrest) {
			return p.parseInlineMapEntry(vrest, path, line, col, owner)
		}
		// Plain scalar (possibly spanning following more-indented lines).
		first := strings.TrimRight(stripComment(vrest), " \t")
		p.startPlainFragment(first, path, line, col, entryIndent, owner)
		return nil
	}
}

// isMapEntryFragment reports whether an inline fragment begins with a
// mapping key separator (used for "- key: val").
func isMapEntryFragment(s string) bool {
	if len(s) > 0 && (s[0] == '\'' || s[0] == '"') {
		_, end, _, err := scanQuotedInline(s)
		if err != nil {
			return false
		}
		rest := s[end:]
		i := 0
		for i < len(rest) && (rest[i] == ' ' || rest[i] == '\t') {
			i++
		}
		return i < len(rest) && rest[i] == ':'
	}
	return findMapSeparator(s) >= 0
}

// parseInlineMapEntry handles "- key: value": it pushes a map frame whose
// key column is the fragment column and processes the entry.
func (p *Parser) parseInlineMapEntry(frag string, path Path, line, col int, owner *frame) error {
	mf, err := p.pushMap(path, col-1, line, col)
	if err != nil {
		return err
	}
	if mf == nil {
		return nil
	}
	return p.processMapEntry(frag, mf, line, col)
}

func styleOfQuote(c byte) Style {
	if c == '\'' {
		return SingleQuoted
	}
	return DoubleQuoted
}

func (p *Parser) startPlainFragment(first string, path Path, line, col, entryIndent int, owner *frame) {
	ps := &plainState{
		owner: owner, path: path, line: line, col: col,
		entryIndent: entryIndent,
	}
	ps.b.WriteString(first)
	p.plain = ps
	p.mode = mPlain
}

// ParseReader streams YAML from r in 64 KiB chunks and delivers events to
// h.
func ParseReader(r io.Reader, h Handler, opts ...Option) error {
	p := NewParser(h, opts...)
	buf := make([]byte, 64<<10)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			if _, werr := p.Write(buf[:n]); werr != nil {
				return werr
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	return p.Close()
}
