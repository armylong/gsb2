package score

import (
	"bytes"
	"fmt"
	"strconv"
	"strings"
)

const defaultMaxLine = 1 << 20 // 1MB，足够容纳长歌词行

// Parser 是增量式记谱解析器。通过 Feed 喂入任意分块的字节流，
// 产出的事件顺序、原始位置、拍数与乐器归属与分块方式无关。
type Parser struct {
	sess *Session
	feed int

	late      bool // 迟到声部补录模式
	lateInstr int

	buf     []byte
	base    int64 // buf[0] 在输入流中的绝对偏移
	maxLine int
	discard bool // 丢弃当前超长行直到换行

	inSection      bool
	createdSection bool // 当前段是否由本解析器创建（迟到补录用）
	section        int
	hasKeySig      bool
	skip           bool // 出错后跳到下一个 @section

	timeSig      TimeSig
	measureCount map[[2]int]int // (section, instrument) -> 已见小节数
	closed       bool
}

// NewParser 创建主输入流解析器。
func (s *Session) NewParser() *Parser {
	p := &Parser{
		sess:         s,
		feed:         s.nextFeed,
		lateInstr:    -1,
		maxLine:      defaultMaxLine,
		timeSig:      TimeSig{4, 4},
		measureCount: map[[2]int]int{},
	}
	s.nextFeed++
	return p
}

// NewLateParser 创建迟到声部的补录解析器，只接受乐器 instr 的音符行，
// 已确认的小节、拍号、调号不会被它改动（冲突会被记录并忽略）。
func (s *Session) NewLateParser(instr string) (*Parser, bool) {
	idx, ok := s.instrIndex[instr]
	if !ok {
		return nil, false
	}
	p := s.NewParser()
	p.late = true
	p.lateInstr = idx
	return p, true
}

// Feed 喂入一块字节。可以按任意大小分块。
func (p *Parser) Feed(chunk []byte) {
	p.buf = append(p.buf, chunk...)
	for {
		i := bytes.IndexByte(p.buf, '\n')
		if i < 0 {
			if !p.discard && len(p.buf) > p.maxLine {
				p.sess.report(ParseError{
					Feed: p.feed, Kind: ErrLineTooLong,
					Offset: p.base, Length: len(p.buf),
					Msg: "line exceeds length limit",
				})
				p.discard = true
			}
			if p.discard {
				p.base += int64(len(p.buf))
				p.buf = p.buf[:0]
			}
			return
		}
		if p.discard {
			p.base += int64(i) + 1
			p.buf = p.buf[i+1:]
			p.discard = false
			continue
		}
		line := p.buf[:i]
		start := p.base
		p.base += int64(i) + 1
		p.buf = p.buf[i+1:]
		p.line(string(line), start)
	}
}

// Close 结束输入：处理末尾无换行的行，并报告未闭合的段落/延音。
func (p *Parser) Close() {
	if p.closed {
		return
	}
	p.closed = true
	if len(p.buf) > 0 {
		line := string(p.buf)
		start := p.base
		p.base += int64(len(p.buf))
		p.buf = nil
		if !p.discard {
			p.line(line, start)
		}
	}
	if p.inSection {
		p.sess.report(ParseError{
			Feed: p.feed, Kind: ErrUnclosedSection, Offset: p.base,
			Msg: "section not closed at end of input",
		})
		p.inSection = false
		p.sess.endTies(p.feed, p.section)
	}
}

func (p *Parser) line(l string, off int64) {
	l = strings.TrimSuffix(l, "\r")
	t := strings.TrimSpace(l)
	if t == "" || t[0] == '#' {
		return
	}
	if t[0] == '@' {
		cmd, _ := splitCmd(t)
		if p.skip && cmd != "@section" {
			return
		}
		p.skip = false
		lead := len(l) - len(strings.TrimLeft(l, " \t"))
		p.directive(t, off+int64(lead))
		return
	}
	if p.skip {
		return
	}
	p.noteLine(l, off)
}

// ---------------- 指令 ----------------

