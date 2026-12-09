package sjson

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
)

// collectedEvent 用可比较的结构记录事件，便于断言。
type collectedEvent struct {
	kind  EventKind
	path  string
	key   string
	index int
	delta string
	value string
	raw   string
}

func collect(cfg *Config) (*Stream, *[]collectedEvent) {
	s := New(cfg)
	var evs []collectedEvent
	s.OnEvent(func(e Event) {
		evs = append(evs, collectedEvent{
			kind: e.Kind, path: e.Path, key: e.Key, index: e.Index,
			delta: e.Delta, value: e.Value, raw: string(e.Raw),
		})
	})
	return s, &evs
}

func feedAll(t *testing.T, s *Stream, doc string, chunks ...int) {
	t.Helper()
	data := []byte(doc)
	if len(chunks) == 0 {
		if _, err := s.Write(data); err != nil {
			t.Fatalf("write error: %v", err)
		}
		if err := s.Close(); err != nil {
			t.Fatalf("close error: %v", err)
		}
		return
	}
	pos := 0
	for _, n := range chunks {
		end := pos + n
		if end > len(data) {
			end = len(data)
		}
		if _, err := s.Write(data[pos:end]); err != nil {
			t.Fatalf("write error at %d: %v", pos, err)
		}
		pos = end
	}
	if pos < len(data) {
		if _, err := s.Write(data[pos:]); err != nil {
			t.Fatalf("tail write error: %v", err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatalf("close error: %v", err)
	}
}

func TestBasicScalarAndStringEvents(t *testing.T) {
	doc := `{"name":"alice","age":30,"ok":true,"x":null}`
	s, evs := collect(nil)
	feedAll(t, s, doc)

	var endValue, deltas string
	var scalars []collectedEvent
	for _, e := range *evs {
		switch e.kind {
		case EventStringDelta:
			if e.path != `$["name"]` {
				t.Fatalf("unexpected delta path %q", e.path)
			}
			deltas += e.delta
		case EventStringEnd:
			endValue = e.value
		case EventScalar:
			scalars = append(scalars, e)
		}
	}
	if deltas != "alice" {
		t.Fatalf("deltas = %q, want alice", deltas)
	}
	if endValue != "alice" {
		t.Fatalf("string end value = %q", endValue)
	}
	wantScalars := map[string]string{
		`$["age"]`: "30",
		`$["ok"]`:  "true",
		`$["x"]`:   "null",
	}
	if len(scalars) != len(wantScalars) {
		t.Fatalf("got %d scalars, want %d: %+v", len(scalars), len(wantScalars), scalars)
	}
	for _, e := range scalars {
		if wantScalars[e.path] != e.raw {
			t.Fatalf("scalar at %s = %q, want %q", e.path, e.raw, wantScalars[e.path])
		}
	}
}

func TestArrayElementEvents(t *testing.T) {
	doc := `{"items":[1,2,"three",{"k":"v"},[4,5]]}`
	s, evs := collect(nil)
	feedAll(t, s, doc)

	// 外层 items 数组的 5 个元素（含嵌套数组整体作为一个元素）。
	wantOuter := map[string]string{
		`$["items"][0]`: "1",
		`$["items"][1]`: "2",
		`$["items"][2]`: `"three"`,
		`$["items"][3]`: `{"k":"v"}`,
		`$["items"][4]`: `[4,5]`,
	}
	gotOuter := map[string]string{}
	for _, e := range *evs {
		if e.kind == EventArrayElem {
			gotOuter[e.path] = e.raw
		}
	}
	for path, raw := range wantOuter {
		if gotOuter[path] != raw {
			t.Fatalf("outer elem %s = %q, want %q (all=%v)", path, gotOuter[path], raw, gotOuter)
		}
	}

	// 嵌套数组内层元素也应逐条吐出（共 7 条元素事件：5 外层 + 2 内层）。
	doc2 := `[[10,20],[30]]`
	s2, evs2 := collect(nil)
	feedAll(t, s2, doc2)
	var inner []string
	for _, e := range *evs2 {
		if e.kind == EventArrayElem {
			inner = append(inner, e.path+"="+e.raw)
		}
	}
	wantInner := []string{
		`$[0][0]=10`, `$[0][1]=20`, `$[0]=[10,20]`,
		`$[1][0]=30`, `$[1]=[30]`,
	}
	if fmt.Sprint(inner) != fmt.Sprint(wantInner) {
		t.Fatalf("nested elems = %v, want %v", inner, wantInner)
	}
}

func TestSubscriptionFiltering(t *testing.T) {
	doc := `{"a":{"name":"x"},"b":{"name":"y"},"names":["p","q"]}`
	s := New(nil)
	var gotA, gotNames []string
	s.Subscribe(MustCompilePattern(`$.a.name`), 0, func(e Event) {
		gotA = append(gotA, e.Kind.String()+":"+e.Value+e.Delta)
	})
	s.Subscribe(MustCompilePattern(`$.names[*]`), EventArrayElem, func(e Event) {
		gotNames = append(gotNames, string(e.Raw))
	})
	feedAll(t, s, doc)

	joined := strings.Join(gotA, "|")
	if !strings.Contains(joined, "x") {
		t.Fatalf("a.name subscription got %v", gotA)
	}
	for _, v := range []string{`"p"`, `"q"`} {
		found := false
		for _, g := range gotNames {
			if g == v {
				found = true
			}
		}
		if !found {
			t.Fatalf("names subscription missing %s, got %v", v, gotNames)
		}
	}
}

func TestWildcardAndRecursivePatterns(t *testing.T) {
	doc := `{"users":[{"name":"a"},{"name":"b"}],"meta":{"name":"c"}}`
	cases := []struct {
		pat      string
		wantHits int // 命中的 StringEnd 数量
	}{
		{`$.users[*].name`, 2},
		{`$..name`, 3},
		{`$["users"][*]["name"]`, 2},
		{`$.users[1].name`, 1},
	}
	for _, c := range cases {
		s := New(nil)
		hits := 0
		s.Subscribe(MustCompilePattern(c.pat), EventStringEnd, func(e Event) {
			hits++
		})
		feedAll(t, s, doc)
		if hits != c.wantHits {
			t.Fatalf("pattern %s hits=%d, want %d", c.pat, hits, c.wantHits)
		}
	}
}

func TestSnapshotValidity(t *testing.T) {
	doc := `{"a":[1,2,{"b":"c"}],"s":"hello","n":42}`
	s := New(nil)

	// 在每个字节位置截断，快照都必须是 encoding/json 可解析的合法 JSON。
	data := []byte(doc)
	for cut := 0; cut <= len(data); cut++ {
		s.Reset()
		if _, err := s.Write(data[:cut]); err != nil && !errors.Is(err, &SyntaxError{}) {
			t.Fatalf("cut %d: unexpected error %v", cut, err)
		}
		snap := s.Snapshot()
		var v any
		if err := json.Unmarshal(snap.JSON, &v); err != nil {
			t.Fatalf("cut %d: invalid snapshot %s: %v", cut, snap.JSON, err)
		}
	}

	// 完整结束后快照应与原文档语义一致。
	s.Reset()
	feedAll(t, s, doc)
	snap := s.Snapshot()
	if !snap.Complete {
		t.Fatal("snapshot should be complete after Close")
	}
	var got, want any
	if err := json.Unmarshal(snap.JSON, &got); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(doc), &want); err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("snapshot %v != doc %v", got, want)
	}
}

