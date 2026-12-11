// Package parse 负责把逐行的布样清单解析成结构化事件。
//
// 清单是面向行的纯文本（UTF-8），每条指令占一行，字段以空白分隔：
//
//	卷 N                       开始第 N 卷
//	宽度 W                     本卷成品宽度（每行色段宽度之和必须等于 W）
//	色名 简称 全名             本卷色名表：简称 -> 全名（仅对本卷有效）
//	说明 任意文字              说明行；“说明”之后原样保留，哪怕出现“结束/色段”等字样
//	色段 方向 简称:宽 ...      一条织行，方向为 左 或 右（按开工方向记录的连续色段）
//	重复 [次数]                普通重复区开始；次数缺省为 1，可嵌套
//	换边重织 [次数]            换边重织组开始；每次重织开工边相反，可嵌套
//	结束                       闭合最近一个重复区/换边重织组
//	卷尾                       当前卷正常结束
//
// 空行忽略。除“说明”外，指令关键字必须整词匹配，所以说明里原样出现
// “结束”“色段”等词不会被误判成指令。
//
// 解析器本身不保存织行节点：节点通过 Handler 交给存储层（内存或磁盘
// 假脱机），解析期只保留深度有限的块栈，因此内存与织行总数无关。
package parse

import (
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"unicode/utf8"

	"colcheck/internal/stream"
)

// Pos 指向原始清单中的一个位置（全部从 1 计数，便于人工核对）。
type Pos struct {
	Roll   int   // 卷号；尚未进入任何卷时为 0
	Line   int64 // 逻辑行号
	Offset int64 // 该行首字节在原始清单中的全局字节偏移
	Col    int   // 行内字段起始列（按字节计，从 1 开始）
}

func (p Pos) String() string {
	if p.Roll > 0 {
		return fmt.Sprintf("卷%d 行%d(字节偏移%d,列%d)", p.Roll, p.Line, p.Offset, p.Col)
	}
	return fmt.Sprintf("行%d(字节偏移%d,列%d)", p.Line, p.Offset, p.Col)
}

// Segment 是一条织行内、按开工方向记录的一个连续色段。
type Segment struct {
	Name  string // 色名简称（解析为本卷色名表中的全名）
	Width int64  // 色段宽度
}

// Kind 区分两类可重复块。
type Kind int

const (
	KindRepeat Kind = iota // 普通重复区
	KindFlip               // 换边重织组
)

// Node 是展开前的扁平 AST 节点（顺序存放，块用 ID 首尾相连）。
type Node struct {
	IsEnd    bool      // true 表示块的闭合节点，false 为 Begin/织行
	Kind     Kind      // 对 Begin/End 有效
	Dir      string    // 织行开工方向："左" 或 "右"
	Segs     []Segment // 织行色段（按开工方向）
	Times    int64     // 块重复次数
	BeginID  int64     // End 节点指回对应的 Begin
	EndID    int64     // Begin 节点指向对应的 End
	SubRows  int64     // 块体（一次展开）包含的织行数，闭合时算出
	RowCount int64     // End 节点：整个块展开后的总行数 = SubRows * Times
	Pos      Pos       // 节点来源位置
}

// Diagnostic 是一条带原始位置的诊断。
type Diagnostic struct {
	Pos Pos
	Msg string
}

func (d Diagnostic) String() string { return d.Pos.String() + ": " + d.Msg }

// RollMeta 是一卷在解析期保留的全部信息（不含织行节点）。
type RollMeta struct {
	Number   int
	Width    int64
	HasWidth bool
	Colors   map[string]string // 简称 -> 全名
	Notes    []string
	Start    Pos
	// Diag 记录本卷在解析期产生的诊断（宽度复核在展开期另行产生）。
	Diag []Diagnostic
	// 未闭合的块栈，仅解析期使用。
	stack []openFrame
}

// openFrame 是一个尚未闭合的重复块的解析状态。
type openFrame struct {
	id      int64 // Begin 节点的扁平 ID
	kind    Kind
	times   int64
	pos     Pos
	subRows int64 // 块体一次展开的织行数（闭合嵌套块时把其总行数折进来）
}