func (p *Parser) directive(t string, off int64) {
	cmd, args := splitCmd(t)
	bad := func(msg string) {
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrBadDirective, Offset: off, Length: len(t), Msg: msg})
	}
	switch cmd {
	case "@score":
		if title, ok := parseQuoted(args); ok {
			p.sess.name = title
		} else if args != "" {
			bad("malformed @score")
		}
	case "@instrument":
		if p.late {
			bad("@instrument not allowed in a late feed")
			return
		}
		if p.inSection {
			bad("@instrument inside a section")
			return
		}
		id, name, ok := parseIDTitle(args)
		if !ok || id == "" {
			bad("malformed @instrument")
			return
		}
		idx, isNew := p.sess.instrument(id, name)
		if isNew {
			p.sess.emit(p.feed, Event{Kind: EvInstrument, Instrument: idx, Section: -1, Measure: -1,
				Name: id, Text: name, Offset: off, Length: len(t)})
		}
	case "@section":
		id, title, ok := parseIDTitle(args)
		if !ok || id == "" {
			bad("malformed @section")
			return
		}
		p.startSection(id, title, off, len(t))
	case "@endsection":
		if !p.inSection {
			bad("@endsection outside a section")
			return
		}
		p.sess.endTies(p.feed, p.section)
		if !p.late || p.createdSection {
			p.sess.emit(p.feed, Event{Kind: EvSectionEnd, Section: p.section,
				Instrument: -1, Measure: -1, Offset: off, Length: len(t)})
		}
		p.inSection = false
	case "@timesig":
		sig, ok := parseTimeSig(args)
		if !ok {
			bad("malformed @timesig")
			return
		}
		if p.late && !p.createdSection {
			// 迟到声部不得改动已确认段落的拍号
			if p.inSection && p.sess.sectionConfirmed[p.section] && !p.sess.sigKnown(p.section, sig) {
				p.sess.report(ParseError{Feed: p.feed, Kind: ErrConflict, Offset: off, Length: len(t),
					Msg: "late time signature contradicts confirmed section; ignored"})
			}
			p.timeSig = sig
			return
		}
		p.timeSig = sig
		sect := -1
		if p.inSection {
			sect = p.section
			p.sess.sectSigs[p.section] = append(p.sess.sectSigs[p.section], sig)
		}
		p.sess.emit(p.feed, Event{Kind: EvTimeSig, Section: sect, Instrument: -1, Measure: -1,
			Num: sig.Num, Den: sig.Den, Offset: off, Length: len(t)})
	case "@keysig":
		key := args
		if key == "" || strings.ContainsAny(key, " \t") {
			bad("malformed @keysig")
			return
		}
		if !p.inSection {
			bad("@keysig outside a section")
			return
		}
		if p.late && !p.createdSection {
			if p.sess.sectionConfirmed[p.section] && !containsStr(p.sess.sectKeys[p.section], key) {
				p.sess.report(ParseError{Feed: p.feed, Kind: ErrConflict, Offset: off, Length: len(t),
					Msg: "late key signature contradicts confirmed section; ignored"})
			}
			p.hasKeySig = true
			return
		}
		p.hasKeySig = true
		p.sess.sectKeys[p.section] = append(p.sess.sectKeys[p.section], key)
		p.sess.emit(p.feed, Event{Kind: EvKeySig, Section: p.section, Instrument: -1, Measure: -1,
			Text: key, Offset: off, Length: len(t)})
	default:
		bad("unknown directive " + cmd)
	}
}

func (p *Parser) startSection(id, title string, off int64, rawLen int) {
	if p.inSection {
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrUnclosedSection, Offset: off, Length: rawLen,
			Msg: "previous section not closed before new @section"})
		p.sess.endTies(p.feed, p.section)
		p.inSection = false
	}
	idx, isNew := p.sess.section(id, title)
	p.section = idx
	p.inSection = true
	p.createdSection = isNew
	p.hasKeySig = len(p.sess.sectKeys[idx]) > 0
	if isNew {
		p.sess.sectInitSig[idx] = p.timeSig
	} else {
		p.timeSig = p.sess.sectInitSig[idx]
	}
	if !p.late || isNew {
		p.sess.emit(p.feed, Event{Kind: EvSectionStart, Section: idx, Instrument: -1, Measure: -1,
			Name: id, Text: title, Offset: off, Length: rawLen})
	}
}

// ---------------- 音符行 ----------------

