package split

import (
	"errors"
	"fmt"
	"io"
)

// EventKind identifies the phase of a statement that an Event describes.
type EventKind int

const (
	// EventBegin marks the first byte of a statement. Stmt.Index and
	// Stmt.Start are set; Stmt.End is zero.
	EventBegin EventKind = iota
	// EventData carries a run of raw statement bytes in Data. The slice is
	// only valid for the duration of the Handle call and must be copied if
	// it is retained. Data runs concatenate to the exact source span
	// [Stmt.Start, Stmt.End) of the statement.
	EventData
	// EventEnd closes a statement. Stmt.End, Stmt.Complete and Stmt.Err are
	// set. Complete statements alone belong in a directory; incomplete ones
	// carry the position of the unclosed construct.
	EventEnd
)

// Statement describes one manifest item. Start and End are zero-based byte
// offsets into the input; End is exclusive.
type Statement struct {
	Index    int64
	Start    int64
	End      int64
	Complete bool
	Err      *ParseError
}

// ParseError reports where an incomplete statement began. Offset is the
// zero-based byte offset of the opening delimiter that was never closed.
type ParseError struct {
	Kind   string
	Offset int64
	Open   string
}

func (e *ParseError) Error() string {
	return fmt.Sprintf("%s opened at byte %d with %q and never closed", e.Kind, e.Offset, e.Open)
}

// Event is delivered to a Handler as a statement is scanned.
type Event struct {
	Kind EventKind
	Stmt Statement
	Data []byte
}

// Handler consumes scanner events. Any error returned by Handle aborts the
// scan and is returned from Write or Close unchanged.
type Handler interface {
	Handle(Event) error
}

// HandlerFunc adapts a function to a Handler.
type HandlerFunc func(Event) error

// Handle calls f(e).
func (f HandlerFunc) Handle(e Event) error { return f(e) }

// ErrScannerClosed is returned when Write is called after Close.
var ErrScannerClosed = errors.New("split: scanner is closed")

type scanState int

const (
	stateNormal scanState = iota
	stateQuote
	stateLineComment
	stateBlockComment
)

const (
	kindTerminator = iota
	kindQuoteOpen
	kindLineComment
	kindBlockOpen
)

type normTok struct {
	kind  int
	text  string
	quote Quote
	block BlockComment
}

// Scanner is a streaming statement splitter. Feed it arbitrary byte chunks
// with Write; identical input always yields identical statements and offsets
// regardless of how the input was chunked. Statements whose terminator has
// been seen are delivered before Write returns, so a caller can publish
// completed items while the rest of the stream is still arriving.
//
// The zero value is not usable; call NewScanner.
type Scanner struct {
	cfg Config
	h   Handler

	normalToks []normTok
	termToks   []string

	normalFirst [256]bool // first bytes of any normal-state token
	termFirst   [256]bool // first bytes of terminators
	quoteFirst  [256]bool // first bytes of the active quote close/escape
	blockFirst  [256]bool // first bytes of the active block open/close

	off  int64 // absolute offset of the next unconsumed input byte
	hold []byte
	work []byte

	state          scanState
	curQuote       Quote
	curBlock       BlockComment
	blockDepth     int
	constructStart int64

	started bool
	cur     Statement
	nextIdx int64
	closed  bool
	sticky  error
	bomDone bool
}

// NewScanner returns a Scanner for cfg delivering events to h. A nil h makes
// the scanner parse and discard.
func NewScanner(cfg Config, h Handler) *Scanner {
	if h == nil {
		h = discardHandler{}
	}
	s := &Scanner{cfg: cfg, h: h}
	s.buildTables()
	return s
}

type discardHandler struct{}

func (discardHandler) Handle(Event) error { return nil }

func (s *Scanner) buildTables() {
	for _, t := range s.cfg.Terminators {
		s.normalToks = append(s.normalToks, normTok{kind: kindTerminator, text: t})
		s.termToks = append(s.termToks, t)
		s.normalFirst[t[0]] = true
		s.termFirst[t[0]] = true
	}
	for _, q := range s.cfg.Quotes {
		s.normalToks = append(s.normalToks, normTok{kind: kindQuoteOpen, text: q.Open, quote: q})
		s.normalFirst[q.Open[0]] = true
	}
	for _, t := range s.cfg.LineComments {
		s.normalToks = append(s.normalToks, normTok{kind: kindLineComment, text: t})
		s.normalFirst[t[0]] = true
	}
	for _, b := range s.cfg.BlockComments {
		s.normalToks = append(s.normalToks, normTok{kind: kindBlockOpen, text: b.Open, block: b})
		s.normalFirst[b.Open[0]] = true
	}
}

