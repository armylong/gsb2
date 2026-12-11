package hbl

import (
	"fmt"
	"io"
	"time"
)

// EventKind 标识输出事件的种类。
type EventKind int

const (
	EventReading EventKind = iota + 1
	EventGaugeChange
	EventDatumConfirmed
	EventNote
	EventError
)

func (k EventKind) String() string {
	switch k {
	case EventReading:
		return "READING"
	case EventGaugeChange:
		return "GAUGE_CHANGE"
	case EventDatumConfirmed:
		return "DATUM_CONFIRMED"
	case EventNote:
		return "NOTE"
	case EventError:
		return "ERROR"
	default:
		return "UNKNOWN"
	}
}

// Event 是解析器的输出单元。事件一旦产出即不可变：晚到的零点确认或
// 维护说明只会影响之后的事件，绝不回填、改写已经输出的读数。
type Event struct {
	Kind  EventKind
	Type  FrameType
	Range Range

	// 完整帧原文（含首尾行与换行）。结构化帧始终提供；超过 noteRawCap
	// 的 NOTE 帧为 nil（可通过 RawFrame 按 Range 回读）。
	Raw []byte

	// 通用标识
	Station string
	Unit    string
	Gauge   string

	// 读数事件
	Time        time.Time
	TimeOffset  int // 本地时区偏移（秒）
	Reading     Decimal
	Level       Decimal // Reading + 已确认零点；LevelValid=false 时为零值
	LevelValid  bool
	Provisional bool // 该读数引用的水尺尚未经更换通告确认

	// 水尺更换
	OldGauge string
	NewGauge string

	// 零点
	Datum Decimal

	// 维护说明
	NoteText []byte

	// 解析错误（仅 Kind==EventError）
	Err *ParseError
}

// 每个设备单元保留的水尺纪元上限——真实设备一生不可能达到，达到即异常。
const maxEpochsPerUnit = 128

type epoch struct {
	gauge       string
	provisional bool // 未经 GAUGE_CHANGE 通告，由读数隐式建立
	datum       Decimal
	confirmed   bool
}

type unitState struct {
	station string
	epochs  []*epoch
}

func (u *unitState) findEpoch(gauge string) *epoch {
	for _, e := range u.epochs {
		if e.gauge == gauge {
			return e
		}
	}
	return nil
}

// Parser 是流式解析器。除正在处理的一帧外不缓存 payload，内存只随
// 设备单元数（每单元少量水尺纪元）增长，与记录总量无关。
type Parser struct {
	sr      *streamReader
	units   map[string]*unitState
	pending []*Event // 重新同步时一次产生多个事件，排队返回
	ended   bool

	// MaxPayload 限制结构化帧的最大 payload；MaxNote 限制 NOTE 帧
	//（流式处理）；noteRawCap 以内的 NOTE 仍把原文放进事件。
	MaxPayload int64
	MaxNote    int64
	noteRawCap int64
}

// NewParser 创建解析器。
func NewParser(r io.Reader) *Parser {
	return &Parser{
		sr:         newStreamReader(r),
		units:      make(map[string]*unitState),
		MaxPayload: DefaultMaxPayload,
		MaxNote:    DefaultMaxNote,
		noteRawCap: DefaultMaxPayload,
	}
}

// Next 返回下一个事件。流正常结束时返回 io.EOF。
func (p *Parser) Next() (*Event, error) {
	if len(p.pending) > 0 {
		ev := p.pending[0]
		p.pending = p.pending[1:]
		return ev, nil
	}
	if p.ended {
		return nil, io.EOF
	}
	for {
		frameStart := p.sr.position()
		line, _, _, err := p.sr.ReadLine(headerMaxBytes)
		if err == io.EOF {
			p.ended = true
			return nil, io.EOF
		}
		if err == ErrTruncated {
			return p.errorEvent(ErrCodeTruncated, "流在帧结束前截断: "+string(line),
				Range{frameStart, p.sr.position()}, "", nil), nil
		}
		if err == ErrLineTooLong {
			// 超长行：该行已被整体跳过，按坏帧处理并尝试重同步。
			return p.badHeaderThenResync(frameStart, err, ErrCodeBadFrame)
		}
		if err != nil {
			return nil, err
		}
		h, err := parseHeader(line)
		if err != nil {
			// 首部坏掉：跳过垃圾字节直到下一个合法首部，垃圾区间（从坏
			// 首部行起点起）与下一帧各自成为独立事件，顺序保持不变。
			return p.badHeaderThenResync(frameStart, err, ErrCodeGarbageSkipped)
		}
		ev, err := p.readAndDispatch(h, frameStart)
		if err != nil {
			return nil, err
		}
		return ev, nil
	}
}

