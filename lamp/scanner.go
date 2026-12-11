package lamp

import (
	"bytes"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

// DefaultPieceSize bounds the decoded remark bytes handed to the caller in one
// piece. Pieces are cut from the decoded remark at a fixed size, so their
// boundaries never depend on how the network split the input.
const DefaultPieceSize = 32 << 10

// maxCellBytes bounds decoded text kept for a non-remark column. A longer value
// is reported as field_too_long; the rest of the row is still consumed so the
// next row is unaffected.
const maxCellBytes = 64 << 10

// Options configures an Importer.
type Options struct {
	// Handler receives every event. It may retain Record and ErrorInfo; the
	// []byte in Event.Data is only valid for the duration of the call.
	// Returning an error stops that batch.
	Handler func(Event) error

	// Store is the provenance index shared by every batch. When nil the
	// Importer creates a MemoryStore.
	Store Provenance

	// PieceSize overrides DefaultPieceSize.
	PieceSize int
}

// Importer is the single entry point all batches are fed into.
type Importer struct {
	store     Provenance
	handler   func(Event) error
	pieceSize int
	batches   int
	items     int
	errs      int
}

// New returns an Importer.
func New(opts Options) *Importer {
	store := opts.Store
	if store == nil {
		store = NewMemoryStore()
	}
	size := opts.PieceSize
	if size <= 0 {
		size = DefaultPieceSize
	}
	return &Importer{store: store, handler: opts.Handler, pieceSize: size}
}

// Store returns the provenance index in use.
func (im *Importer) Store() Provenance { return im.store }

// Stats reports batches begun, items delivered and errors delivered.
func (im *Importer) Stats() (batches, items, errs int) {
	return im.batches, im.items, im.errs
}

// BeginBatch validates a declaration and returns a batch ready for Feed.
// An unusable declaration returns a *DialectError carrying the batch and
// source id; other batches are unaffected.
func (im *Importer) BeginBatch(d Dialect) (*Batch, error) {
	c, err := newCodec(d.Encoding)
	if err != nil {
		return nil, &DialectError{Batch: d.Batch, Source: sourceOf(d), Field: "encoding", Message: err.Error()}
	}
	b := &Batch{im: im, d: d, c: c, line: 1}
	b.source = sourceOf(d)
	if len(d.Columns) == 0 {
		return nil, b.declErr("columns", "no columns declared")
	}
	b.columns = make([]string, len(d.Columns))
	b.roles = make([]string, len(d.Columns))
	b.lampIdx, b.qtyIdx, b.remarkIdx = -1, -1, -1
	for i, name := range d.Columns {
		name = strings.TrimSpace(name)
		if name == "" {
			return nil, b.declErr("columns", fmt.Sprintf("column %d has no name", i))
		}
		b.columns[i] = name
		role := roleOf(name)
		b.roles[i] = role
		switch role {
		case RoleLamp:
			if b.lampIdx >= 0 {
				return nil, b.declErr("columns", "lamp column declared twice")
			}
			b.lampIdx = i
		case RoleQty:
			if b.qtyIdx >= 0 {
				return nil, b.declErr("columns", "quantity column declared twice")
			}
			b.qtyIdx = i
		case RoleRemark:
			if b.remarkIdx >= 0 {
				return nil, b.declErr("columns", "remark column declared twice")
			}
			b.remarkIdx = i
		}
	}
	if b.lampIdx < 0 || b.qtyIdx < 0 || b.remarkIdx < 0 {
		missing := make([]string, 0, 3)
		if b.lampIdx < 0 {
			missing = append(missing, RoleLamp)
		}
		if b.qtyIdx < 0 {
			missing = append(missing, RoleQty)
		}
		if b.remarkIdx < 0 {
			missing = append(missing, RoleRemark)
		}
		return nil, b.declErr("columns", "missing required column(s): "+strings.Join(missing, ", "))
	}

	// Delimiter, quote and escape are declared as text in the batch's own
	// encoding, then matched against the original bytes.
	if d.Delimiter == "" {
		d.Delimiter = ","
	}
	if b.delimiter, err = c.encodeToken(d.Delimiter); err != nil {
		return nil, b.declErr("delimiter", err.Error())
	}
	quote := d.Quote
	if quote == "" && !d.NoQuote {
		quote = "\""
	}
	if b.quote, err = c.encodeToken(quote); err != nil {
		return nil, b.declErr("quote", err.Error())
	}
	if b.escape, err = c.encodeToken(d.Escape); err != nil {
		return nil, b.declErr("escape", err.Error())
	}
	if len(b.delimiter) == 0 {
		return nil, b.declErr("delimiter", "delimiter is empty")
	}
	if len(b.quote) > 0 && bytes.Equal(b.quote, b.delimiter) {
		return nil, b.declErr("quote", "quote and delimiter are identical")
	}
	if len(b.escape) > 0 && len(b.quote) > 0 && bytes.HasPrefix(b.quote, b.escape) {
		return nil, b.declErr("escape", "quote begins with the escape token")
	}
	if b.cr, err = c.encodeToken("\r"); err != nil {
		return nil, b.declErr("encoding", err.Error())
	}
	if b.lf, err = c.encodeToken("\n"); err != nil {
		return nil, b.declErr("encoding", err.Error())
	}
	b.crlf = append(append([]byte(nil), b.cr...), b.lf...)

	switch strings.ToLower(strings.TrimSpace(d.Newline)) {
	case "", "auto", "any":
		b.nlMode = nlAuto
	case "lf", "\\n":
		b.nlMode = nlLF
	case "crlf", "\\r\\n":
		b.nlMode = nlCRLF
	case "cr", "\\r":
		b.nlMode = nlCR
	default:
		return nil, b.declErr("newline", fmt.Sprintf("unknown newline convention %q", d.Newline))
	}

	b.skipBlank = d.SkipBlank == nil || *d.SkipBlank
	if d.TrimSpace != nil {
		b.trim = *d.TrimSpace
	} else {
		b.trim = true
	}

	if len(d.KeyColumns) == 0 {
		b.keyIdx = []int{b.lampIdx}
	} else {
		for _, name := range d.KeyColumns {
			found := -1
			for i, col := range b.columns {
				if strings.EqualFold(col, strings.TrimSpace(name)) {
					found = i
					break
				}
			}
			if found < 0 {
				return nil, b.declErr("key_columns", fmt.Sprintf("key column %q is not declared", name))
			}
			b.keyIdx = append(b.keyIdx, found)
		}
	}
	b.fields = make([]Field, 0, len(b.columns)+2)
	b.values = make([]string, 0, len(b.columns)+2)
	im.batches++
	return b, nil
}

func sourceOf(d Dialect) string {
	if d.Source != "" {
		return d.Source
	}
	return d.Batch
}

func (b *Batch) declErr(field, msg string) *DialectError {
	return &DialectError{Batch: b.d.Batch, Source: b.source, Field: field, Message: msg}
}

const (
	nlAuto = iota
	nlLF
	nlCRLF
	nlCR
)

const (
	stFieldStart = iota
	stUnquoted
	stQuoted
	stAfterQuote
	stEscaped
	stJunk
)

// Batch is one declared delivery. Feed calls must not overlap.
type Batch struct {
	im     *Importer
	d      Dialect
	c      *codec
	source string

	delimiter, quote, escape []byte
	cr, lf, crlf             []byte
	nlMode                   int
	skipBlank, trim          bool
	columns, roles           []string
	lampIdx, qtyIdx          int
	remarkIdx                int
	keyIdx                   []int

	// raw holds bytes not yet consumed; raw[0] is at absolute offset base.
	// It is reader-owned, never an alias of the caller's chunk.
	raw  []byte
	base int64
	line int

	state             int
	lastProgressPos   int
	lastProgressState int
	bomChecked        bool
	finished          bool
	handlerErr        error
	headerDone        bool
	curPair           int64
	records           int64

	inRecord   bool
	recStart   int64
	recLine    int
	idx        int
	fieldStart int64
	quoteStart int64
	fieldQuote bool
	cell       []byte
	cellCut    bool
	remarkText int64
	pieces     int64
	pending    []byte
	fields     []Field
	values     []string

	rowErrCode  string
	rowErrMsg   string
	rowErrField int
	rowErrStart int64
	rowErrEnd   int64
	rowHasErr   bool
}

// Feed hands one chunk of the batch's original bytes to the reader. Any split
// is allowed, including one byte at a time.
func (b *Batch) Feed(p []byte) error {
	if b.finished {
		return errors.New("lamp: batch already closed")
	}
	if b.handlerErr != nil {
		return b.handlerErr
	}
	// Always copy: the caller may reuse p for the next feed, and an alias
	// would be overwritten under a partially consumed tail.
	b.raw = append(b.raw, p...)
	if err := b.run(false); err != nil {
		b.handlerErr = err
		return err
	}
	return nil
}

// Close finishes the batch. A record cut off by the end of the stream is
// reported as truncated, with the position it started at. Close is idempotent.
func (b *Batch) Close() error {
	if b.finished {
		return b.handlerErr
	}
	b.finished = true
	if b.handlerErr != nil {
		return b.handlerErr
	}
	if err := b.run(true); err != nil {
		b.handlerErr = err
		return err
	}
	if b.inRecord {
		if err := b.finishTruncated(); err != nil {
			b.handlerErr = err
			return err
		}
	}
	b.raw, b.cell, b.pending = nil, nil, nil
	return b.handlerErr
}

// PendingBytes reports bytes the batch holds between feeds.
func (b *Batch) PendingBytes() int { return len(b.raw) + len(b.cell) + len(b.pending) }

func (b *Batch) abs(i int) int64 { return b.base + int64(i) }

// run consumes as much of b.raw as possible.
func (b *Batch) run(final bool) error {
	pos := 0
	for {
		if !b.bomChecked {
			n, decided := b.bomLen(final)
			if !decided {
				break
			}
			b.bomChecked = true
			pos += n
		}
		if pos >= len(b.raw) && !b.inRecord {
			break
		}
		if pos >= len(b.raw) && !final {
			break
		}
		adv, needMore, err := b.step(pos, final)
		if err != nil {
			b.consume(pos)
			return err
		}
		if adv == 0 && needMore {
			break
		}
		if adv == 0 && !needMore {
			// A state transition consumed nothing; loop again with the new
			// state. A transition may not repeat without progress, else a
			// malformed byte would spin forever.
			if pos >= len(b.raw) && !final {
				break
			}
			if b.lastProgressPos == pos && b.lastProgressState == b.state {
				// Force a byte to be consumed so the loop always progresses.
				w := b.c.width(b.raw[pos:])
				if w <= 0 {
					w = 1
				}
				if err := b.emitData(b.raw[pos : pos+w]); err != nil {
					b.consume(pos)
					return err
				}
				b.state = stUnquoted
				b.fieldStart = b.abs(pos)
				pos += w
				b.lastProgressPos, b.lastProgressState = -1, -1
				continue
			}
			b.lastProgressPos, b.lastProgressState = pos, b.state
			continue
		}
		b.lastProgressPos, b.lastProgressState = -1, -1
		pos += adv
	}
	b.consume(pos)
	return nil
}

// consume drops the first pos bytes of raw and advances base. The remaining
// tail is copied away from the caller's buffer, so the reader never retains or
// mutates the caller's chunk.
func (b *Batch) consume(pos int) {
	if pos <= 0 {
		return
	}
	rest := len(b.raw) - pos
	if rest == 0 {
		b.raw = nil
		b.base += int64(pos)
		return
	}
	n := copy(b.raw, b.raw[pos:])
	b.raw = b.raw[:n]
	b.base += int64(pos)
}

func (b *Batch) bomLen(final bool) (int, bool) {
	mark := bomFor(b.c.name)
	if len(mark) == 0 {
		return 0, true
	}
	n := hasBOM(b.c, b.raw)
	if n > 0 {
		if len(b.raw) < n {
			return 0, final
		}
		return n, true
	}
	if !final && len(b.raw) < len(mark) && bytes.HasPrefix(mark, b.raw) {
		// The mark may still be arriving.
		return 0, false
	}
	return 0, true
}

func (b *Batch) step(pos int, final bool) (int, bool, error) {
	if !b.inRecord {
		b.beginRecord(pos)
	}
	switch b.state {
	case stFieldStart:
		return b.stepFieldStart(pos, final)
	case stUnquoted:
		return b.stepUnquoted(pos, final)
	case stQuoted:
		return b.stepQuoted(pos, final)
	case stAfterQuote:
		return b.stepAfterQuote(pos, final)
	case stEscaped:
		return b.stepEscaped(pos, final)
	case stJunk:
		return b.stepJunk(pos, final)
	}
	return 0, true, nil
}

func (b *Batch) beginRecord(pos int) {
	b.inRecord = true
	b.recStart = b.abs(pos)
	b.recLine = b.line
	b.curPair = b.records + 1
	b.idx = 0
	b.fieldStart = b.recStart
	b.state = stFieldStart
	b.fields = b.fields[:0]
	b.values = b.values[:0]
	b.cell = b.cell[:0]
	b.cellCut = false
	b.remarkText = 0
	b.pieces = 0
	b.pending = b.pending[:0]
	b.rowHasErr = false
	b.rowErrStart, b.rowErrEnd = 0, 0
	b.rowErrField = 0
	b.rowErrCode, b.rowErrMsg = "", ""
}

func (b *Batch) emit(ev Event) error {
	ev.Batch = b.d.Batch
	ev.Source = b.source
	ev.Index = b.curPair
	switch ev.Kind {
	case EventItem:
		b.im.items++
	case EventError:
		b.im.errs++
	}
	if b.im.handler == nil {
		return nil
	}
	return b.im.handler(ev)
}

func (b *Batch) rowError(code, msg string, fieldIdx int, fieldStart, fieldEnd int64) {
	if b.rowHasErr {
		return
	}
	b.rowHasErr = true
	b.rowErrCode = code
	b.rowErrMsg = msg
	b.rowErrField = fieldIdx
	b.rowErrStart = fieldStart
	b.rowErrEnd = fieldEnd
}

// hit is the next token found by locate. tok < 0 means a newline.
type hit struct {
	pos   int
	tok   int
	nlLen int
	ok    bool
}

// locate finds the earliest delimiter, quote, escape or newline token at or
// after pos, scanning on character boundaries. hold is the index from which
// the buffer must be kept for the next feed: it is where an incomplete
// character or the start of a token split across feeds begins. When no token
// is found, the caller may safely consume up to hold.
func (b *Batch) locate(pos int, final bool, toks [][]byte, wantNL bool) (hit, int) {
	hold := -1
	i := pos
	for i < len(b.raw) {
		if wantNL {
			n, need := b.newlineAt(i, final)
			if need {
				return hit{}, i
			}
			if n > 0 {
				return hit{pos: i, tok: -1, nlLen: n, ok: true}, len(b.raw)
			}
		}
		for k, t := range toks {
			if len(t) == 0 {
				continue
			}
			if i+len(t) <= len(b.raw) && bytes.Equal(b.raw[i:i+len(t)], t) {
				return hit{pos: i, tok: k, ok: true}, len(b.raw)
			}
			if !final && i+len(t) > len(b.raw) && bytes.HasPrefix(t, b.raw[i:]) {
				if hold < 0 || i < hold {
					hold = i
				}
			}
		}
		w := b.c.width(b.raw[i:])
		if w == 0 {
			if !final {
				if hold < 0 || i < hold {
					hold = i
				}
				break
			}
			w = 1
		}
		i += w
	}
	if hold < 0 {
		hold = i
	}
	return hit{}, hold
}

func (b *Batch) stepFieldStart(pos int, final bool) (int, bool, error) {
	if pos >= len(b.raw) {
		b.addField(b.abs(pos), b.abs(pos), false)
		return b.endRecord(pos, 0)
	}
	h, hold := b.locate(pos, final, [][]byte{b.quote, b.delimiter}, true)
	if h.ok {
		if h.pos > pos {
			b.state = stUnquoted
			b.fieldQuote = false
			b.fieldStart = b.abs(pos)
			b.startCell(false)
			return 0, false, nil
		}
		switch {
		case h.tok == 0:
			b.state = stQuoted
			b.quoteStart = b.abs(pos)
			b.fieldQuote = true
			b.fieldStart = b.abs(pos)
			b.startCell(true)
			return len(b.quote), false, nil
		case h.tok == 1:
			b.addField(b.abs(pos), b.abs(pos), false)
			next := pos + len(b.delimiter)
			b.fieldStart = b.abs(next)
			b.startCell(false)
			b.state = stFieldStart
			return len(b.delimiter), false, nil
		default:
			b.addField(b.abs(pos), b.abs(pos), false)
			return b.endRecord(pos, h.nlLen)
		}
	}
	if hold > pos {
		b.state = stUnquoted
		b.fieldQuote = false
		b.fieldStart = b.abs(pos)
		b.startCell(false)
		return 0, false, nil
	}
	return 0, true, nil
}

// startCell begins a field's decoded value. Remark fields stream; other
// columns keep a bounded cell.
func (b *Batch) startCell(isRemark bool) {
	b.cell = b.cell[:0]
	b.cellCut = false
	_ = isRemark
}

func (b *Batch) stepUnquoted(pos int, final bool) (int, bool, error) {
	h, hold := b.locate(pos, final, [][]byte{b.delimiter}, true)
	if h.ok {
		if h.pos > pos {
			if err := b.emitData(b.raw[pos:h.pos]); err != nil {
				return 0, true, err
			}
			return h.pos - pos, false, nil
		}
		if h.tok == 0 {
			b.addField(b.fieldStart, b.abs(pos), b.fieldQuote)
			next := pos + len(b.delimiter)
			b.fieldStart = b.abs(next)
			b.startCell(false)
			b.state = stFieldStart
			return len(b.delimiter), false, nil
		}
		b.addField(b.fieldStart, b.abs(pos), b.fieldQuote)
		return b.endRecord(pos, h.nlLen)
	}
	if final {
		if pos < len(b.raw) {
			if err := b.emitData(b.raw[pos:]); err != nil {
				return 0, true, err
			}
		}
		b.addField(b.fieldStart, b.abs(len(b.raw)), b.fieldQuote)
		n, more, err := b.endRecord(len(b.raw), 0)
		return len(b.raw) - pos + n, more, err
	}
	if hold > pos {
		if err := b.emitData(b.raw[pos:hold]); err != nil {
			return 0, true, err
		}
		return hold - pos, true, nil
	}
	return 0, true, nil
}

func (b *Batch) stepQuoted(pos int, final bool) (int, bool, error) {
	h, hold := b.locate(pos, final, [][]byte{b.quote, b.escape}, true)
	if h.ok {
		if h.pos > pos {
			if err := b.emitData(b.raw[pos:h.pos]); err != nil {
				return 0, true, err
			}
			return h.pos - pos, false, nil
		}
		switch {
		case h.tok == 0:
			after := pos + len(b.quote)
			if !final && after >= len(b.raw) {
				return 0, true, nil // wait for a possible doubled quote
			}
			if !final && len(b.raw)-after < len(b.quote) && bytes.HasPrefix(b.quote, b.raw[after:]) {
				return 0, true, nil
			}
			if b.matchToken(after, b.quote) {
				if err := b.emitData(b.quote); err != nil {
					return 0, true, err
				}
				return after + len(b.quote) - pos, false, nil
			}
			b.addField(b.fieldStart, b.abs(after), true)
			b.state = stAfterQuote
			return after - pos, false, nil
		case h.tok == 1:
			b.state = stEscaped
			return len(b.escape), false, nil
		default:
			if err := b.emitData(b.raw[pos : pos+h.nlLen]); err != nil {
				return 0, true, err
			}
			b.line++
			return h.nlLen, false, nil
		}
	}
	if final {
		if pos < len(b.raw) {
			if err := b.emitData(b.raw[pos:]); err != nil {
				return 0, true, err
			}
		}
		b.rowError("unterminated_quote", "quoted field is not closed", b.idx, b.quoteStart, b.abs(len(b.raw)))
		b.addField(b.fieldStart, b.abs(len(b.raw)), true)
		n, more, err := b.endRecord(len(b.raw), 0)
		return len(b.raw) - pos + n, more, err
	}
	if hold > pos {
		if err := b.emitData(b.raw[pos:hold]); err != nil {
			return 0, true, err
		}
		return hold - pos, true, nil
	}
	return 0, true, nil
}

func (b *Batch) stepEscaped(pos int, final bool) (int, bool, error) {
	if pos >= len(b.raw) {
		if final {
			if err := b.emitData(b.escape); err != nil {
				return 0, true, err
			}
			b.state = stQuoted
			return 0, false, nil
		}
		return 0, true, nil
	}
	w := b.c.width(b.raw[pos:])
	if w == 0 {
		if final {
			if err := b.emitData(b.raw[pos:]); err != nil {
				return 0, true, err
			}
			b.state = stQuoted
			return len(b.raw) - pos, false, nil
		}
		return 0, true, nil
	}
	if err := b.emitData(b.raw[pos : pos+w]); err != nil {
		return 0, true, err
	}
	b.state = stQuoted
	return w, false, nil
}

func (b *Batch) stepAfterQuote(pos int, final bool) (int, bool, error) {
	if pos >= len(b.raw) {
		if final {
			return b.endRecord(pos, 0)
		}
		return 0, true, nil
	}
	if b.matchToken(pos, b.delimiter) {
		next := pos + len(b.delimiter)
		b.fieldStart = b.abs(next)
		b.startCell(false)
		b.state = stFieldStart
		return len(b.delimiter), false, nil
	}
	if n, need := b.newlineAt(pos, final); need {
		return 0, true, nil
	} else if n > 0 {
		return b.endRecord(pos, n)
	}
	if !b.rowHasErr {
		b.rowError("junk_after_quote", "unexpected bytes after closing quote", b.idx-1, b.abs(pos), b.abs(len(b.raw)))
	}
	b.state = stJunk
	return 0, false, nil
}

func (b *Batch) stepJunk(pos int, final bool) (int, bool, error) {
	h, hold := b.locate(pos, final, [][]byte{b.delimiter}, true)
	if h.ok {
		if h.pos > pos {
			return h.pos - pos, false, nil
		}
		if h.tok == 0 {
			b.rowErrEnd = b.abs(pos)
			next := pos + len(b.delimiter)
			b.fieldStart = b.abs(next)
			b.startCell(false)
			b.state = stFieldStart
			return len(b.delimiter), false, nil
		}
		b.rowErrEnd = b.abs(pos)
		return b.endRecord(pos, h.nlLen)
	}
	if final {
		b.rowErrEnd = b.abs(len(b.raw))
		n, more, err := b.endRecord(len(b.raw), 0)
		return len(b.raw) - pos + n, more, err
	}
	if hold > pos {
		return hold - pos, true, nil
	}
	return 0, true, nil
}

func (b *Batch) matchToken(pos int, token []byte) bool {
	return len(token) > 0 && pos+len(token) <= len(b.raw) && bytes.Equal(b.raw[pos:pos+len(token)], token)
}

// newlineAt returns the byte length of a newline at pos (0 if none) and
// whether the decision needs more input.
func (b *Batch) newlineAt(pos int, final bool) (int, bool) {
	rest := b.raw[pos:]
	if len(rest) == 0 {
		return 0, false
	}
	switch b.nlMode {
	case nlLF:
		if bytes.HasPrefix(rest, b.lf) {
			return len(b.lf), false
		}
		if !final && len(rest) < len(b.lf) && bytes.HasPrefix(b.lf, rest) {
			return 0, true
		}
		return 0, false
	case nlCR:
		if bytes.HasPrefix(rest, b.cr) {
			return len(b.cr), false
		}
		if !final && len(rest) < len(b.cr) && bytes.HasPrefix(b.cr, rest) {
			return 0, true
		}
		return 0, false
	case nlCRLF:
		if bytes.HasPrefix(rest, b.crlf) {
			return len(b.crlf), false
		}
		if !final && len(rest) < len(b.crlf) && bytes.HasPrefix(b.crlf, rest) {
			return 0, true
		}
		return 0, false
	default:
		if bytes.HasPrefix(rest, b.crlf) {
			return len(b.crlf), false
		}
		if bytes.HasPrefix(rest, b.lf) {
			return len(b.lf), false
		}
		if bytes.HasPrefix(rest, b.cr) {
			if !final && len(rest) < len(b.crlf) && bytes.HasPrefix(b.crlf, rest) {
				return 0, true
			}
			return len(b.cr), false
		}
		return 0, false
	}
}

// addField records a completed field.
func (b *Batch) addField(start, end int64, quoted bool) {
	if b.cellCut {
		b.rowError("field_too_long", fmt.Sprintf("column %d exceeds the value limit", b.idx+1), b.idx, start, end)
	}
	f := Field{Index: b.idx, Start: start, End: end, Quoted: quoted}
	if b.idx < len(b.columns) {
		f.Name = b.columns[b.idx]
	}
	b.fields = append(b.fields, f)
	b.values = append(b.values, string(b.cell))
	b.idx++
	b.state = stFieldStart
	b.cell = b.cell[:0]
	b.cellCut = false
}

// endRecord finishes the record whose last field ended at pos. n is the length
// of the newline that ended it, or 0 at EOF.
func (b *Batch) endRecord(pos, n int) (int, bool, error) {
	rowEnd := b.abs(pos)
	if n > 0 {
		b.line++
	}
	b.inRecord = false
	b.state = stFieldStart
	if err := b.finishRecord(rowEnd); err != nil {
		return n, true, err
	}
	b.records++
	return n, false, nil
}

func (b *Batch) finishTruncated() error {
	eof := b.abs(len(b.raw))
	if b.state == stQuoted {
		b.rowError("unterminated_quote", "quoted field is not closed", b.idx, b.quoteStart, eof)
	} else {
		b.rowError("truncated_record", "batch ended in the middle of a record", b.idx, b.fieldStart, eof)
	}
	b.inRecord = false
	if err := b.finishRecord(eof); err != nil {
		return err
	}
	b.records++
	return nil
}

// emitData routes field content either to streaming remark pieces or to the
// bounded cell buffer.
func (b *Batch) emitData(raw []byte) error {
	if len(raw) == 0 {
		return nil
	}
	if b.idx == b.remarkIdx && !b.headerRowExpected() {
		return b.emitRemark(raw)
	}
	keep := b.headerRowExpected() || b.isKeyColumn(b.idx) || b.idx == b.lampIdx || b.idx == b.qtyIdx
	if !keep {
		return nil
	}
	if b.cellCut {
		return nil
	}
	decoded := b.c.decode(raw)
	if len(decoded) == 0 {
		return nil
	}
	b.cell = append(b.cell, decoded...)
	if len(b.cell) > maxCellBytes {
		b.cell = b.cell[:maxCellBytes]
		b.cellCut = true
	}
	return nil
}

func (b *Batch) isKeyColumn(idx int) bool {
	for _, k := range b.keyIdx {
		if k == idx {
			return true
		}
	}
	return false
}

func (b *Batch) headerRowExpected() bool {
	return b.d.HasHeader && !b.headerDone
}

// emitRemark decodes remark bytes into a pending buffer and emits fixed-size
// pieces as they become available.
func (b *Batch) emitRemark(raw []byte) error {
	if b.c.enc == nil {
		raw = sanitizeUTF8(raw)
		b.remarkText += int64(len(raw))
		if len(b.pending) == 0 && len(raw) >= b.im.pieceSize {
			for len(raw) >= b.im.pieceSize {
				cut := runeSafeCut(raw, b.im.pieceSize)
				piece := make([]byte, cut)
				copy(piece, raw[:cut])
				if err := b.emit(Event{Kind: EventPairData, PairIdx: b.curPair, PairStart: b.recStart, Line: b.recLine, Data: piece}); err != nil {
					return err
				}
				b.pieces++
				raw = raw[cut:]
			}
			if len(raw) > 0 {
				b.pending = append(b.pending, raw...)
			}
			return nil
		}
		b.pending = append(b.pending, raw...)
		return b.drainRemark()
	}
	decoded := b.c.decode(raw)
	b.remarkText += int64(len(decoded))
	b.pending = append(b.pending, decoded...)
	return b.drainRemark()
}

// runeSafeCut returns the largest cut <= size that does not split a UTF-8
// sequence.
func runeSafeCut(p []byte, size int) int {
	if size >= len(p) {
		return len(p)
	}
	cut := size
	for cut > 0 && !utf8.RuneStart(p[cut]) {
		cut--
	}
	if cut == 0 {
		cut = size
	}
	return cut
}

func (b *Batch) drainRemark() error {
	for len(b.pending) >= b.im.pieceSize {
		cut := runeSafeCut(b.pending, b.im.pieceSize)
		piece := make([]byte, cut)
		copy(piece, b.pending[:cut])
		if err := b.emit(Event{Kind: EventPairData, PairIdx: b.curPair, PairStart: b.recStart, Line: b.recLine, Data: piece}); err != nil {
			return err
		}
		b.pieces++
		n := copy(b.pending, b.pending[cut:])
		b.pending = b.pending[:n]
	}
	return nil
}

// finishRecord validates and delivers a completed record.
func (b *Batch) finishRecord(rowEnd int64) error {
	blank := len(b.fields) == 1 && !b.fields[0].Quoted && isBlankValue(b.values[0])
	if b.skipBlank && blank && !b.headerRowExpected() && !b.rowHasErr {
		return nil // drop blank line without observing anything
	}
	if b.headerRowExpected() {
		b.headerDone = true
		if len(b.fields) != len(b.columns) {
			b.rowError("header_mismatch", fmt.Sprintf("header has %d columns, declaration has %d", len(b.fields), len(b.columns)), len(b.columns), b.fields[0].Start, rowEnd)
		} else {
			for i := range b.fields {
				got := roleOf(b.values[i])
				if got != b.roles[i] {
					b.rowError("header_mismatch", fmt.Sprintf("header column %d is %q, declaration expects %q", i+1, strings.TrimSpace(b.values[i]), b.columns[i]), i, b.fields[i].Start, b.fields[i].End)
					break
				}
			}
		}
		if b.rowHasErr {
			return b.emitError(rowEnd)
		}
		return nil
	}
	b.checkRowShape(rowEnd)
	rec := b.buildRecord(rowEnd)
	return b.deliver(rec, rowEnd)
}

func (b *Batch) checkRowShape(rowEnd int64) {
	if b.rowHasErr {
		return
	}
	if len(b.fields) != len(b.columns) {
		fieldIdx := len(b.columns)
		start, end := rowEnd, rowEnd
		if len(b.fields) > len(b.columns) {
			start, end = b.fields[len(b.columns)].Start, b.fields[len(b.columns)].End
		}
		b.rowError("field_count", fmt.Sprintf("row has %d fields, declaration has %d", len(b.fields), len(b.columns)), fieldIdx, start, end)
		return
	}
	if strings.TrimSpace(b.cellValue(b.lampIdx)) == "" {
		b.rowError("missing_lamp", "lamp number is empty", b.lampIdx, b.fields[b.lampIdx].Start, b.fields[b.lampIdx].End)
		return
	}
	if q := strings.TrimSpace(b.cellValue(b.qtyIdx)); q != "" {
		if _, err := parseQuantity(q); err != nil {
			b.rowError("bad_quantity", "quantity "+err.Error(), b.qtyIdx, b.fields[b.qtyIdx].Start, b.fields[b.qtyIdx].End)
		}
	}
}

func isBlankValue(s string) bool {
	return strings.TrimSpace(s) == ""
}

func (b *Batch) cellValue(idx int) string {
	if idx < 0 || idx >= len(b.values) {
		return ""
	}
	return b.values[idx]
}

func parseQuantity(s string) (float64, error) {
	clean := strings.Map(func(r rune) rune {
		switch r {
		case ' ', '\t', ' ', '　', '\'':
			return -1
		}
		return r
	}, s)
	v, err := strconv.ParseFloat(clean, 64)
	if err != nil {
		return 0, fmt.Errorf("%q is not a number", s)
	}
	return v, nil
}

func (b *Batch) buildRecord(rowEnd int64) *Record {
	rec := &Record{
		Batch: b.d.Batch, Source: b.source, Line: b.recLine,
		RowStart: b.recStart, RowEnd: rowEnd,
		Fields:   append([]Field(nil), b.fields...),
		Complete: true,
	}
	if b.lampIdx >= 0 && b.lampIdx < len(b.values) {
		rec.Lamp = b.cleanValue(b.values[b.lampIdx])
	}
	if b.qtyIdx >= 0 && b.qtyIdx < len(b.values) {
		rec.QuantityRaw = b.cleanValue(b.values[b.qtyIdx])
		if rec.QuantityRaw != "" {
			if v, err := parseQuantity(rec.QuantityRaw); err == nil {
				rec.Quantity = v
				rec.HasQuantity = true
			}
		}
	}
	rec.RemarkLen = b.remarkText
	return rec
}

func (b *Batch) cleanValue(s string) string {
	if b.trim {
		s = strings.TrimSpace(s)
	}
	if isASCII(s) {
		return s
	}
	return string(sanitizeUTF8([]byte(s)))
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 {
			return false
		}
	}
	return true
}

