package score

import (
	"strings"
	"testing"
)

func parseAll(input string) (*Session, *Recorder) {
	rec := &Recorder{}
	sess := New(rec)
	p := sess.NewParser()
	p.Feed([]byte(input))
	p.Close()
	return sess, rec
}

func TestBasicScore(t *testing.T) {
	input := `@score "夜航"
@instrument V "人声"
@instrument S "弦乐"
@instrument D "鼓"
@section 1 "呈示部"
@timesig 4/4
@keysig C
V | c4@4 |
S | g3@4 |
D | x@1 x@1 x@1 x@1 |
@endsection
`
	sess, rec := parseAll(input)
	if sess.NumErrors() != 0 {
		t.Fatalf("unexpected errors: %v", sess.Errors())
	}
	// 乐器、段开始、拍号、调号、3 个音符事件、段结束
	wantKinds := []EventKind{
		EvInstrument, EvInstrument, EvInstrument,
		EvSectionStart, EvTimeSig, EvKeySig,
		EvNote, EvNote, EvNote, EvNote, EvNote, EvNote,
		EvSectionEnd,
	}
	if len(rec.Events) != len(wantKinds) {
		t.Fatalf("got %d events, want %d", len(rec.Events), len(wantKinds))
	}
	for i, k := range wantKinds {
		if rec.Events[i].Kind != k {
			t.Fatalf("event %d: got %v, want %v", i, rec.Events[i].Kind, k)
		}
	}
	// 同一时刻多乐器出音：都落在 (section 0, measure 0)
	for _, e := range rec.ByKind(EvNote) {
		if e.Section != 0 || e.Measure != 0 {
			t.Fatalf("note at wrong coord: %+v", e)
		}
	}
	// 鼓的 4 下各 1 拍，且原始位置指向输入中的 x@1
	drums := 0
	for _, e := range rec.Events {
		if e.Kind == EvNote && e.Instrument == 2 {
			drums++
			if e.Beats != Frac(1, 1) {
				t.Fatalf("drum beat = %v", e.Beats)
			}
			if input[e.Offset:e.Offset+int64(e.Length)] != "x@1" {
				t.Fatalf("raw span mismatch: %q", input[e.Offset:e.Offset+int64(e.Length)])
			}
		}
	}
	if drums != 4 {
		t.Fatalf("drums = %d", drums)
	}
	// 人声事件的原始位置指向 c4@4
	v := rec.ByKind(EvNote)[0]
	if input[v.Offset:v.Offset+int64(v.Length)] != "c4@4" {
		t.Fatalf("vocal raw span: %q", input[v.Offset:v.Offset+int64(v.Length)])
	}
	if v.Pitch != "c4" || v.Instrument != 0 {
		t.Fatalf("vocal event: %+v", v)
	}
}

func TestAnnotationQuoting(t *testing.T) {
	input := `@instrument V "人声"
@section 1 "段落标题"
@keysig C
V | c4@4 "手写 说明 有空格 和 '歌词' 引号" |
V | c4@4 "竖线 | 和假指令 @section 9 \"假\" 都在歌词里" |
V | c4@4 "转义 \"引号\" 也行" |
@endsection
`
	sess, rec := parseAll(input)
	if sess.NumErrors() != 0 {
		t.Fatalf("unexpected errors: %v", sess.Errors())
	}
	notes := rec.ByKind(EvNote)
	if len(notes) != 3 {
		t.Fatalf("notes = %d", len(notes))
	}
	if got := notes[0].Text; got != `手写 说明 有空格 和 '歌词' 引号` {
		t.Fatalf("annotation 0 = %q", got)
	}
	// 歌词里的 @section 9 "假" 绝不能被当成段落标记：段落数仍为 1
	if got := notes[1].Text; got != `竖线 | 和假指令 @section 9 "假" 都在歌词里` {
		t.Fatalf("annotation 1 = %q", got)
	}
	if len(sess.sections) != 1 {
		t.Fatalf("sections = %d, lyric was mistaken for a section marker", len(sess.sections))
	}
	if got := notes[2].Text; got != `转义 "引号" 也行` {
		t.Fatalf("annotation 2 = %q", got)
	}
	// 附注位置指向原文（含引号）
	a := notes[0]
	if !strings.HasPrefix(input[a.TextOffset:], `"手写`) {
		t.Fatalf("annotation offset wrong: %q", input[a.TextOffset:a.TextOffset+10])
	}
}