func (s *Scanner) quoteTables(q Quote) {
	clear(s.quoteFirst[:])
	s.quoteFirst[q.Close[0]] = true
	if q.Escape != "" {
		s.quoteFirst[q.Escape[0]] = true
	}
}

func (s *Scanner) blockTables(b BlockComment) {
	clear(s.blockFirst[:])
	s.blockFirst[b.Close[0]] = true
	if b.Nested {
		s.blockFirst[b.Open[0]] = true
	}
}

// Write feeds a chunk of input. The chunk need not end on a statement
// boundary; bytes that could still extend a delimiter are retained until the
// next Write or Close. All statements fully resolved by this chunk are
// delivered before Write returns.
func (s *Scanner) Write(p []byte) (int, error) {
	if s.closed {
		return 0, ErrScannerClosed
	}
	if s.sticky != nil {
		return 0, s.sticky
	}
	if len(p) == 0 {
		return 0, nil
	}
	if len(s.hold) == 0 {
		if err := s.process(p, false); err != nil {
			s.sticky = err
			return 0, err
		}
		return len(p), nil
	}
	// A delimiter may straddle the previous chunk boundary. Combine the held
	// tail with the new chunk so the straddling bytes are seen together.
	s.work = append(s.work[:0], s.hold...)
	s.work = append(s.work, p...)
	if err := s.process(s.work, false); err != nil {
		s.sticky = err
		return 0, err
	}
	return len(p), nil
}

// Close ends the stream. Statements already terminator-confirmed have been
// delivered and are never revisited. Trailing content without a final
// terminator is delivered as a complete statement, as is an unclosed line
// comment (which ends at end-of-input). A quote or block comment still open
// at end-of-input is delivered as an incomplete statement whose Err points at
// the unclosed delimiter.
func (s *Scanner) Close() error {
	if s.closed {
		return nil
	}
	if s.sticky != nil {
		return s.sticky
	}
	if len(s.hold) > 0 {
		w := s.hold
		s.hold = nil
		if err := s.process(w, true); err != nil {
			s.sticky = err
			return err
		}
	}
	// process with eof=true never retains bytes, but keep the loop honest.
	for len(s.hold) > 0 {
		if err := s.process(s.hold, true); err != nil {
			s.sticky = err
			return err
		}
	}
	if err := s.finishEOF(); err != nil {
		s.sticky = err
		return err
	}
	s.closed = true
	return nil
}

func (s *Scanner) finishEOF() error {
	switch s.state {
	case stateNormal, stateLineComment:
		if s.started {
			return s.endStatement(s.off, true, nil)
		}
	case stateQuote:
		if s.started {
			return s.endStatement(s.off, false, &ParseError{
				Kind: "unterminated_quote", Offset: s.constructStart, Open: s.curQuote.Open,
			})
		}
	case stateBlockComment:
		if s.started {
			return s.endStatement(s.off, false, &ParseError{
				Kind: "unterminated_block_comment", Offset: s.constructStart, Open: s.curBlock.Open,
			})
		}
	}
	return nil
}