func (p *Parser) noteLine(l string, off int64) {
	bar := strings.IndexByte(l, '|')
	if bar < 0 {
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrBadToken, Offset: off, Length: len(l),
			Msg: "note line without '|'"})
		return
	}
	id := strings.TrimSpace(l[:bar])
	if !p.inSection {
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrNoteOutsideSection, Offset: off, Length: len(l),
			Msg: "note line outside a section"})
		return
	}
	instr, ok := p.sess.instrIndex[id]
	if !ok {
		idOff := off + int64(strings.Index(l, id))
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrUnknownInstrument, Offset: idOff, Length: len(id),
			Msg: "unknown instrument " + strconv.Quote(id)})
		return
	}
	if p.late && instr != p.lateInstr {
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrUnexpectedInstrument, Offset: off, Length: len(l),
			Msg: "late feed may only carry instrument " + p.sess.instruments[p.lateInstr].id})
		return
	}
	if !p.hasKeySig {
		// 调号缺失：本段无法核对，跳到下一段，已确认内容保留
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrMissingKeySig, Offset: off, Length: len(l),
			Msg: "section has no @keysig; skipping to next @section"})
		p.inSection = false
		p.skip = true
		return
	}
	rest := l[bar+1:]
	base := off + int64(bar) + 1
	spans, terminated := splitMeasures(rest, base)
	for i, sp := range spans {
		if i == len(spans)-1 && !terminated {
			key := [2]int{p.section, instr}
			p.measureCount[key]++
			if _, perr := scanMeasure(sp.text, sp.off); perr != nil {
				perr.Feed = p.feed
				p.sess.report(*perr)
			} else {
				p.sess.report(ParseError{Feed: p.feed, Kind: ErrUnclosedMeasure, Offset: sp.off, Length: len(sp.text),
					Msg: "measure not terminated with '|'"})
			}
			continue
		}
		p.measure(instr, sp)
	}
}

func (p *Parser) measure(instr int, sp span) {
	key := [2]int{p.section, instr}
	mIdx := p.measureCount[key]
	p.measureCount[key] = mIdx + 1
	if p.sess.isConfirmed(p.section, instr, mIdx) {
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrConflict, Offset: sp.off, Length: len(sp.text),
			Msg: "measure already confirmed; late data ignored"})
		return
	}
	toks, perr := scanMeasure(sp.text, sp.off)
	if perr != nil {
		perr.Feed = p.feed
		p.sess.report(*perr)
		return
	}
	capacity := Frac(int64(p.timeSig.Num), 1)

	// 整小节延续：小节里只有一个 ~
	if len(toks) == 1 && toks[0].kind == tokSustain {
		ts := p.sess.getTie(p.feed, instr)
		if ts == nil {
			p.sess.report(ParseError{Feed: p.feed, Kind: ErrTieMismatch, Offset: toks[0].off, Length: 1,
				Msg: "sustain '~' without an open tie"})
			return
		}
		nb := ts.beats.Add(capacity)
		p.sess.startTie(p.feed, instr, tieState{section: ts.section, measure: ts.measure,
			pitch: ts.pitch, beats: nb, offset: ts.offset})
		p.sess.confirmMeasure(p.feed, instr, p.section, mIdx, []Event{{
			Kind: EvSustain, Instrument: instr, Section: p.section, Measure: mIdx,
			Offset: toks[0].off, Length: 1, Pitch: ts.pitch, Beats: nb,
		}})
		return
	}

	var evs []Event
	sum := Frac(0, 1)
	open := p.sess.getTie(p.feed, instr)
	var pending *tieState
	stopped := false
	for _, tk := range toks {
		switch tk.kind {
		case tokSustain:
			p.sess.report(ParseError{Feed: p.feed, Kind: ErrBadToken, Offset: tk.off, Length: tk.raw,
				Msg: "'~' must be the only token in a measure"})
			return
		case tokAnnot:
			if len(evs) == 0 {
				p.sess.report(ParseError{Feed: p.feed, Kind: ErrMisplacedAnnotation, Offset: tk.off, Length: tk.raw,
					Msg: "annotation has no preceding note"})
				return
			}
			evs[len(evs)-1].Text = tk.text
			evs[len(evs)-1].TextOffset = tk.off
		case tokNote:
			pitch, beats, tie, isRest, ok := parseNote(tk.text)
			if !ok {
				p.sess.report(ParseError{Feed: p.feed, Kind: ErrBadToken, Offset: tk.off, Length: tk.raw,
					Msg: "cannot parse note " + strconv.Quote(tk.text)})
				return
			}
			kind := EvNote
			if isRest {
				kind = EvRest
			}
			ev := Event{Kind: kind, Instrument: instr, Section: p.section, Measure: mIdx,
				Offset: tk.off, Length: tk.raw, Pitch: pitch, Beats: beats}
			if open != nil && !stopped {
				if isRest || pitch != open.pitch {
					p.sess.report(ParseError{Feed: p.feed, Kind: ErrTieMismatch, Offset: tk.off, Length: tk.raw,
						Msg: "tie on " + open.pitch + " not continued"})
					return
				}
				ev.TieStop = true
				stopped = true
			}
			if tie {
				if isRest {
					p.sess.report(ParseError{Feed: p.feed, Kind: ErrBadToken, Offset: tk.off, Length: tk.raw,
						Msg: "rest cannot be tied"})
					return
				}
				if pending != nil {
					p.sess.report(ParseError{Feed: p.feed, Kind: ErrBadToken, Offset: tk.off, Length: tk.raw,
						Msg: "multiple ties in one measure"})
					return
				}
				t := tieState{section: p.section, measure: mIdx, pitch: pitch, beats: beats, offset: tk.off}
				if open != nil && stopped { // 延续已有的连线
					t.beats = open.beats.Add(beats)
					t.offset = open.offset
					t.measure = open.measure
				}
				pending = &t
				ev.TieOpen = true
			}
			sum = sum.Add(beats)
			evs = append(evs, ev)
		}
	}
	if !sum.Eq(capacity) {
		p.sess.report(ParseError{Feed: p.feed, Kind: ErrMeasureBeats, Offset: sp.off, Length: len(sp.text),
			Msg: fmt.Sprintf("measure sums to %s beats, time signature allows %s", sum, capacity)})
		return
	}
	if open != nil && pending == nil {
		p.sess.stopTie(p.feed, instr)
	}
	if pending != nil {
		p.sess.startTie(p.feed, instr, *pending)
	}
	p.sess.confirmMeasure(p.feed, instr, p.section, mIdx, evs)
}

