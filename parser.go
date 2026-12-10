package streamyaml

import (
	"fmt"
	"strings"
	"sync"
)

type mode uint8

const (
	mNormal mode = iota
	mPlain
	mQuote
	mBlock
	mFlow
)

type frameKind uint8

const (
	fMap frameKind = iota
	fSeq
)

// frame is one open block mapping or sequence in the indentation stack.
type frame struct {
	kind   frameKind
	indent int // 0-based column at which direct child markers/keys start
	path   Path
	// pendingKey is set for "key:" with an empty value awaiting a nested
	// block node or an implicit null.
	pendingKey *pairState
	// pendingItem is set for a bare "-" awaiting a nested block node or
	// an implicit null.
	pendingItem *itemState
	nextIndex   int
}

type pairState struct {
	key   string
	style Style
	line  int
	col   int
}

type itemState struct {
	index int
	line  int
	col   int
}

type plainState struct {
	owner       *frame
	path        Path
	b           strings.Builder
	line        int
	col         int
	entryIndent int // continuation lines must be deeper than this
	blanks      int
}

type quoteState struct {
	owner      *frame
	raw        strings.Builder
	path       Path // value path when asKey is false
	asKey      bool
	parentPath Path // map path when asKey is true
	keyStyle   Style
	startLine  int
	startCol   int
	baseLine   int
	baseCol    int
}

type blockState struct {
	path      Path
	style     Style
	chomp     byte // 0 = clip, '-' strip, '+' keep
	indent    int  // resolved content indent (leading spaces)
	ctxIndent int  // content must be deeper than this
	explicit  int  // explicit indentation digit, 0 when inferred
	line      int
	col       int
	started   bool
	blanks    int
	prevMore  bool
}

type flowState struct {
	raw      strings.Builder
	path     Path
	baseLine int
	baseCol  int
	owner    *frame
}

// Parser is a incremental YAML event parser. A Parser is safe for
// concurrent use of its methods (all state is guarded by a mutex); bytes of
// one logical stream must however be written in stream order, typically
// from a single reader goroutine.
type Parser struct {
	mu  sync.Mutex
	cfg Config
	h   Handler

	buf    []byte
	lineNo int // number of physical lines already extracted

	docSeq     int
	docStarted bool
	docActive  bool

	mode  mode
	stack []*frame

	plain *plainState
	quote *quoteState
	block *blockState
	flow  *flowState

	errs  []*ParseError
	fatal error

	skipLong bool
}

// NewParser creates a streaming parser delivering events to h.
func NewParser(h Handler, opts ...Option) *Parser {
	cfg := defaultConfig()
	for _, o := range opts {
		o(&cfg)
	}
	if cfg.MaxDepth <= 0 {
		cfg.MaxDepth = DefaultMaxDepth
	}
	if h == nil {
		h = HandlerFunc(func(Event) {})
	}
	return &Parser{cfg: cfg, h: h}
}

// Write feeds the next byte fragment. It implements io.Writer. The returned
// error is non-nil only in ErrorAbort mode once the parser has hit a fatal
// error; in ErrorSkip mode damaged lines/constructs are reported as Error
// events and Write keeps accepting fragments.
func (p *Parser) Write(b []byte) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.fatal != nil {
		return 0, p.fatal
	}
	p.buf = append(p.buf, b...)
	if err := p.extractLines(); err != nil {
		p.fatal = err
		return len(b), err
	}
	return len(b), nil
}

// Close flushes the final unterminated line and any open scalar, then emits
// the closing document events. After Close the parser is finished.
func (p *Parser) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.fatal != nil {
		return p.fatal
	}
	if p.skipLong {
		// The over-long final line was being discarded; nothing more to do
		// with its residual bytes.
		p.skipLong = false
		p.buf = p.buf[:0]
	}
	if len(p.buf) > 0 {
		raw := string(p.buf)
		p.buf = nil // release the line buffer backing array
		if strings.HasSuffix(raw, "\r") {
			raw = raw[:len(raw)-1]
		}
		p.lineNo++
		li := makeLine(p.lineNo, raw)
		if err := p.handleLine(li); err != nil {
			p.fatal = err
			return err
		}
	}
	if err := p.finishAtEOF(); err != nil {
		p.fatal = err
		return err
	}
	return nil
}

// Errors returns a copy of all parse errors reported so far (including
// skip-mode errors delivered as Error events).
func (p *Parser) Errors() []*ParseError {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]*ParseError, len(p.errs))
	copy(out, p.errs)
	return out
}

