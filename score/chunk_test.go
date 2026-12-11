package score

import (
	"reflect"
	"testing"
)

// 覆盖：引号歌词（含空格、'引号'、|、假指令、转义）、延音跨小节/跨行、
// 拍号变更、分数/小数拍、错误与恢复。同一作品任意分段结果必须一致。
const chunkWork = `@score "夜航"
@instrument V "人声"
@instrument S "弦乐"
@instrument D "鼓"

@section 1 "呈示部"
@timesig 4/4
@keysig C
V | c4@4~ "sol '你好' 歌词 有空格" | ~ | c4@2 c4@2~ |
S | g3@4 | e3@1/2 e3@1/2 e3@1/2 e3@1/2 e3@1/2 e3@1/2 e3@1/2 e3@1/2 | g3@4 |
D | x@1 x@1 x@1 x@1 | x@0.5 x@0.5 x@0.5 x@0.5 x@0.5 x@0.5 x@0.5 x@0.5 | x@4 |
V | c4@4 "竖线 | 和 \"@section 9 \"假\"\" 都在歌词里" |
@timesig 6/8
S | e3@3 e3@3 |
D | x@2 x@2 x@2 |
@endsection

@section 2 "展开部"
@keysig G
V | c4@2 c4@2 c4@2 |
S | b3@6 |
D | x@1.5 x@1.5 x@1.5 x@1.5 |
S | b3@2 |
X | c4@6 |
D | x@3 x@3
@endsection

@section 3 "缺调号段"
V | c4@6 |
@endsection

@section 4 "终段"
@keysig C
V | c4@6 |
S | g3@6 |
D | x@6 |
@endsection
`

func parseWithChunkSize(input string, size int) (*Session, *Recorder) {
	rec := &Recorder{}
	sess := New(rec)
	p := sess.NewParser()
	b := []byte(input)
	for i := 0; i < len(b); i += size {
		end := i + size
		if end > len(b) {
			end = len(b)
		}
		p.Feed(b[i:end])
	}
	p.Close()
	return sess, rec
}

func TestChunkInvariance(t *testing.T) {
	sizes := []int{1, 2, 3, 5, 7, 13, 64, 1024, len(chunkWork)}
	refSess, refRec := parseWithChunkSize(chunkWork, len(chunkWork))
	if refSess.NumErrors() == 0 {
		t.Fatal("test input should contain recoverable errors")
	}
	for _, size := range sizes {
		sess, rec := parseWithChunkSize(chunkWork, size)
		if !reflect.DeepEqual(rec.Events, refRec.Events) {
			t.Fatalf("chunk size %d: events differ", size)
		}
		if !reflect.DeepEqual(sess.Errors(), refSess.Errors()) {
			t.Fatalf("chunk size %d: errors differ\ngot  %v\nwant %v", size, sess.Errors(), refSess.Errors())
		}
		if !reflect.DeepEqual(sess.OpenSustains(), refSess.OpenSustains()) {
			t.Fatalf("chunk size %d: sustains differ", size)
		}
	}
	// 错误种类齐全：缺调号、拍数不符、未知乐器、未闭合小节
	kinds := map[ErrKind]bool{}
	for _, e := range refSess.Errors() {
		kinds[e.Kind] = true
	}
	for _, k := range []ErrKind{ErrMissingKeySig, ErrMeasureBeats, ErrUnknownInstrument, ErrUnclosedMeasure} {
		if !kinds[k] {
			t.Fatalf("expected error kind %v in %v", k, refSess.Errors())
		}
	}
	// 延音在结束时都已闭合
	if len(refSess.OpenSustains()) != 0 {
		t.Fatalf("open sustains: %+v", refSess.OpenSustains())
	}
}