// Handler 接收解析事件。节点 ID 由解析器按出现顺序分配（从 0 开始），
// 存储层按同一顺序追加即可对齐。
type Handler interface {
	BeginRoll(number int, pos Pos)
	Width(w int64, pos Pos)
	Color(alias, full string, pos Pos)
	Note(text string, pos Pos)
	Row(id int64, dir string, segs []Segment, pos Pos)
	Begin(id int64, kind Kind, times int64, pos Pos)
	End(id, beginID, subRows, totalRows int64, kind Kind, times int64, pos Pos)
	// EndRoll 在“卷尾”（complete=true）或 EOF 截断（complete=false）时触发。
	EndRoll(pos Pos, complete bool)
	// Error 报告任何语法/结构错误；解析不会因错误中断，而是尽量恢复继续。
	Error(d Diagnostic)
}

// Parser 驱动 stream.Reader 逐行解析。
type Parser struct {
	sr      *stream.Reader
	h       Handler
	cur     *RollMeta
	nextID  int64
	rollNum int
	maxDiag int
}

// NewParser 构造解析器。maxDiagPerRoll<=0 时每卷最多保留 200 条诊断。
func NewParser(sr *stream.Reader, h Handler, maxDiagPerRoll int) *Parser {
	if maxDiagPerRoll <= 0 {
		maxDiagPerRoll = 200
	}
	return &Parser{sr: sr, h: h, maxDiag: maxDiagPerRoll}
}

// Current 返回当前卷的元数据（无当前卷时为 nil）。
func (p *Parser) Current() *RollMeta { return p.cur }

// Run 读到 EOF 为止；EOF 本身不作为错误返回。
func (p *Parser) Run() error {
	for {
		line, err := p.sr.Next()
		if errors.Is(err, io.EOF) {
			p.finishEOF()
			return nil
		}
		if err != nil {
			return err
		}
		p.dispatch(line)
	}
}

// field 记录一个空白分隔字段的字节区间。
type field struct {
	start, end int
	col        int
}

func fieldsOf(b []byte) []field {
	var fs []field
	i := 0
	for i < len(b) {
		for i < len(b) && isSpace(b[i]) {
			i++
		}
		if i >= len(b) {
			break
		}
		start := i
		for i < len(b) && !isSpace(b[i]) {
			i++
		}
		fs = append(fs, field{start: start, end: i, col: start + 1})
	}
	return fs
}

func isSpace(c byte) bool { return c == ' ' || c == '\t' || c == '\v' || c == '\f' }

func (p *Parser) pos(line stream.Line, f field) Pos {
	return Pos{Roll: p.rollNum, Line: line.LineNo, Offset: line.Offset, Col: f.col}
}

func (p *Parser) curPos(line stream.Line) Pos {
	return Pos{Roll: p.rollNum, Line: line.LineNo, Offset: line.Offset, Col: 1}
}

func (p *Parser) report(line stream.Line, f field, format string, args ...any) {
	d := Diagnostic{Pos: p.pos(line, f), Msg: fmt.Sprintf(format, args...)}
	p.h.Error(d)
	if p.cur != nil && len(p.cur.Diag) < p.maxDiag {
		p.cur.Diag = append(p.cur.Diag, d)
	}
}