// extractLines pulls every complete physical line out of p.buf and feeds it
// to the state machine.
func (p *Parser) extractLines() error {
	for {
		if p.skipLong {
			idx, sep := findLineEnd(p.buf)
			if idx < 0 {
				// Discard the rest of the over-long line as bytes arrive.
				p.buf = p.buf[:0]
				return nil
			}
			p.buf = p.buf[idx+sep:]
			p.lineNo++
			p.skipLong = false
			continue
		}

		idx, sep := findLineEnd(p.buf)
		if idx < 0 {
			if p.cfg.MaxLineBytes > 0 && len(p.buf) > p.cfg.MaxLineBytes {
				e := &ParseError{
					Line:   p.lineNo + 1,
					Column: 1,
					Msg:    fmt.Sprintf("line exceeds maximum length of %d bytes", p.cfg.MaxLineBytes),
				}
				if err := p.report(e); err != nil {
					return err
				}
				p.skipLong = true
				p.buf = p.buf[:0]
			}
			return nil
		}

		lineLen := idx
		if p.cfg.MaxLineBytes > 0 && lineLen > p.cfg.MaxLineBytes {
			p.buf = p.buf[idx+sep:]
			p.lineNo++
			e := &ParseError{Line: p.lineNo, Column: 1, Msg: fmt.Sprintf("line exceeds maximum length of %d bytes", p.cfg.MaxLineBytes)}
			if err := p.report(e); err != nil {
				return err
			}
			continue
		}

		raw := string(p.buf[:idx])
		p.buf = p.buf[idx+sep:]
		p.lineNo++
		if strings.HasSuffix(raw, "\r") {
			raw = raw[:len(raw)-1]
		}
		li := makeLine(p.lineNo, raw)
		if err := p.handleLine(li); err != nil {
			return err
		}
		p.compactBuffer()
	}
}

// compactBuffer releases a large backing array left by an over-long line
// once only a small remainder is buffered, keeping steady-state memory
// bounded by the longest single line.
func (p *Parser) compactBuffer() {
	if cap(p.buf) > 1<<16 && len(p.buf) < cap(p.buf)/2 {
		nb := make([]byte, len(p.buf))
		copy(nb, p.buf)
		p.buf = nb
	}
}

// findLineEnd returns the index of the first line ending and its length
// (1 for '\n' or lone '\r', 2 for '\r\n'). A trailing '\r' with no byte
// after it is treated as a possible split CRLF and reported as "no end".
func findLineEnd(b []byte) (idx, sepLen int) {
	for i := 0; i < len(b); i++ {
		switch b[i] {
		case '\n':
			return i, 1
		case '\r':
			if i == len(b)-1 {
				return -1, 0
			}
			if b[i+1] == '\n' {
				return i, 2
			}
			return i, 1
		}
	}
	return -1, 0
}

// emit delivers an event, copying its path so retained events never alias
// parser-owned buffers.
func (p *Parser) emit(ev Event) {
	ev.Doc = p.docSeq
	if ev.Path != nil {
		ev.Path = ev.Path.Clone()
	}
	p.h.Handle(ev)
}

// report records and dispatches a parse error. In ErrorAbort it returns the
// error so the caller unwinds and the Parser becomes fatal; in ErrorSkip it
// emits an Error event and returns nil so parsing continues.
func (p *Parser) report(e *ParseError) error {
	p.errs = append(p.errs, e)
	p.emit(Event{Kind: Error, Err: e, Line: e.Line, Column: e.Column, Doc: p.docSeq})
	if p.cfg.ErrorMode == ErrorAbort {
		return e
	}
	return nil
}

// handleLine is the single entry point for a classified physical line.
func (p *Parser) handleLine(li *lineInfo) error {
	err := p.dispatch(li)
	if err == nil {
		return nil
	}
	pe, ok := err.(*ParseError)
	if !ok {
		return err
	}
	if rerr := p.report(pe); rerr != nil {
		return rerr
	}
	p.recoverTransient()
	return nil
}

// recoverTransient discards a half-built multi-line construct after a
// skip-mode error so subsequent lines are interpreted in normal mode.
func (p *Parser) recoverTransient() {
	p.mode = mNormal
	p.plain = nil
	p.quote = nil
	p.block = nil
	p.flow = nil
}

