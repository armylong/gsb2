// Package weave 把扁平 AST 展开成逐织行结果，并计算布正面（一律从
// 左侧计起）的色段位置。
//
// 换边规则：织行的“开工边”等于自身方向（左/右）叠加它所处的所有
// 换边重织组当前迭代的翻转次数——换边重织组每重复一次翻转一次，
// 普通重复区不翻转。翻转总次数为偶数时抵消（两次换边 == 没换），
// 为奇数时左右互换。组内织行的前后顺序始终保持清单顺序不变。
package weave

import (
	"fmt"

	"colcheck/internal/parse"
	"colcheck/internal/store"
)

// PlacedSegment 是一个色段在布正面上的位置（坐标从左侧 1 计起）。
type PlacedSegment struct {
	Index int64  // 该行内色段序号（按布正面从左到右，从 1 开始）
	Name  string // 色名简称
	Full  string // 经本卷色名表解析的全名；未登记时为空
	From  int64  // 起始列（含）
	To    int64  // 结束列（含）
	Width int64
}

// Row 是一条展开后的织行复核结果。
type Row struct {
	No        int64  // 全卷织行次序（从 1 开始）
	StartSide string // 实际开工边："左" 或 "右"
	Flips     int    // 叠加的换边翻转次数
	Segs      []PlacedSegment
	Src       parse.Pos // 源织行在清单中的位置
}

// frame 是显式展开栈的一帧（深度 = 嵌套层数，与织行数无关）。
type frame struct {
	beginID int64
	endID   int64
	kind    parse.Kind
	times   int64
	iter    int64 // 当前是第几次展开（从 0 开始）
}

// Walk 顺序展开 st 中的全部织行，对每行回调 fn。常驻内存仅为展开栈。
func Walk(st store.Store, colors map[string]string, fn func(Row) error) error {
	n := st.Len()
	if n == 0 {
		return nil
	}
	var stack []frame
	var rowNo int64
	id := int64(0)
	for id < n {
		node, err := st.Get(id)
		if err != nil {
			return err
		}
		if node.Dir != "" {
			rowNo++
			flips := 0
			for _, f := range stack {
				if f.kind == parse.KindFlip {
					flips += int(f.iter)
				}
			}
			rightStart := node.Dir == "右"
			if flips%2 == 1 {
				rightStart = !rightStart
			}
			side := "左"
			if rightStart {
				side = "右"
			}
			row := Row{No: rowNo, StartSide: side, Flips: flips, Src: node.Pos}
			row.Segs = Place(node.Segs, rightStart, colors)
			if err := fn(row); err != nil {
				return err
			}
			id++
			continue
		}
		if node.IsEnd {
			// End：当前块再展开一次，或弹出后回到外层块的下一条。
			if len(stack) == 0 {
				return fmt.Errorf("内部错误：id=%d 的 End 没有对应块", id)
			}
			top := &stack[len(stack)-1]
			top.iter++
			if top.iter < top.times {
				id = top.beginID + 1
			} else {
				stack = stack[:len(stack)-1]
				id = top.endID + 1
			}
			continue
		}
		if node.Kind == parse.KindRepeat || node.Kind == parse.KindFlip {
			// Begin：进入第一次展开。
			stack = append(stack, frame{
				beginID: id, endID: node.EndID, kind: node.Kind,
				times: node.Times, iter: 0,
			})
			id++
			continue
		} // 理论上不可达：织行与 Begin/End 已全部覆盖。
		id++
	}
	return nil
}

// Place 把按开工方向记录的色段换算成布正面从左计起的位置。
// 右开工时色段记录顺序与布正面左右相反，因此输出顺序反转，
// 但每个色段覆盖的物理列由宽度唯一确定。
func Place(segs []parse.Segment, rightStart bool, colors map[string]string) []PlacedSegment {
	m := len(segs)
	out := make([]PlacedSegment, m)
	// 先按记录顺序算出每个色段在“开工方向坐标系”里的累计起点。
	type span struct{ from, to int64 }
	spans := make([]span, m)
	var cursor int64
	for i, sg := range segs {
		spans[i] = span{from: cursor + 1, to: cursor + sg.Width}
		cursor += sg.Width
	}
	totalWidth := cursor
	for i, sg := range segs {
		var from, to int64
		if rightStart {
			// 右开工：第 i 段记录在右侧，镜像到左坐标。
			from = totalWidth - spans[i].to + 1
			to = totalWidth - spans[i].from + 1
		} else {
			from = spans[i].from
			to = spans[i].to
		}
		full := colors[sg.Name]
		out[i] = PlacedSegment{
			Index: int64(i + 1), Name: sg.Name, Full: full,
			From: from, To: to, Width: sg.Width,
		}
	}
	if rightStart {
		// 反转，使输出序号按布正面从左到右排列。
		for l, r := 0, m-1; l < r; l, r = l+1, r-1 {
			out[l], out[r] = out[r], out[l]
		}
		for i := range out {
			out[i].Index = int64(i + 1)
		}
	}
	return out
}

// CheckWidths 只做宽度/色名复核，不产出织行结果（用于先验证再输出）。
// 返回的诊断信息带源织行位置；缺少宽度声明时用 rollStart 标注卷的位置。
func CheckWidths(st store.Store, width int64, hasWidth bool, colors map[string]string, rollStart parse.Pos) []parse.Diagnostic {
	var diags []parse.Diagnostic
	seen := map[string]bool{}
	_ = Walk(st, colors, func(r Row) error {
		var sum int64
		for _, sg := range r.Segs {
			sum += sg.Width
			if _, ok := colors[sg.Name]; !ok && !seen[sg.Name] {
				seen[sg.Name] = true
				diags = append(diags, parse.Diagnostic{
					Pos: r.Src,
					Msg: fmt.Sprintf("色名简称 %q 未在本卷“色名”表登记", sg.Name),
				})
			}
		}
		if hasWidth && sum != width {
			diags = append(diags, parse.Diagnostic{
				Pos: r.Src,
				Msg: fmt.Sprintf("织行色段宽度之和 %d 不等于本卷成品宽度 %d", sum, width),
			})
		}
		return nil
	})
	if !hasWidth {
		diags = append(diags, parse.Diagnostic{
			Pos: rollStart, Msg: "本卷缺少“宽度”声明，无法按成品宽度复核",
		})
	}
	return diags
}