// ---------------- 词法 ----------------

type span struct {
	text string
	off  int64
}

// splitMeasures 按引号外的 | 切分小节。terminated 为 false 表示末尾有未闭合小节。
func splitMeasures(s string, base int64) ([]span, bool) {
	var out []span
	start := 0
	inQ := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		if inQ {
			if c == '\\' {
				i++
				continue
			}
			if c == '"' {
				inQ = false
			}
			continue
		}
		if c == '"' {
			inQ = true
			continue
		}
		if c == '|' {
			out = append(out, span{s[start:i], base + int64(start)})
			start = i + 1
		}
	}
	if strings.TrimSpace(s[start:]) == "" {
		return out, true
	}
	return append(out, span{s[start:], base + int64(start)}), false
}

type tokKind int

const (
	tokNote tokKind = iota
	tokSustain
	tokAnnot
)

type token struct {
	kind tokKind
	text string // 音符原文 / 附注内容（已反转义）
	off  int64
	raw  int
}

// scanMeasure 把一个小节切成记号。引号内可以有空格、'歌词'、|、@section 等，
// 只有小节语境里的 " 才是附注定界符，与行首指令语境的段落标记互不混淆。
func scanMeasure(text string, base int64) ([]token, *ParseError) {
	var toks []token
	i := 0
	for i < len(text) {
		c := text[i]
		if c == ' ' || c == '\t' {
			i++
			continue
		}
		if c == '"' {
			j := i + 1
			var sb strings.Builder
			for {
				if j >= len(text) {
					return nil, &ParseError{Kind: ErrUnterminatedString, Offset: base + int64(i), Length: len(text) - i,
						Msg: "unterminated annotation string"}
				}
				if text[j] == '\\' && j+1 < len(text) {
					sb.WriteByte(text[j+1])
					j += 2
					continue
				}
				if text[j] == '"' {
					break
				}
				sb.WriteByte(text[j])
				j++
			}
			toks = append(toks, token{kind: tokAnnot, text: sb.String(), off: base + int64(i), raw: j - i + 1})
			i = j + 1
			continue
		}
		j := i
		for j < len(text) && text[j] != ' ' && text[j] != '\t' {
			j++
		}
		word := text[i:j]
		if word == "~" {
			toks = append(toks, token{kind: tokSustain, off: base + int64(i), raw: 1})
		} else {
			toks = append(toks, token{kind: tokNote, text: word, off: base + int64(i), raw: j - i})
		}
		i = j
	}
	return toks, nil
}

