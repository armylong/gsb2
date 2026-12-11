package score

import "sort"

// tieState 一条未闭合延音的会话状态。
type tieState struct {
	section, measure int
	pitch            string
	beats            Fraction // 已确认拍数
	offset           int64
}

type instrInfo struct{ id, name string }
type sectInfo struct{ id, title string }

// Session 是一份正在构建的总谱：保存确认水位、延音状态和错误，
// 保证已确认内容不可被迟到数据改动。不是并发安全的。
type Session struct {
	sink Sink
	name string

	instruments []instrInfo
	instrIndex  map[string]int
	sections    []sectInfo
	sectionIdx  map[string]int

	seq              int64
	nextFeed         int
	confirmed        map[[2]int]int // (section, instrument) -> 已确认小节数
	sectionConfirmed map[int]bool   // 段落是否已有任何已确认小节
	sectSigs         map[int][]TimeSig
	sectInitSig      map[int]TimeSig
	sectKeys         map[int][]string
	ties             map[[2]int]*tieState // (feed, instrument)

	errs     []ParseError
	errCount int
}

// New 创建一个会话，已确认事件发往 sink。
func New(sink Sink) *Session {
	return &Session{
		sink:             sink,
		instrIndex:       map[string]int{},
		sectionIdx:       map[string]int{},
		confirmed:        map[[2]int]int{},
		sectionConfirmed: map[int]bool{},
		sectSigs:         map[int][]TimeSig{},
		sectInitSig:      map[int]TimeSig{},
		sectKeys:         map[int][]string{},
		ties:             map[[2]int]*tieState{},
	}
}

const maxStoredErrors = 128

func (s *Session) report(e ParseError) {
	s.errCount++
	if len(s.errs) < maxStoredErrors {
		s.errs = append(s.errs, e)
	}
}

// NumErrors 返回错误总数（包括未留存详情的）。
func (s *Session) NumErrors() int { return s.errCount }

// Errors 返回留存的错误（最多 128 条，按发生顺序）。
func (s *Session) Errors() []ParseError { return s.errs }

// FirstError 返回首个无法核对的范围。
func (s *Session) FirstError() (ParseError, bool) {
	if len(s.errs) == 0 {
		return ParseError{}, false
	}
	return s.errs[0], true
}

// ConfirmedThrough 返回某乐器在某段落已确认的小节数。
func (s *Session) ConfirmedThrough(section, instrument int) int {
	return s.confirmed[[2]int{section, instrument}]
}

// OpenSustains 返回当前仍未闭合的延音及其已确认拍数（供预览显示"确认到哪"）。
func (s *Session) OpenSustains() []Sustain {
	out := make([]Sustain, 0, len(s.ties))
	for k, ts := range s.ties {
		out = append(out, Sustain{
			Feed: k[0], Instrument: k[1],
			Section: ts.section, Measure: ts.measure,
			Pitch: ts.pitch, ConfirmedBeats: ts.beats, Offset: ts.offset,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Feed != out[j].Feed {
			return out[i].Feed < out[j].Feed
		}
		return out[i].Instrument < out[j].Instrument
	})
	return out
}

func (s *Session) emit(feed int, ev Event) {
	ev.Feed = feed
	ev.Seq = s.seq
	s.seq++
	s.sink.Emit(ev)
}

func (s *Session) instrument(id, name string) (int, bool) {
	if idx, ok := s.instrIndex[id]; ok {
		return idx, false
	}
	idx := len(s.instruments)
	s.instruments = append(s.instruments, instrInfo{id, name})
	s.instrIndex[id] = idx
	return idx, true
}

func (s *Session) section(id, title string) (int, bool) {
	if idx, ok := s.sectionIdx[id]; ok {
		return idx, false
	}
	idx := len(s.sections)
	s.sections = append(s.sections, sectInfo{id, title})
	s.sectionIdx[id] = idx
	return idx, true
}

func (s *Session) isConfirmed(section, instr, measure int) bool {
	return s.confirmed[[2]int{section, instr}] > measure
}

func (s *Session) sigKnown(section int, sig TimeSig) bool {
	if s.sectInitSig[section] == sig {
		return true
	}
	for _, t := range s.sectSigs[section] {
		if t == sig {
			return true
		}
	}
	return false
}

// confirmMeasure 在小节验证通过后调用：发出事件并推进确认水位。
// 调用前需用 isConfirmed 排除冲突。
func (s *Session) confirmMeasure(feed, instr, section, measure int, evs []Event) {
	for _, ev := range evs {
		s.emit(feed, ev)
	}
	s.confirmed[[2]int{section, instr}] = measure + 1
	s.sectionConfirmed[section] = true
}

func (s *Session) getTie(feed, instr int) *tieState {
	return s.ties[[2]int{feed, instr}]
}

func (s *Session) startTie(feed, instr int, ts tieState) {
	s.ties[[2]int{feed, instr}] = &ts
}

func (s *Session) stopTie(feed, instr int) {
	delete(s.ties, [2]int{feed, instr})
}

// endTies 在段落结束或输入结束时报告并清理未闭合延音。
func (s *Session) endTies(feed, section int) {
	keys := make([][2]int, 0, len(s.ties))
	for k, ts := range s.ties {
		if k[0] == feed && ts.section == section {
			keys = append(keys, k)
		}
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i][1] < keys[j][1] })
	for _, k := range keys {
		ts := s.ties[k]
		s.report(ParseError{
			Feed: feed, Kind: ErrDanglingTie, Offset: ts.offset,
			Msg: "tie on " + ts.pitch + " never resolved",
		})
		delete(s.ties, k)
	}
}