// deliver observes and emits one complete record.
func (b *Batch) deliver(rec *Record, rowEnd int64) error {
	key := b.businessKey(rec)
	if b.rowHasErr {
		return b.reject(rec, rowEnd, key)
	}
	rec.Key = key
	d := b.im.store.Observe(key, obsFromRecord(rec))
	rec.Confirmed = d.Confirmed
	rec.Duplicate = d.Duplicate
	if err := b.closeRemark(rowEnd); err != nil {
		return err
	}
	return b.emit(Event{Kind: EventItem, Record: rec, PairIdx: b.curPair, PairStart: rec.RowStart, PairEnd: rowEnd, RowStart: rec.RowStart, RowEnd: rowEnd, Line: rec.Line, RemarkLen: rec.RemarkLen})
}

func (b *Batch) reject(rec *Record, rowEnd int64, key string) error {
	rec.Complete = false
	rec.Key = key
	if key != "" {
		obs := obsFromRecord(rec)
		obs.ErrCode = b.rowErrCode
		b.im.store.Observe(key, obs)
	}
	return b.emitError(rowEnd)
}

func (b *Batch) emitError(rowEnd int64) error {
	if err := b.closeRemark(rowEnd); err != nil {
		return err
	}
	errInfo := &ErrorInfo{
		Batch: b.d.Batch, Source: b.source,
		Code: b.rowErrCode, Message: b.rowErrMsg,
		RowStart: b.recStart, RowEnd: rowEnd, Line: b.recLine,
		FieldIndex: b.rowErrField, FieldStart: b.rowErrStart, FieldEnd: b.rowErrEnd,
	}
	return b.emit(Event{Kind: EventError, Err: errInfo, PairIdx: b.curPair, PairStart: b.recStart, PairEnd: rowEnd, RowStart: b.recStart, RowEnd: rowEnd, Line: b.recLine})
}