// parseNote 解析 音高@拍数[~]，如 c4@2、f#3@1/2、x@0.5、r@1。
func parseNote(w string) (pitch string, beats Fraction, tie, rest, ok bool) {
	if strings.HasSuffix(w, "~") {
		tie = true
		w = w[:len(w)-1]
	}
	at := strings.IndexByte(w, '@')
	if at <= 0 || at == len(w)-1 {
		return "", Fraction{}, false, false, false
	}
	pitch = w[:at]
	b, ok2 := parseBeats(w[at+1:])
	if !ok2 {
		return "", Fraction{}, false, false, false
	}
	switch {
	case pitch == "r":
		rest = true
		pitch = ""
	case pitch == "x": // 鼓
	default:
		if !validPitch(pitch) {
			return "", Fraction{}, false, false, false
		}
	}
	return pitch, b, tie, rest, true
}

func validPitch(p string) bool {
	if len(p) < 2 || len(p) > 3 {
		return false
	}
	if p[0] < 'a' || p[0] > 'g' {
		return false
	}
	i := 1
	if p[i] == '#' || p[i] == 'b' {
		i++
	}
	if i != len(p)-1 {
		return false
	}
	return p[i] >= '0' && p[i] <= '9'
}

// parseBeats 支持 整数、n/m 分数、小数（精确化约为分数）。
func parseBeats(s string) (Fraction, bool) {
	if i := strings.IndexByte(s, '/'); i >= 0 {
		n, err1 := strconv.ParseInt(s[:i], 10, 64)
		d, err2 := strconv.ParseInt(s[i+1:], 10, 64)
		if err1 != nil || err2 != nil || n <= 0 || d <= 0 {
			return Fraction{}, false
		}
		return Frac(n, d), true
	}
	if i := strings.IndexByte(s, '.'); i >= 0 {
		ip := s[:i]
		fp := s[i+1:]
		if ip == "" {
			ip = "0"
		}
		n1, err1 := strconv.ParseInt(ip, 10, 64)
		n2, err2 := strconv.ParseInt(fp, 10, 64)
		if err1 != nil || err2 != nil || n1 < 0 || fp == "" {
			return Fraction{}, false
		}
		den := int64(1)
		for range fp {
			den *= 10
		}
		f := Frac(n1*den+n2, den)
		if f.Num <= 0 {
			return Fraction{}, false
		}
		return f, true
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil || n <= 0 {
		return Fraction{}, false
	}
	return Frac(n, 1), true
}

// ---------------- 指令参数 ----------------

func splitCmd(t string) (string, string) {
	i := strings.IndexAny(t, " \t")
	if i < 0 {
		return t, ""
	}
	return t[:i], strings.TrimSpace(t[i+1:])
}

// parseIDTitle 解析 `id "标题"` 或 `id`。
func parseIDTitle(args string) (id, title string, ok bool) {
	args = strings.TrimSpace(args)
	if args == "" {
		return "", "", false
	}
	if args[0] != '"' {
		i := strings.IndexAny(args, " \t")
		if i < 0 {
			return args, "", true
		}
		id = args[:i]
		args = strings.TrimSpace(args[i+1:])
		if args == "" {
			return id, "", true
		}
	}
	title, ok = parseQuoted(args)
	return id, title, ok
}

// parseQuoted 解析一个完整占据 s 的 "..." 串（支持 \" 转义）。
func parseQuoted(s string) (string, bool) {
	if len(s) < 2 || s[0] != '"' {
		return "", false
	}
	var b strings.Builder
	for i := 1; i < len(s); i++ {
		c := s[i]
		if c == '\\' && i+1 < len(s) {
			b.WriteByte(s[i+1])
			i++
			continue
		}
		if c == '"' {
			return b.String(), strings.TrimSpace(s[i+1:]) == ""
		}
		b.WriteByte(c)
	}
	return "", false
}

func parseTimeSig(s string) (TimeSig, bool) {
	i := strings.IndexByte(s, '/')
	if i <= 0 || i == len(s)-1 {
		return TimeSig{}, false
	}
	n, err1 := strconv.Atoi(s[:i])
	d, err2 := strconv.Atoi(s[i+1:])
	if err1 != nil || err2 != nil || n <= 0 || d <= 0 {
		return TimeSig{}, false
	}
	return TimeSig{n, d}, true
}

func containsStr(xs []string, v string) bool {
	for _, x := range xs {
		if x == v {
			return true
		}
	}
	return false
}