// badHeaderThenResync 处理无法解析的首部行：重同步到下一合法首部，把垃圾
// 区间错误事件与重同步后的首帧事件排队，返回队首。重同步失败（流结束）
// 时只返回垃圾事件并标记结束。
func (p *Parser) badHeaderThenResync(frameStart int64, cause error, code string) (*Event, error) {
	_, frameAt, nh, rerr := p.resync(p.sr)
	p.pending = append(p.pending, p.errorEvent(
		code, cause.Error(), Range{frameStart, frameAt}, "", nil))
	if rerr != nil {
		p.ended = true
		return p.pending[0], nil
	}
	ev, perr := p.readAndDispatch(nh, frameAt)
	if perr != nil {
		return nil, perr
	}
	p.pending = append(p.pending, ev)
	first := p.pending[0]
	p.pending = p.pending[1:]
	return first, nil
}

// readAndDispatch 读取首部之后的 payload 与尾部，校验后分发到状态机。
// 任何单帧错误都转为错误事件，不向上返回致命错误。
func (p *Parser) readAndDispatch(h FrameHeader, frameStart int64) (*Event, error) {
	limit := p.MaxPayload
	streamNote := false
	if h.Type == FrameNote && h.Len > p.noteRawCap {
		limit = p.MaxNote
		streamNote = true
	}
	if h.Len > limit {
		// 仍然按声明长度跳过 payload 与尾部，保持流位置可恢复；
		// 若声明本身是伪造巨值，Discard 会在真实 EOF 处结束。
		p.sr.Discard(h.Len)
		p.sr.ReadLine(trailerMaxBytes)
		return p.errorEvent(ErrCodePayloadTooLong,
			fmt.Sprintf("payload 长度 %d 超过上限 %d", h.Len, limit),
			Range{frameStart, p.sr.position()}, h.Type, h.Attrs), nil
	}

	sink := &hashSink{remain: h.Len}
	var payload []byte
	if !streamNote {
		payload = make([]byte, 0, h.Len)
		sink.w = &byteWriter{buf: &payload}
	}
	if h.Len > 0 {
		// 分块读取，避免一次大分配的另一份拷贝。
		chunk := make([]byte, 64*1024)
		remain := h.Len
		for remain > 0 {
			n := int64(len(chunk))
			if n > remain {
				n = remain
			}
			if _, rerr := p.sr.ReadFull(chunk[:n]); rerr != nil {
				return p.errorEvent(ErrCodeTruncated, rerr.Error(),
					Range{frameStart, p.sr.position()}, h.Type, h.Attrs), nil
			}
			if _, werr := sink.Write(chunk[:n]); werr != nil {
				return p.errorEvent(ErrCodePayloadTooLong, werr.Error(),
					Range{frameStart, p.sr.position()}, h.Type, h.Attrs), nil
			}
			remain -= n
		}
	}
	trailer, _, _, err := p.sr.ReadLine(trailerMaxBytes)
	if err != nil {
		code := ErrCodeBadFrame
		if err == ErrTruncated {
			code = ErrCodeTruncated
		}
		return p.errorEvent(code, "读取尾部失败: "+err.Error(),
			Range{frameStart, p.sr.position()}, h.Type, h.Attrs), nil
	}
	frameEnd := p.sr.position()
	if terr := parseTrailer(trailer, h.Len, sink.h); terr != nil {
		return p.errorEvent(ErrCodeBadFrame, terr.Error(),
			Range{frameStart, frameEnd}, h.Type, h.Attrs), nil
	}

	ev := &Event{Type: h.Type, Range: Range{frameStart, frameEnd}}
	if !streamNote {
		ev.Raw = p.assembleRaw(h, payload, trailer)
	}
	return p.dispatch(h, payload, ev), nil
}

// assembleRaw 重组完整帧原文。首部行与尾部行需要重放，因此保留其文本；
// 总大小受 MaxPayload 约束，不会出现无界分配。
func (p *Parser) assembleRaw(h FrameHeader, payload, trailer []byte) []byte {
	out := make([]byte, 0, len(h.HeadLine)+1+len(payload)+len(trailer)+1)
	out = append(out, h.HeadLine...)
	out = append(out, '\n')
	out = append(out, payload...)
	out = append(out, trailer...)
	out = append(out, '\n')
	return out
}

func (p *Parser) errorEvent(code, msg string, r Range, typ FrameType, attrs map[string]string) *Event {
	return &Event{
		Kind:  EventError,
		Type:  typ,
		Range: r,
		Err: &ParseError{
			Code:      code,
			Message:   msg,
			Range:     r,
			FrameType: typ,
			Attrs:     attrs,
		},
	}
}

type byteWriter struct{ buf *[]byte }

func (w *byteWriter) Write(p []byte) (int, error) {
	*w.buf = append(*w.buf, p...)
	return len(p), nil
}