func (p *Parser) dispatch(line stream.Line) {
	text := line.Text
	if len(strings.TrimSpace(string(text))) == 0 {
		return // 空行（含纯空白）忽略
	}
	fs := fieldsOf(text)
	kw := string(text[fs[0].start:fs[0].end])
	pos0 := field{start: 0, end: fs[0].end, col: 1}

	switch kw {
	case "卷":
		p.parseRoll(line, fs, text)
	case "宽度":
		p.needRoll(line, pos0, func() {
			if len(fs) != 2 {
				p.report(line, fs[0], "宽度 需要恰好 1 个参数")
				return
			}
			w, ok := parsePosInt(line, fs[1], text, p)
			if !ok {
				return
			}
			if p.cur.HasWidth {
				p.report(line, fs[1], "宽度 重复声明（此前为 %d）", p.cur.Width)
				return
			}
			p.cur.Width = w
			p.cur.HasWidth = true
			p.h.Width(w, p.pos(line, fs[1]))
		})
	case "色名":
		p.needRoll(line, pos0, func() {
			if len(fs) != 3 {
				p.report(line, fs[0], "色名 需要“简称 全名”两个参数")
				return
			}
			alias := string(text[fs[1].start:fs[1].end])
			full := string(text[fs[2].start:fs[2].end])
			if _, dup := p.cur.Colors[alias]; dup {
				p.report(line, fs[1], "色名简称 %q 在本卷重复定义", alias)
				return
			}
			p.cur.Colors[alias] = full
			p.h.Color(alias, full, p.pos(line, fs[1]))
		})
	case "说明":
		// “说明”之后的全部内容原样保留（去掉紧跟的一个空白），关键字不再解释。
		p.needRoll(line, pos0, func() {
			body := ""
			if len(fs) > 1 {
				body = string(text[fs[1].start:])
			}
			p.cur.Notes = append(p.cur.Notes, body)
			p.h.Note(body, p.curPos(line))
		})
	case "色段":
		p.needRoll(line, pos0, func() { p.parseRow(line, fs, text) })
	case "重复", "换边重织":
		p.needRoll(line, pos0, func() { p.parseBegin(line, fs, text, kw) })
	case "结束":
		p.needRoll(line, pos0, func() { p.parseEnd(line, fs) })
	case "卷尾":
		p.parseEndRoll(line, fs, true)
	default:
		p.report(line, fs[0], "无法识别的指令 %q", kw)
	}
}

func (p *Parser) needRoll(line stream.Line, f field, fn func()) {
	if p.cur == nil {
		p.report(line, f, "指令出现在任何“卷”之外")
		return
	}
	fn()
}

func (p *Parser) parseRoll(line stream.Line, fs []field, text []byte) {
	if len(fs) != 2 {
		p.report(line, fs[0], "卷 需要恰好 1 个卷号参数")
		return
	}
	n, ok := parsePosInt(line, fs[1], text, p)
	if !ok {
		return
	}
	if p.cur != nil {
		p.report(line, fs[1], "卷 %d 未写“卷尾”就开始了新卷 %d", p.cur.Number, n)
		p.closeOpen(line)
		p.h.EndRoll(p.curPos(line), false)
		p.cur = nil
	}
	p.rollNum = int(n)
	p.cur = &RollMeta{Number: int(n), Colors: map[string]string{}, Start: p.curPos(line)}
	p.h.BeginRoll(int(n), p.curPos(line))
}

func (p *Parser) parseRow(line stream.Line, fs []field, text []byte) {
	if len(fs) < 3 {
		p.report(line, fs[0], "色段 需要“方向”和至少一个“简称:宽度”色段")
		return
	}
	dir := string(text[fs[1].start:fs[1].end])
	if dir != "左" && dir != "右" {
		p.report(line, fs[1], "开工方向必须是 左 或 右，得到 %q", dir)
		return
	}
	segs := make([]Segment, 0, len(fs)-2)
	for _, f := range fs[2:] {
		tok := text[f.start:f.end]
		colon := -1
		for i, c := range tok {
			if c == ':' {
				colon = i
				break
			}
		}
		if colon <= 0 || colon == len(tok)-1 {
			p.report(line, f, "色段格式应为 简称:宽度，得到 %q", string(tok))
			return
		}
		name := string(tok[:colon])
		w, err := strconv.ParseInt(string(tok[colon+1:]), 10, 64)
		if err != nil || w <= 0 {
			p.report(line, f, "色段宽度必须是正整数，得到 %q", string(tok[colon+1:]))
			return
		}
		if !utf8.ValidString(name) {
			p.report(line, f, "色名简称不是合法 UTF-8: %q", name)
			return
		}
		segs = append(segs, Segment{Name: name, Width: w})
	}
	id := p.nextID
	p.nextID++
	if len(p.cur.stack) > 0 {
		p.cur.stack[len(p.cur.stack)-1].subRows++
	}
	p.h.Row(id, dir, segs, p.pos(line, fs[0]))
}

