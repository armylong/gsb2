package streamyaml

import (
	"strings"
)

// ---------- Plain scalar continuation ----------

func (p *Parser) plainLine(li *lineInfo) error {
	ps := p.plain
	if ps == nil {
		p.mode = mNormal
		return p.structuralLine(li)
	}
	if li.blank {
		ps.blanks++
		return nil
	}
	if li.indent > ps.entryIndent {
		if li.tabCol != 0 {
			return &ParseError{Line: li.no, Column: li.tabCol, Msg: "tab character is not allowed for indentation"}
		}
		text := strings.TrimRight(li.text, " \t")
		if ps.b.Len() > 0 {
			if ps.blanks > 0 {
				ps.b.WriteString(strings.Repeat("\n", ps.blanks))
			} else {
				ps.b.WriteByte(' ')
			}
		}
		ps.b.WriteString(text)
		ps.blanks = 0
		return nil
	}
	// A line at or above the owning indent ends the plain scalar; reprocess
	// it as structural input (so a tab/dedent error is reported at the
	// right line instead of swallowing the completed scalar).
	p.finishPlain()
	p.mode = mNormal
	p.plain = nil
	return p.structuralLine(li)
}

func (p *Parser) finishPlain() {
	ps := p.plain
	if ps == nil {
		return
	}
	v := ps.b.String()
	p.emit(Event{
		Kind: Value, Path: ps.path, Value: v, Style: Plain,
		Line: ps.line, Column: ps.col, Null: isNullToken(v),
	})
}

// ---------- Quoted scalar continuation ----------

func (p *Parser) quoteLine(li *lineInfo) error {
	qs := p.quote
	if qs == nil {
		p.mode = mNormal
		return p.structuralLine(li)
	}
	qs.raw.WriteByte('\n')
	qs.raw.WriteString(li.raw)
	return p.tryFinishQuote()
}

// tryFinishQuote attempts to close the gathered quoted fragment. It returns
// nil while the quote is still open; a real decode/syntax error is returned.
func (p *Parser) tryFinishQuote() error {
	qs := p.quote
	if qs == nil {
		return nil
	}
	raw := qs.raw.String()
	var decoded string
	var end int
	var style Style

	if raw[0] == '\'' {
		val, e, st, err := scanQuotedInline(raw)
		if err == errIncomplete {
			return nil
		}
		if err != nil {
			return err
		}
		decoded, end, style = val, e, st
	} else {
		dec, closeRel, derr := decodeDoubleQuoted(raw[1:])
		if derr == errIncomplete {
			return nil // quote still open on later lines
		}
		if derr != nil {
			pe, ok := derr.(*ParseError)
			if !ok {
				return derr
			}
			if pe.Offset > 0 {
				pe.Line, pe.Column = lineColAt(raw, 1+pe.Offset, qs.baseLine, qs.baseCol)
			} else {
				pe.Line, pe.Column = qs.startLine, qs.startCol
			}
			return pe
		}
		decoded = dec
		end = 1 + closeRel + 1 // raw[0] is quote; closeRel indexes body; closing quote at raw index 1+closeRel; end after it
		style = DoubleQuoted
	}

	tail := raw[end:]
	if qs.asKey {
		return p.completeQuotedKey(qs, decoded, style, tail, raw, end)
	}
	if !flowTrailingOK(tail) {
		l, c := lineColAt(raw, end, qs.baseLine, qs.baseCol)
		return &ParseError{Line: l, Column: c, Msg: "unexpected trailing content after quoted scalar"}
	}
	p.emit(Event{Kind: Value, Path: qs.path, Value: decoded, Style: style, Line: qs.startLine, Column: qs.startCol, Null: isNullToken(decoded)})
	p.quote = nil
	p.mode = mNormal
	return nil
}