func TestTruncatedStreamPartialView(t *testing.T) {
	// 中断在未闭合字符串、未闭合容器、未完成数字等位置。
	cases := []string{
		`{"a":"abc`,
		`{"a":[1,2,3`,
		`{"a":12`,
		`{"a":"x","b":`,
		`[1,2,`,
		`{"a":{"b":[`,
	}
	for _, doc := range cases {
		s := New(nil)
		if _, err := s.Write([]byte(doc)); err != nil && !errors.Is(err, &SyntaxError{}) {
			t.Fatalf("doc %q: unexpected write err %v", doc, err)
		}
		err := s.Close()
		if err == nil {
			t.Fatalf("doc %q: expected error on close", doc)
		}
		var se *SyntaxError
		if !errors.As(err, &se) {
			t.Fatalf("doc %q: want *SyntaxError, got %T", doc, err)
		}
		snap := s.Snapshot()
		var v any
		if err := json.Unmarshal(snap.JSON, &v); err != nil {
			t.Fatalf("doc %q: invalid partial snapshot %s: %v", doc, snap.JSON, err)
		}
	}
}

func TestSyntaxErrorOffset(t *testing.T) {
	cases := []struct {
		doc     string
		wantOff int64
	}{
		{`{"a": }`, 6},       // '}' 位置期待值
		{`[1,2,]`, 5},        // 尾随逗号后遇到 ']'
		{`{"a":1 "b":2}`, 7}, // 缺逗号
		{`01`, 1},            // 前导零
		{`{"a":"x\x"}`, 8},   // 非法转义
	}
	for _, c := range cases {
		s := New(nil)
		_, werr := s.Write([]byte(c.doc))
		err := werr
		if err == nil {
			err = s.Close()
		}
		if err == nil {
			t.Fatalf("doc %q: expected error", c.doc)
		}
		var se *SyntaxError
		if !errors.As(err, &se) {
			t.Fatalf("doc %q: got %T", c.doc, err)
		}
		if c.wantOff >= 0 && se.Offset != c.wantOff {
			t.Fatalf("doc %q: offset=%d, want %d (%s)", c.doc, se.Offset, c.wantOff, se.Reason)
		}
		// 污染态：后续 Write 持续返回同一错误，且不会 panic。
		_, err2 := s.Write([]byte(`{}`))
		if !errors.Is(err2, se) {
			t.Fatalf("doc %q: polluted stream should repeat error", c.doc)
		}
	}
}