func (p *Parser) parseBegin(line stream.Line, fs []field, text []byte, kw string) {
	times := int64(1)
	if len(fs) == 2 {
		t, ok := parsePosInt(line, fs[1], text, p)
		if !ok {
			return
		}
		times = t
	} else if len(fs) > 2 {
		p.report(line, fs[0], "%s 最多带 1 个次数参数", kw)
		return
	}
	kind := KindRepeat
	if kw == "换边重织" {
		kind = KindFlip
	}
	id := p.nextID
	p.nextID++
	p.cur.stack = append(p.cur.stack, openFrame{id: id, kind: kind, times: times, pos: p.pos(line, fs[0])})
	p.h.Begin(id, kind, times, p.pos(line, fs[0]))
}

func (p *Parser) parseEnd(line stream.Line, fs []field) {
	if len(fs) != 1 {
		p.report(line, fs[0], "结束 不接受参数")
		return
	}
	st := p.cur.stack
	if len(st) == 0 {
		p.report(line, fs[0], "结束 没有匹配的 重复/换边重织")
		return
	}
	frame := st[len(st)-1]
	p.cur.stack = st[:len(st)-1]
	total, ov := mulOverflow(frame.subRows, frame.times)
	if ov {
		p.report(line, fs[0], "重复展开织行数溢出 int64")
	}
	endID := p.nextID
	p.nextID++
	// 把本块总行数折进外层块的块体计数。
	if len(p.cur.stack) > 0 {
		p.cur.stack[len(p.cur.stack)-1].subRows += total
	}
	p.h.End(endID, frame.id, frame.subRows, total, frame.kind, frame.times, p.pos(line, fs[0]))
}

func (p *Parser) parseEndRoll(line stream.Line, fs []field, complete bool) {
	if p.cur == nil {
		p.report(line, fs[0], "卷尾 没有对应的 卷")
		return
	}
	if len(fs) != 1 {
		p.report(line, fs[0], "卷尾 不接受参数")
	}
	if len(p.cur.stack) > 0 {
		p.report(line, fs[0], "卷 %d 结束时仍有 %d 个重复区未闭合", p.cur.Number, len(p.cur.stack))
		p.closeOpen(line)
	}
	p.h.EndRoll(p.curPos(line), complete)
	p.cur = nil
	p.rollNum = 0
	p.nextID = 0
}

// closeOpen 把未闭合的块当作结构错误处理（用于卷尾/EOF 恢复）。
func (p *Parser) closeOpen(line stream.Line) {
	for len(p.cur.stack) > 0 {
		frame := p.cur.stack[len(p.cur.stack)-1]
		p.cur.stack = p.cur.stack[:len(p.cur.stack)-1]
		p.report(line, field{col: 1}, "位于 %s 的 %s 块缺少 结束",
			frame.pos.String(), kindName(frame.kind))
	}
}

func (p *Parser) finishEOF() {
	if p.cur == nil {
		return
	}
	// 清单停在半行/未收尾：只把这一卷报为未完成，前面已交付的结果不变。
	p.closeOpen(stream.Line{LineNo: p.cur.Start.Line, Offset: p.cur.Start.Offset})
	p.h.EndRoll(p.cur.Start, false)
	p.cur = nil
}

func parsePosInt(line stream.Line, f field, text []byte, p *Parser) (int64, bool) {
	v, err := strconv.ParseInt(string(text[f.start:f.end]), 10, 64)
	if err != nil || v <= 0 {
		p.report(line, f, "需要正整数，得到 %q", string(text[f.start:f.end]))
		return 0, false
	}
	return v, true
}

func mulOverflow(a, b int64) (int64, bool) {
	if a == 0 || b == 0 {
		return 0, false
	}
	r := a * b
	if r/b != a {
		return 0, true
	}
	return r, false
}

func kindName(k Kind) string {
	if k == KindFlip {
		return "换边重织"
	}
	return "重复"
}