// completeQuotedKey finishes a multi-line quoted mapping key and then parses
// the ": value" suffix found after the closing quote.
func (p *Parser) completeQuotedKey(qs *quoteState, key string, style Style, tail, raw string, end int) error {
	i := 0
	for i < len(tail) && (tail[i] == ' ' || tail[i] == '\t') {
		i++
	}
	if i >= len(tail) || tail[i] != ':' {
		l, c := lineColAt(raw, end+i, qs.baseLine, qs.baseCol)
		return &ParseError{Line: l, Column: c, Msg: "expected ':' after quoted mapping key"}
	}
	colonRawOff := end + i
	valuePart := tail[i+1:]

	p.emit(Event{Kind: Key, Path: qs.parentPath, Key: key, Style: style, Line: qs.startLine, Column: qs.startCol})

	f := qs.owner
	vp := stripComment(valuePart)
	lead := 0
	for lead < len(vp) && (vp[lead] == ' ' || vp[lead] == '\t') {
		lead++
	}
	vrest := vp[lead:]
	valOff := colonRawOff + 1 + lead
	vl, vc := lineColAt(raw, valOff, qs.baseLine, qs.baseCol)

	p.quote = nil
	p.mode = mNormal
	if f == nil {
		// Defensive: no owning frame; emit the value directly.
		if vrest != "" {
			p.emit(Event{Kind: Value, Path: qs.parentPath.Append(KeySeg(key)), Value: vrest, Style: Plain, Line: vl, Column: vc})
		}
		return nil
	}
	if vrest == "" {
		f.pendingKey = &pairState{key: key, style: style, line: qs.startLine, col: qs.startCol}
		return nil
	}
	return p.parseScalarOrCollect(vrest, f.path.Append(KeySeg(key)), vl, vc, f.indent, f)
}

func (p *Parser) finishQuoteAtEOF() error {
	if err := p.tryFinishQuote(); err != nil {
		return err
	}
	if p.mode == mQuote && p.quote != nil {
		qs := p.quote
		return &ParseError{Line: qs.startLine, Column: qs.startCol, Msg: "unterminated quoted scalar at end of input"}
	}
	return nil
}

// ---------- Block scalars ----------

func (p *Parser) startBlock(vrest string, path Path, line, col, ctxIndent int, owner *frame) error {
	style := LiteralBlock
	if vrest[0] == '>' {
		style = FoldedBlock
	}
	b := &blockState{
		path: path.Clone(), style: style, ctxIndent: ctxIndent,
		line: line, col: col,
	}
	j := 1
	for j < len(vrest) {
		c := vrest[j]
		switch {
		case c == '-' || c == '+':
			if b.chomp != 0 {
				return &ParseError{Line: line, Column: col + j, Msg: "duplicate chomping indicator in block scalar header"}
			}
			b.chomp = c
			j++
		case c >= '1' && c <= '9':
			if b.explicit != 0 {
				return &ParseError{Line: line, Column: col + j, Msg: "duplicate indentation indicator in block scalar header"}
			}
			b.explicit = int(c - '0')
			j++
		default:
			goto headerDone
		}
	}
headerDone:
	rest := vrest[j:]
	if !flowTrailingOK(rest) {
		bad := 0
		for bad < len(rest) {
			c := rest[bad]
			if c == ' ' || c == '\t' || c == '\n' || c == '\r' {
				bad++
				continue
			}
			if c == '#' && (bad == 0 || rest[bad-1] == ' ' || rest[bad-1] == '\t') {
				for bad < len(rest) && rest[bad] != '\n' {
					bad++
				}
				continue
			}
			break
		}
		return &ParseError{Line: line, Column: col + j + bad, Msg: "invalid block scalar header"}
	}
	p.block = b
	p.mode = mBlock
	p.emit(Event{Kind: BlockStart, Path: path, Style: style, Line: line, Column: col})
	return nil
}