// process scans work, whose first byte is at absolute offset s.off. When eof
// is false and a delimiter match is still ambiguous at the end of work, the
// ambiguous tail is retained in s.hold.
func (s *Scanner) process(work []byte, eof bool) error {
	i := 0
	if !s.bomDone {
		if s.cfg.SkipBOM {
			bom := []byte{0xEF, 0xBB, 0xBF}
			if len(work) < len(bom) && isPartial(work, 0, string(bom)) {
				if !eof {
					return s.holdFrom(work, 0)
				}
			} else {
				// Once at least one non-BOM byte is seen this is decided.
				s.bomDone = true
				if matchOne(work, 0, string(bom)) > 0 {
					i = len(bom)
				}
			}
		} else {
			s.bomDone = true
		}
	}
	for i < len(work) {
		switch s.state {
		case stateNormal:
			// Skip ordinary bytes in bulk.
			j := i
			for j < len(work) && !s.normalFirst[work[j]] {
				j++
			}
			if j > i {
				if err := s.emitOrdinary(work[i:j], s.off+int64(i)); err != nil {
					return err
				}
				i = j
				continue
			}
			idx, partial := matchTokens(work, i, s.normalToks)
			if partial {
				if !eof {
					return s.holdFrom(work, i)
				}
				if err := s.emitOrdinary(work[i:i+1], s.off+int64(i)); err != nil {
					return err
				}
				i++
				continue
			}
			if idx < 0 {
				if err := s.emitOrdinary(work[i:i+1], s.off+int64(i)); err != nil {
					return err
				}
				i++
				continue
			}
			tok := s.normalToks[idx]
			switch tok.kind {
			case kindTerminator:
				if s.started {
					if err := s.endStatement(s.off+int64(i), true, nil); err != nil {
						return err
					}
				}
				i += len(tok.text)
			case kindQuoteOpen:
				if !s.started {
					if err := s.beginAt(s.off + int64(i)); err != nil {
						return err
					}
				}
				if err := s.data(work[i : i+len(tok.text)]); err != nil {
					return err
				}
				s.state = stateQuote
				s.curQuote = tok.quote
				s.constructStart = s.off + int64(i)
				s.quoteTables(tok.quote)
				i += len(tok.text)
			case kindLineComment:
				if !s.started {
					if err := s.beginAt(s.off + int64(i)); err != nil {
						return err
					}
				}
				if err := s.data(work[i : i+len(tok.text)]); err != nil {
					return err
				}
				s.state = stateLineComment
				i += len(tok.text)
			case kindBlockOpen:
				if !s.started {
					if err := s.beginAt(s.off + int64(i)); err != nil {
						return err
					}
				}
				if err := s.data(work[i : i+len(tok.text)]); err != nil {
					return err
				}
				s.state = stateBlockComment
				s.curBlock = tok.block
				s.blockDepth = 1
				s.constructStart = s.off + int64(i)
				s.blockTables(tok.block)
				i += len(tok.text)
			}

		case stateQuote:
			j := i
			for j < len(work) && !s.quoteFirst[work[j]] {
				j++
			}
			if j > i {
				if err := s.data(work[i:j]); err != nil {
					return err
				}
				i = j
				continue
			}
			if s.curQuote.Escape != "" && work[i] == s.curQuote.Escape[0] {
				if i+1 >= len(work) {
					if !eof {
						return s.holdFrom(work, i)
					}
					if err := s.data(work[i : i+1]); err != nil {
						return err
					}
					i++
					continue
				}
				if err := s.data(work[i : i+2]); err != nil {
					return err
				}
				i += 2
				continue
			}
			if n := matchOne(work, i, s.curQuote.Close); n > 0 {
				if err := s.data(work[i : i+n]); err != nil {
					return err
				}
				i += n
				s.state = stateNormal
				continue
			}
			if isPartial(work, i, s.curQuote.Close) {
				if !eof {
					return s.holdFrom(work, i)
				}
				if err := s.data(work[i : i+1]); err != nil {
					return err
				}
				i++
				continue
			}
			// The byte merely shares a first byte with the close delimiter.
			if err := s.data(work[i : i+1]); err != nil {
				return err
			}
			i++

		case stateLineComment:
			j := i
			for j < len(work) && !s.termFirst[work[j]] {
				j++
			}
			if j > i {
				if err := s.data(work[i:j]); err != nil {
					return err
				}
				i = j
				continue
			}
			idx, partial := matchStrings(work, i, s.termToks)
			if partial {
				if !eof {
					return s.holdFrom(work, i)
				}
				if err := s.data(work[i : i+1]); err != nil {
					return err
				}
				i++
				continue
			}
			if idx < 0 {
				if err := s.data(work[i : i+1]); err != nil {
					return err
				}
				i++
				continue
			}
			if err := s.endStatement(s.off+int64(i), true, nil); err != nil {
				return err
			}
			i += len(s.termToks[idx])
			s.state = stateNormal

		case stateBlockComment:
			j := i
			for j < len(work) && !s.blockFirst[work[j]] {
				j++
			}
			if j > i {
				if err := s.data(work[i:j]); err != nil {
					return err
				}
				i = j
				continue
			}
			b := s.curBlock
			// Inside a nested comment both the opener and the closer are
			// meaningful. Longest match wins, so an opener such as "/*"
			// and a closer such as "**/" cannot confuse each other even
			// when they share a leading byte.
			var best, bestLen int // 0 none, 1 open, 2 close
			partial := false
			if b.Nested {
				if n := matchOne(work, i, b.Open); n > 0 {
					best, bestLen = 1, n
				} else if isPartial(work, i, b.Open) {
					partial = true
				}
			}
			if n := matchOne(work, i, b.Close); n > 0 {
				if n > bestLen {
					best, bestLen = 2, n
				}
			} else if isPartial(work, i, b.Close) {
				partial = true
			}
			if best == 0 {
				if partial && !eof {
					return s.holdFrom(work, i)
				}
				if err := s.data(work[i : i+1]); err != nil {
					return err
				}
				i++
				continue
			}
			if err := s.data(work[i : i+bestLen]); err != nil {
				return err
			}
			i += bestLen
			if best == 1 {
				s.blockDepth++
			} else {
				s.blockDepth--
				if s.blockDepth == 0 {
					s.state = stateNormal
				}
			}
			continue
		}
	}
	s.off += int64(i)
	s.hold = s.hold[:0]
	return nil
}

