package score

import (
	"testing"
)

const mainTake = `@instrument V "人声"
@instrument D "鼓"
@section 1 "A"
@timesig 4/4
@keysig C
V | c4@4 | c4@4 |
@endsection
@section 2 "B"
@keysig G
V | d4@4 |
@endsection
`

// 迟到声部只补齐未确认段，且不能改动已确认的拍号/小节。
func TestLateFeed(t *testing.T) {
	rec := &Recorder{}
	sess := New(rec)
	p := sess.NewParser()
	p.Feed([]byte(mainTake))
	p.Close()
	if sess.NumErrors() != 0 {
		t.Fatalf("main feed errors: %v", sess.Errors())
	}
	mainEvents := len(rec.Events)

	// 鼓的转写晚到：补齐两段
	late, ok := sess.NewLateParser("D")
	if !ok {
		t.Fatal("late parser")
	}
	late.Feed([]byte(`@section 1 "A"
D | x@4 | x@4 |
@endsection
@section 2 "B"
D | x@1 x@1 x@1 x@1 |
@endsection
`))
	late.Close()
	if sess.NumErrors() != 0 {
		t.Fatalf("late fill errors: %v", sess.Errors())
	}
	added := rec.Events[mainEvents:]
	if len(added) != 6 {
		t.Fatalf("added %d events", len(added))
	}
	for _, e := range added {
		if e.Instrument != 1 || e.Feed != 1 {
			t.Fatalf("late event attribution: %+v", e)
		}
	}
	// 迟到事件能对到段和小节
	if added[0].Section != 0 || added[0].Measure != 0 || added[5].Section != 1 || added[5].Measure != 0 {
		t.Fatalf("late coords wrong: %+v", added)
	}
	if sess.ConfirmedThrough(0, 1) != 2 || sess.ConfirmedThrough(1, 1) != 1 {
		t.Fatalf("confirmation watermarks wrong")
	}

	// 又一次迟到数据试图改动已确认内容（包括拍号）：全部拒绝
	before := len(rec.Events)
	late2, _ := sess.NewLateParser("D")
	late2.Feed([]byte(`@section 1 "A"
@timesig 3/4
D | x@3 |
D | x@4 | x@4 |
@endsection
`))
	late2.Close()
	if len(rec.Events) != before {
		t.Fatalf("confirmed data was modified by late feed")
	}
	if sess.NumErrors() == 0 {
		t.Fatal("expected conflicts to be reported")
	}
	conflicts := 0
	for _, e := range sess.Errors() {
		if e.Kind == ErrConflict {
			conflicts++
		}
	}
	if conflicts < 3 { // 拍号 1 次 + 至少 2 个小节
		t.Fatalf("conflicts = %d, errors: %v", conflicts, sess.Errors())
	}
	// 已确认拍号没变：事件流里仍只有 4/4
	for _, e := range rec.ByKind(EvTimeSig) {
		if e.Num != 4 || e.Den != 4 {
			t.Fatalf("confirmed time signature changed: %+v", e)
		}
	}
}

// 预览：边接边读，只能读到已确认小节；跨小节的音显示确认到哪。
func TestPreviewWhileStreaming(t *testing.T) {
	rec := &Recorder{}
	sess := New(rec)
	p := sess.NewParser()
	p.Feed([]byte(`@instrument V "人声"
@section 1 "s"
@keysig C
V | c4@4 | c4@2~ c4@2 |
`))
	// 第一行结束：2 个小节已确认，c4 延音开着，确认到 2 拍
	notes := rec.ByKind(EvNote)
	if len(notes) != 3 {
		t.Fatalf("confirmed notes mid-stream = %d", len(notes))
	}
	sus := sess.OpenSustains()
	if len(sus) != 1 {
		t.Fatalf("open sustains: %+v", sus)
	}
	if sus[0].Pitch != "c4" || sus[0].ConfirmedBeats != Frac(2, 1) || sus[0].Measure != 1 {
		t.Fatalf("sustain progress: %+v", sus[0])
	}
	// 继续喂：整小节延续 + 收尾
	p.Feed([]byte(`V | ~ |
V | c4@4 |
@endsection
`))
	p.Close()
	if len(sess.OpenSustains()) != 0 {
		t.Fatalf("sustains still open: %+v", sess.OpenSustains())
	}
	s := rec.ByKind(EvSustain)
	if len(s) != 1 || s[0].Beats != Frac(6, 1) { // 2 + 4
		t.Fatalf("sustain event: %+v", s)
	}
	if sess.NumErrors() != 0 {
		t.Fatalf("errors: %v", sess.Errors())
	}
}

// 同一时刻多乐器：事件按输入顺序到达，但都能对回 (段, 小节)。
func TestSimultaneousInstruments(t *testing.T) {
	rec := &Recorder{}
	sess := New(rec)
	p := sess.NewParser()
	p.Feed([]byte(`@instrument V "人声"
@instrument S "弦乐"
@instrument D "鼓"
@section 1 "s"
@keysig C
V | c4@4 | c4@4 |
S | g3@4 | g3@4 |
D | x@4 | x@4 |
@endsection
`))
	p.Close()
	if sess.NumErrors() != 0 {
		t.Fatalf("errors: %v", sess.Errors())
	}
	byMeasure := map[[2]int][]int{} // (section,measure) -> instruments
	for _, e := range rec.ByKind(EvNote) {
		byMeasure[[2]int{e.Section, e.Measure}] = append(byMeasure[[2]int{e.Section, e.Measure}], e.Instrument)
	}
	for m := 0; m < 2; m++ {
		got := byMeasure[[2]int{0, m}]
		if len(got) != 3 {
			t.Fatalf("measure %d has instruments %v", m, got)
		}
	}
}