func TestTiesAndSustains(t *testing.T) {
	input := `@instrument V "人声"
@section 1 "s"
@keysig C
V | c4@4~ | ~ | c4@2 c4@2~ |
V | c4@4 |
@endsection
`
	sess, rec := parseAll(input)
	if sess.NumErrors() != 0 {
		t.Fatalf("unexpected errors: %v", sess.Errors())
	}
	if len(sess.OpenSustains()) != 0 {
		t.Fatalf("sustains still open: %+v", sess.OpenSustains())
	}
	var kinds []EventKind
	for _, e := range rec.Events {
		kinds = append(kinds, e.Kind)
	}
	notes := rec.ByKind(EvNote)
	if len(notes) != 4 {
		t.Fatalf("notes = %d", len(notes))
	}
	if !notes[0].TieOpen || notes[0].TieStop {
		t.Fatalf("note0 tie flags: %+v", notes[0])
	}
	if !notes[1].TieStop || notes[1].TieOpen {
		t.Fatalf("note1 tie flags: %+v", notes[1])
	}
	if !notes[2].TieOpen || !notes[3].TieStop {
		t.Fatalf("cross-line tie flags wrong")
	}
	sus := rec.ByKind(EvSustain)
	if len(sus) != 1 || sus[0].Measure != 1 {
		t.Fatalf("sustains: %+v", sus)
	}
	// 延音总确认拍数：4（本小节）+ 4（延续小节）= 8
	if sus[0].Beats != Frac(8, 1) {
		t.Fatalf("sustain confirmed beats = %v", sus[0].Beats)
	}
}

func TestFractionBeats(t *testing.T) {
	input := `@instrument S "弦乐"
@section 1 "s"
@timesig 4/4
@keysig G
S | e3@1/2 e3@1/2 e3@0.5 e3@0.5 e3@2 |
@timesig 6/8
S | e3@1.5 e3@1.5 e3@1.5 e3@1.5 |
@endsection
`
	sess, rec := parseAll(input)
	if sess.NumErrors() != 0 {
		t.Fatalf("unexpected errors: %v", sess.Errors())
	}
	notes := rec.ByKind(EvNote)
	if notes[0].Beats != Frac(1, 2) || notes[2].Beats != Frac(1, 2) {
		t.Fatalf("fraction beats wrong: %v %v", notes[0].Beats, notes[2].Beats)
	}
	if notes[5].Beats != Frac(3, 2) {
		t.Fatalf("decimal beats = %v", notes[5].Beats)
	}
}

func TestErrorsAndResync(t *testing.T) {
	input := `@instrument V "人声"
@instrument S "弦乐"
@section 1 "缺调号"
V | c4@4 |
@endsection
@section 2 "拍数错"
@keysig C
S | g3@2 |
S | g3@4 |
@endsection
@section 3 "引号坏"
@keysig C
V | c4@4 "没闭合 |
V | c4@4 |
@endsection
@section 4 "正常"
@keysig C
V | c4@4 |
@endsection
`
	sess, rec := parseAll(input)
	if sess.NumErrors() != 3 {
		t.Fatalf("errors = %d: %v", sess.NumErrors(), sess.Errors())
	}
	first, _ := sess.FirstError()
	if first.Kind != ErrMissingKeySig {
		t.Fatalf("first error = %v", first.Kind)
	}
	if sess.Errors()[1].Kind != ErrMeasureBeats {
		t.Fatalf("second error = %v", sess.Errors()[1].Kind)
	}
	if sess.Errors()[2].Kind != ErrUnterminatedString {
		t.Fatalf("third error = %v", sess.Errors()[2].Kind)
	}
	// 已确认的节奏留住：段2 第二行、段3 第二行、段4 都正常确认
	notes := rec.ByKind(EvNote)
	if len(notes) != 3 {
		t.Fatalf("confirmed notes = %d: %+v", len(notes), notes)
	}
	// 段4 独立继续：section 3（0起）的小节 0 被确认
	last := notes[2]
	if last.Section != 3 || last.Measure != 0 {
		t.Fatalf("section 4 did not continue independently: %+v", last)
	}
	// 错误范围指向原文
	if !strings.HasPrefix(input[first.Offset:], "V |") {
		t.Fatalf("first error range: %q", input[first.Offset:first.Offset+8])
	}
}

func TestUnclosedMeasureAndDanglingTie(t *testing.T) {
	input := `@instrument V "人声"
@section 1 "s"
@keysig C
V | c4@4 | c4@4
V | c4@2~ c4@2 |
@endsection
`
	sess, _ := parseAll(input)
	if sess.NumErrors() != 2 {
		t.Fatalf("errors = %d: %v", sess.NumErrors(), sess.Errors())
	}
	if sess.Errors()[0].Kind != ErrUnclosedMeasure {
		t.Fatalf("err0 = %v", sess.Errors()[0].Kind)
	}
	if sess.Errors()[1].Kind != ErrDanglingTie {
		t.Fatalf("err1 = %v", sess.Errors()[1].Kind)
	}
}

func TestParseHelpers(t *testing.T) {
	if f, ok := parseBeats("3/2"); !ok || f != Frac(3, 2) {
		t.Fatal("3/2")
	}
	if f, ok := parseBeats("1.25"); !ok || f != Frac(5, 4) {
		t.Fatal("1.25")
	}
	if _, ok := parseBeats("0"); ok {
		t.Fatal("0 should fail")
	}
	if _, ok := parseBeats("1/0"); ok {
		t.Fatal("1/0 should fail")
	}
	p, b, tie, rest, ok := parseNote("f#3@2~")
	if !ok || p != "f#3" || b != Frac(2, 1) || !tie || rest {
		t.Fatal("f#3@2~")
	}
	if _, _, _, _, ok := parseNote("h4@1"); ok {
		t.Fatal("h4 should fail")
	}
}