// holdFrom retains work[i:] (which is still unconsumed) and advances the
// absolute offset past the bytes already handled.
func (s *Scanner) holdFrom(work []byte, i int) error {
	s.hold = append(s.hold[:0], work[i:]...)
	s.off += int64(i)
	return nil
}

func (s *Scanner) beginAt(abs int64) error {
	s.started = true
	s.cur = Statement{Index: s.nextIdx, Start: abs}
	return s.h.Handle(Event{Kind: EventBegin, Stmt: s.cur})
}

func (s *Scanner) data(p []byte) error {
	if len(p) == 0 {
		return nil
	}
	return s.h.Handle(Event{Kind: EventData, Data: p})
}

func (s *Scanner) endStatement(end int64, complete bool, perr *ParseError) error {
	st := s.cur
	st.End = end
	st.Complete = complete
	st.Err = perr
	if err := s.h.Handle(Event{Kind: EventEnd, Stmt: st}); err != nil {
		return err
	}
	s.nextIdx++
	s.started = false
	s.cur = Statement{}
	return nil
}

func (s *Scanner) emitOrdinary(run []byte, abs int64) error {
	if !s.started {
		k := 0
		for k < len(run) && isSpace(run[k]) {
			k++
		}
		if k == len(run) {
			return nil
		}
		if err := s.beginAt(abs + int64(k)); err != nil {
			return err
		}
		run = run[k:]
	}
	return s.data(run)
}

func isSpace(b byte) bool {
	switch b {
	case ' ', '\t', '\n', '\r', '\v', '\f':
		return true
	}
	return false
}

// matchTokens returns the index of the longest full match at work[i], or -1.
// partial reports that a longer token could still match if more input arrived,
// in which case the caller must look ahead before deciding.
func matchTokens(work []byte, i int, toks []normTok) (idx int, partial bool) {
	idx = -1
	for k := range toks {
		t := toks[k].text
		if n := matchOne(work, i, t); n > 0 {
			if idx < 0 || n > len(toks[idx].text) {
				idx = k
			}
		} else if isPartial(work, i, t) {
			partial = true
		}
	}
	return idx, partial
}

func matchStrings(work []byte, i int, toks []string) (idx int, partial bool) {
	idx = -1
	for k, t := range toks {
		if n := matchOne(work, i, t); n > 0 {
			if idx < 0 || n > len(toks[idx]) {
				idx = k
			}
		} else if isPartial(work, i, t) {
			partial = true
		}
	}
	return idx, partial
}

// matchOne returns the length of tok when it fully matches work starting at i,
// otherwise 0.
func matchOne(work []byte, i int, tok string) int {
	if len(work)-i < len(tok) {
		return 0
	}
	for k := 0; k < len(tok); k++ {
		if work[i+k] != tok[k] {
			return 0
		}
	}
	return len(tok)
}

// isPartial reports whether work[i:] is a non-empty proper prefix of tok.
func isPartial(work []byte, i int, tok string) bool {
	n := len(work) - i
	if n == 0 || n >= len(tok) {
		return false
	}
	for k := 0; k < n; k++ {
		if work[i+k] != tok[k] {
			return false
		}
	}
	return true
}

// Result is a convenience representation used by SplitAll: a statement plus
// its reassembled source text.
type Result struct {
	Statement
	Text string
}

// SplitAll reads r to end-of-input and returns every statement, complete or
// incomplete, with its exact source text. It buffers all text in memory and
// is intended for tests and small manifests; use Scanner for large streams.
func SplitAll(cfg Config, r io.Reader) ([]Result, error) {
	var out []Result
	var cur *Result
	var buf []byte
	h := HandlerFunc(func(e Event) error {
		switch e.Kind {
		case EventBegin:
			cur = &Result{Statement: e.Stmt}
			buf = buf[:0]
		case EventData:
			buf = append(buf, e.Data...)
		case EventEnd:
			cur.Statement = e.Stmt
			cur.Text = string(buf)
			out = append(out, *cur)
			cur = nil
		}
		return nil
	})
	sc := NewScanner(cfg, h)
	if _, err := io.CopyBuffer(sc, r, make([]byte, 64<<10)); err != nil {
		return out, err
	}
	if err := sc.Close(); err != nil {
		return out, err
	}
	return out, nil
}