func (p *Parser) blockLine(li *lineInfo) error {
	b := p.block
	if b == nil {
		p.mode = mNormal
		return p.structuralLine(li)
	}
	if li.tabCol != 0 {
		return &ParseError{Line: li.no, Column: li.tabCol, Msg: "tab character is not allowed in block scalar indentation"}
	}
	if li.blank {
		b.blanks++
		return nil
	}
	if b.explicit > 0 {
		b.indent = b.explicit
	} else if !b.started {
		b.indent = li.indent
		if b.indent <= b.ctxIndent {
			return &ParseError{Line: li.no, Column: li.indent + 1, Msg: "block scalar content must be indented deeper than its parent"}
		}
	}
	if li.indent < b.indent {
		// Dedented line ends the block; reprocess it structurally.
		p.finishBlock()
		p.block = nil
		p.mode = mNormal
		return p.structuralLine(li)
	}

	text := li.raw[b.indent:]
	if !b.started {
		b.started = true
		if b.blanks > 0 {
			p.emitBlockChunk(b, strings.Repeat("\n", b.blanks), li)
		}
		p.emitBlockChunk(b, text, li)
	} else {
		var sep string
		switch b.style {
		case LiteralBlock:
			sep = strings.Repeat("\n", b.blanks+1)
		case FoldedBlock:
			switch {
			case b.blanks > 0:
				sep = strings.Repeat("\n", b.blanks)
			case b.prevMore || li.indent > b.indent:
				sep = "\n"
			default:
				sep = " "
			}
		}
		if sep != "" {
			p.emitBlockChunk(b, sep, li)
		}
		p.emitBlockChunk(b, text, li)
	}
	b.blanks = 0
	b.prevMore = li.indent > b.indent
	return nil
}

func (p *Parser) emitBlockChunk(b *blockState, chunk string, li *lineInfo) {
	p.emit(Event{
		Kind: BlockChunk, Path: b.path, Value: chunk, Style: b.style,
		Line: li.no, Column: b.indent + 1,
	})
}

// finishBlock emits the chomping-dependent trailing newline fragment and
// BlockEnd. Concatenating all BlockChunk values yields the exact scalar.
func (p *Parser) finishBlock() {
	b := p.block
	if b == nil {
		return
	}
	if b.started {
		switch b.chomp {
		case '-':
			// Strip: no trailing line break.
		case '+':
			p.emit(Event{
				Kind: BlockChunk, Path: b.path,
				Value: strings.Repeat("\n", b.blanks+1), Style: b.style,
				Line: b.line, Column: b.col,
			})
		default: // clip: exactly one trailing newline.
			p.emit(Event{
				Kind: BlockChunk, Path: b.path, Value: "\n", Style: b.style,
				Line: b.line, Column: b.col,
			})
		}
	}
	p.emit(Event{Kind: BlockEnd, Path: b.path, Style: b.style, Line: b.line, Column: b.col})
}

// ---------- Flow collection continuation ----------

func (p *Parser) startFlow(vrest string, path Path, line, col int, owner *frame) error {
	fs := &flowState{path: path.Clone(), baseLine: line, baseCol: col, owner: owner}
	fs.raw.WriteString(vrest)
	complete, perr := flowComplete(vrest)
	if perr != nil {
		return perr
	}
	if complete {
		return p.runFlow(fs)
	}
	p.flow = fs
	p.mode = mFlow
	return nil
}

func (p *Parser) flowLine(li *lineInfo) error {
	fs := p.flow
	if fs == nil {
		p.mode = mNormal
		return p.structuralLine(li)
	}
	fs.raw.WriteByte('\n')
	fs.raw.WriteString(li.raw)
	raw := fs.raw.String()
	complete, perr := flowComplete(raw)
	if perr != nil {
		return perr
	}
	if !complete {
		return nil
	}
	return p.runFlow(fs)
}

func (p *Parser) runFlow(fs *flowState) error {
	raw := fs.raw.String()
	sc := &flowScanner{
		p: p, s: raw, baseLine: fs.baseLine, baseCol: fs.baseCol,
		baseDepth: len(p.stack), maxDepth: p.cfg.MaxDepth,
	}
	if err := sc.parseValue(fs.path); err != nil {
		if err == errIncomplete {
			p.flow = fs
			p.mode = mFlow
			return nil
		}
		return err
	}
	sc.skipWS()
	if sc.pos < len(raw) {
		l, c := sc.loc(sc.pos)
		return &ParseError{Line: l, Column: c, Msg: "unexpected trailing content in flow collection"}
	}
	p.flow = nil
	p.mode = mNormal
	return nil
}

func (p *Parser) finishFlowAtEOF() error {
	fs := p.flow
	if fs == nil {
		return nil
	}
	raw := fs.raw.String()
	complete, perr := flowComplete(raw)
	if perr != nil {
		return perr
	}
	if !complete {
		return &ParseError{Line: fs.baseLine, Column: fs.baseCol, Msg: "unterminated flow collection at end of input"}
	}
	return p.runFlow(fs)
}