// closeRemark flushes the final piece and closes the pair when pieces were
// produced. rowEnd is the record's end offset; a record cut off by the end of
// the stream is marked truncated on the pair's closing event.
func (b *Batch) closeRemark(rowEnd int64) error {
	if len(b.pending) > 0 {
		piece := make([]byte, len(b.pending))
		copy(piece, b.pending)
		if err := b.emit(Event{Kind: EventPairData, PairIdx: b.curPair, PairStart: b.recStart, PairEnd: rowEnd, Line: b.recLine, Data: piece}); err != nil {
			return err
		}
		b.pieces++
		b.pending = b.pending[:0]
	}
	if b.pieces > 0 {
		return b.emit(Event{Kind: EventPairEnd, PairIdx: b.curPair, PairStart: b.recStart, PairEnd: rowEnd,
			RemarkLen: b.remarkText, Pieces: b.pieces, Line: b.recLine,
			PairTruncated: b.rowErrCode == "unterminated_quote" || b.rowErrCode == "truncated_record"})
	}
	return nil
}

// businessKey builds the deduplication key from the declared key columns.
func (b *Batch) businessKey(rec *Record) string {
	if len(b.keyIdx) == 1 && b.keyIdx[0] == b.lampIdx {
		return rec.Lamp
	}
	parts := make([]string, 0, len(b.keyIdx))
	for _, idx := range b.keyIdx {
		switch {
		case idx == b.lampIdx:
			parts = append(parts, rec.Lamp)
		case idx < len(b.values):
			parts = append(parts, strings.TrimSpace(b.values[idx]))
		default:
			parts = append(parts, "")
		}
	}
	return strings.Join(parts, "\x1f")
}
