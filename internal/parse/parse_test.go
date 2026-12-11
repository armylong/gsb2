package parse_test

import (
	"bytes"
	"strings"
	"testing"

	"colcheck/internal/parse"
	"colcheck/internal/stream"
)

type recordingHandler struct {
	rows    int
	begins  int
	ends    int
	rolls   int
	errors  []parse.Diagnostic
	lastEnd struct {
		endID, beginID, subRows, total int64
	}
}

func (h *recordingHandler) BeginRoll(int, parse.Pos)                      { h.rolls++ }
func (h *recordingHandler) Width(int64, parse.Pos)                        {}
func (h *recordingHandler) Color(string, string, parse.Pos)               {}
func (h *recordingHandler) Note(string, parse.Pos)                        {}
func (h *recordingHandler) Row(int64, string, []parse.Segment, parse.Pos) { h.rows++ }
func (h *recordingHandler) Begin(int64, parse.Kind, int64, parse.Pos)     { h.begins++ }
func (h *recordingHandler) End(e, b, s, total int64, _ parse.Kind, _ int64, _ parse.Pos) {
	h.ends++
	h.lastEnd.endID, h.lastEnd.beginID, h.lastEnd.subRows, h.lastEnd.total = e, b, s, total
}
func (h *recordingHandler) EndRoll(parse.Pos, bool) {}
func (h *recordingHandler) Error(d parse.Diagnostic) {
	h.errors = append(h.errors, d)
}

func parseWith(t *testing.T, input string, chunk int) *recordingHandler {
	t.Helper()
	h := &recordingHandler{}
	p := parse.NewParser(stream.NewReader(bytes.NewReader([]byte(input)), chunk), h, 200)
	if err := p.Run(); err != nil {
		t.Fatalf("Run: %v", err)
	}
	return h
}

func TestNestedRepeatCounts(t *testing.T) {
	in := "卷 1\n宽度 10\n色名 A 甲\n重复 2\n换边重织 3\n色段 左 A:5\n色段 右 A:5\n结束\n结束\n卷尾\n"
	h := parseWith(t, in, 2)
	if h.rows != 2 || h.begins != 2 || h.ends != 2 {
		t.Fatalf("事件计数错误: rows=%d begins=%d ends=%d", h.rows, h.begins, h.ends)
	}
	// 外层 重复2 的 End：体内一次展开 = 换边组总行数 3*2=6，总 12。
	if h.lastEnd.subRows != 6 || h.lastEnd.total != 12 {
		t.Fatalf("外层块行数错误: %+v", h.lastEnd)
	}
	if h.lastEnd.beginID != 0 || h.lastEnd.endID != 5 {
		t.Fatalf("块首尾 ID 错误: %+v", h.lastEnd)
	}
}

func TestNoteKeywordsAreNotCommands(t *testing.T) {
	in := "卷 1\n宽度 1\n色名 A 甲\n说明 结束 色段 卷尾 都是说明文字\n色段 左 A:1\n卷尾\n"
	for _, chunk := range []int{1, 5, 100} {
		h := parseWith(t, in, chunk)
		if len(h.errors) != 0 {
			t.Fatalf("chunk=%d 说明被误判: %+v", chunk, h.errors)
		}
		if h.rows != 1 {
			t.Fatalf("chunk=%d 织行计数 %d", chunk, h.rows)
		}
	}
}

func TestTruncatedRollAndRecovery(t *testing.T) {
	in := "卷 1\n宽度 5\n色名 A 甲\n换边重织 2\n色段 左 A:5\n"
	h := parseWith(t, in, 3)
	if len(h.errors) == 0 || !strings.Contains(h.errors[0].Msg, "缺少 结束") {
		t.Fatalf("截断卷应报未闭合块: %+v", h.errors)
	}
	if h.errors[0].Pos.Roll != 1 {
		t.Fatalf("诊断必须带卷号: %+v", h.errors[0].Pos)
	}
}

func TestErrorsDoNotStopLaterRolls(t *testing.T) {
	// 卷1 用解析期错误（未知指令、错误方向），卷2 仍须完整解析。
	in := "卷 1\n宽度 5\n色名 A 甲\n色段 上 A:5\n乱讲\n卷尾\n卷 2\n宽度 5\n色名 A 乙\n色段 左 A:5\n卷尾\n"
	h := parseWith(t, in, 4)
	if h.rolls != 2 {
		t.Fatalf("两卷都应被解析，实际 %d", h.rolls)
	}
	if len(h.errors) < 2 {
		t.Fatalf("卷1 应有两条解析期诊断: %+v", h.errors)
	}
	if h.rows != 1 {
		t.Fatalf("卷2 应在卷1 出错后继续解析，rows=%d", h.rows)
	}
}

func TestBadDirectiveAndDirection(t *testing.T) {
	in := "卷 1\n宽度 5\n色名 A 甲\n色段 上 A:5\n乱讲\n色段 左 A:5\n卷尾\n"
	h := parseWith(t, in, 10)
	if len(h.errors) < 2 {
		t.Fatalf("方向错误和未知指令都应诊断: %+v", h.errors)
	}
}