func (p *Parser) dispatch(li *lineInfo) error {
	switch p.mode {
	case mBlock:
		return p.blockLine(li)
	case mQuote:
		return p.quoteLine(li)
	case mFlow:
		return p.flowLine(li)
	case mPlain:
		return p.plainLine(li)
	default:
		return p.structuralLine(li)
	}
}

func (p *Parser) top() *frame {
	if len(p.stack) == 0 {
		return nil
	}
	return p.stack[len(p.stack)-1]
}

func (p *Parser) pushMap(path Path, indent, line, col int) (*frame, error) {
	if len(p.stack) >= p.cfg.MaxDepth {
		return nil, &ParseError{Line: line, Column: col, Msg: fmt.Sprintf("nesting depth exceeds limit %d", p.cfg.MaxDepth)}
	}
	f := &frame{kind: fMap, indent: indent, path: path.Clone()}
	p.stack = append(p.stack, f)
	p.emit(Event{Kind: MapStart, Path: path, Line: line, Column: col})
	return f, nil
}

func (p *Parser) pushSeq(path Path, indent, line, col int) (*frame, error) {
	if len(p.stack) >= p.cfg.MaxDepth {
		return nil, &ParseError{Line: line, Column: col, Msg: fmt.Sprintf("nesting depth exceeds limit %d", p.cfg.MaxDepth)}
	}
	f := &frame{kind: fSeq, indent: indent, path: path.Clone()}
	p.stack = append(p.stack, f)
	p.emit(Event{Kind: SeqStart, Path: path, Line: line, Column: col})
	return f, nil
}

// closeFrame emits the end event for f and any implicit null value still
// pending for an empty key or bare dash.
func (p *Parser) closeFrame(f *frame) {
	switch f.kind {
	case fMap:
		if f.pendingKey != nil {
			pk := f.pendingKey
			p.emit(Event{
				Kind: Value, Path: f.path.Append(KeySeg(pk.key)),
				Value: "", Style: pk.style, Null: true,
				Line: pk.line, Column: pk.col,
			})
		}
		p.emit(Event{Kind: MapEnd, Path: f.path, Line: pkLine(f), Column: f.indent + 1})
	case fSeq:
		if f.pendingItem != nil {
			pi := f.pendingItem
			p.emit(Event{
				Kind: Value, Path: f.path.Append(IndexSeg(pi.index)),
				Value: "", Style: Plain, Null: true,
				Line: pi.line, Column: pi.col,
			})
		}
		p.emit(Event{Kind: SeqEnd, Path: f.path, Line: 0, Column: f.indent + 1})
	}
}

func pkLine(f *frame) int {
	if f.pendingKey != nil {
		return f.pendingKey.line
	}
	return 0
}

// finalizeDocument closes every open container and emits DocEnd.
func (p *Parser) finalizeDocument() {
	if p.mode == mPlain && p.plain != nil {
		p.finishPlain()
	}
	for len(p.stack) > 0 {
		f := p.stack[len(p.stack)-1]
		p.closeFrame(f)
		p.stack = p.stack[:len(p.stack)-1]
	}
	if p.docActive {
		p.emit(Event{Kind: DocEnd, Doc: p.docSeq})
		p.docActive = false
	}
	p.recoverTransient()
}

// finishAtEOF flushes scalar modes and closes the document at end of input.
func (p *Parser) finishAtEOF() error {
	reportErr := func(err error) error {
		if pe, ok := err.(*ParseError); ok {
			return p.report(pe)
		}
		return err
	}
	switch p.mode {
	case mPlain:
		p.finishPlain()
		p.mode = mNormal
		p.plain = nil
	case mQuote:
		if err := p.finishQuoteAtEOF(); err != nil {
			return reportErr(err)
		}
	case mFlow:
		if err := p.finishFlowAtEOF(); err != nil {
			return reportErr(err)
		}
	case mBlock:
		p.finishBlock()
		p.mode = mNormal
		p.block = nil
	}
	for len(p.stack) > 0 {
		f := p.stack[len(p.stack)-1]
		p.closeFrame(f)
		p.stack = p.stack[:len(p.stack)-1]
	}
	if p.docActive {
		p.emit(Event{Kind: DocEnd, Doc: p.docSeq})
		p.docActive = false
	}
	return nil
}

// ParseBytes parses a complete byte slice and returns the first abort-mode
// error.
func ParseBytes(data []byte, h Handler, opts ...Option) error {
	p := NewParser(h, opts...)
	if _, err := p.Write(data); err != nil {
		return err
	}
	return p.Close()
}
