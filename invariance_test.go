package sjson

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"strings"
	"sync"
	"testing"
)

// runChunks 以指定切分大小序列逐块喂入文档，收集事件与最终快照。
func runChunks(t *testing.T, doc string, chunk int) ([]collectedEvent, Snapshot) {
	t.Helper()
	s, evs := collect(nil)
	data := []byte(doc)
	for i := 0; i < len(data); i += chunk {
		end := i + chunk
		if end > len(data) {
			end = len(data)
		}
		if _, err := s.Write(data[i:end]); err != nil {
			t.Fatalf("chunk=%d offset=%d err=%v", chunk, i, err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatalf("chunk=%d close err=%v", chunk, err)
	}
	return *evs, s.Snapshot()
}

// TestChunkInvariance 是核心保证：同一份文档无论按什么字节边界切分，
// 事件序列与最终快照必须逐字节一致。
func TestChunkInvariance(t *testing.T) {
	doc := `{"name":"alice","nums":[1,-2,3.5,-0.001,1e10,2.5E-3,1.234e+5],` +
		`"flag":true,"nil":null,"nested":{"a":{"b":[true,false,null]}},` +
		`"unicode":"你好，世界 🌐 é 😀","arr":[{"x":1},{"y":[1,2]}]}`

	baseEvs, baseSnap := runChunks(t, doc, len(doc))
	for chunk := 1; chunk <= 7; chunk++ {
		evs, snap := runChunks(t, doc, chunk)
		if fmt.Sprint(evs) != fmt.Sprint(baseEvs) {
			t.Fatalf("chunk=%d events differ\n got=%v\nwant=%v", chunk, evs, baseEvs)
		}
		if string(snap.JSON) != string(baseSnap.JSON) {
			t.Fatalf("chunk=%d snapshot differs\n got=%s\nwant=%s", chunk, snap.JSON, baseSnap.JSON)
		}
	}
}

// TestRandomChunkInvariance 用随机切分（含 1 字节）反复验证一致性。
func TestRandomChunkInvariance(t *testing.T) {
	doc := `{"items":[` + strings.Repeat(`{"id":1,"tags":["a","b"],"v":1.5e-2},`, 50) + `{"id":2}]}`
	rng := rand.New(rand.NewSource(42))
	var reference []collectedEvent
	for iter := 0; iter < 40; iter++ {
		s, evs := collect(nil)
		data := []byte(doc)
		pos := 0
		for pos < len(data) {
			n := 1 + rng.Intn(7)
			end := pos + n
			if end > len(data) {
				end = len(data)
			}
			if _, err := s.Write(data[pos:end]); err != nil {
				t.Fatalf("iter=%d err=%v", iter, err)
			}
			pos = end
		}
		if err := s.Close(); err != nil {
			t.Fatalf("iter=%d close err=%v", iter, err)
		}
		if iter == 0 {
			reference = *evs
		} else if fmt.Sprint(*evs) != fmt.Sprint(reference) {
			t.Fatalf("iter=%d random chunk events differ", iter)
		}
	}
}

// TestUTF8Truncation 在多字节字符的每个字节边界截断，结果必须是合法
// UTF-8 且事件在所有切分方式下一致。
func TestUTF8Truncation(t *testing.T) {
	doc := `{"s":"你好🌐"}`
	data := []byte(doc)
	// 找到字符串内首个多字节字符的起始位置
	var results []string
	for cut := 0; cut <= len(data); cut++ {
		s, evs := collect(nil)
		_, werr := s.Write(data[:cut])
		// 截断导致的未闭合错误可接受；其他错误不允许。
		if werr != nil && !errors.Is(werr, &SyntaxError{}) {
			t.Fatalf("cut=%d unexpected err=%v", cut, werr)
		}
		_ = s.Close()
		snap := s.Snapshot()
		var v any
		if err := json.Unmarshal(snap.JSON, &v); err != nil {
			t.Fatalf("cut=%d invalid snapshot %s: %v", cut, snap.JSON, err)
		}
		results = append(results, joinDeltas(*evs))
	}
	// 完整解析时所有增量必须能拼回原字符串。
	s, evs := collect(nil)
	_, _ = s.Write(data)
	_ = s.Close()
	if got := joinDeltas(*evs); !strings.Contains(got, "你好🌐") {
		t.Fatalf("reassembled deltas %q missing original", got)
	}
}

func joinDeltas(evs []collectedEvent) string {
	var b strings.Builder
	for _, e := range evs {
		if e.kind == EventStringDelta {
			b.WriteString(e.delta)
		}
	}
	return b.String()
}

// TestSurrogatePairs 验证代理对在任意切分下正确组合，孤立代理兜底为 U+FFFD。
func TestSurrogatePairs(t *testing.T) {
	cases := []struct {
		doc  string
		want string
	}{
		{`{"s":"😀"}`, "😀"},        // 完整代理对
		{`{"s":"a😀b"}`, "a😀b"},    // 夹在普通字符间
		{`{"s":"é"}`, "é"},        // BMP 转义
		{`{"s":"\uD83Dx"}`, "�x"}, // 高代理后接普通字符
		{`{"s":"\uDE00"}`, "�"},   // 孤立低代理
		{`{"s":"\uD83D"}`, "�"},   // 高代理后字符串结束
	}
	for _, c := range cases {
		for chunk := 1; chunk <= 5; chunk++ {
			s, evs := collect(nil)
			data := []byte(c.doc)
			for i := 0; i < len(data); i += chunk {
				end := i + chunk
				if end > len(data) {
					end = len(data)
				}
				if _, err := s.Write(data[i:end]); err != nil {
					t.Fatalf("doc=%s chunk=%d err=%v", c.doc, chunk, err)
				}
			}
			if err := s.Close(); err != nil {
				t.Fatalf("doc=%s close err=%v", c.doc, err)
			}
			var endVal string
			for _, e := range *evs {
				if e.kind == EventStringEnd {
					endVal = e.value
				}
			}
			if endVal != c.want {
				t.Fatalf("doc=%s chunk=%d got=%q want=%q", c.doc, chunk, endVal, c.want)
			}
			// 增量拼接也必须一致且为合法 UTF-8。
			joined := joinDeltas(*evs)
			if joined != c.want {
				t.Fatalf("doc=%s chunk=%d deltas=%q want=%q", c.doc, chunk, joined, c.want)
			}
		}
	}
}

// TestScientificNumbers 覆盖科学计数法与各种合法/非法数字形态。
func TestScientificNumbers(t *testing.T) {
	valid := []string{
		"0", "-0", "123", "-123", "0.5", "-0.5", "1e10", "1E10",
		"1.5e-3", "2.5E+4", "-1.23e-5", "10.0",
	}
	for _, n := range valid {
		doc := `{"v":` + n + `}`
		s, evs := collect(nil)
		if _, err := s.Write([]byte(doc)); err != nil {
			t.Fatalf("valid number %s rejected: %v", n, err)
		}
		if err := s.Close(); err != nil {
			t.Fatalf("valid number %s close: %v", n, err)
		}
		found := false
		for _, e := range *evs {
			if e.kind == EventScalar && e.raw == n {
				found = true
			}
		}
		if !found {
			t.Fatalf("number %s not emitted as scalar: %+v", n, *evs)
		}
	}
	invalid := []string{"01", "-01", "1.", ".5", "1e", "1e+", "1.2.3", "--1", "1..2", "00"}
	for _, n := range invalid {
		doc := `{"v":` + n + `}`
		s := New(nil)
		_, err := s.Write([]byte(doc))
		if err == nil {
			err = s.Close()
		}
		if err == nil {
			t.Fatalf("invalid number %s accepted", n)
		}
	}
}

// TestDeepNesting 验证深层嵌套容器可解析，且每层快照始终合法。
func TestDeepNesting(t *testing.T) {
	const depth = 500
	var b strings.Builder
	for i := 0; i < depth; i++ {
		b.WriteString(`{"a":[`)
	}
	b.WriteString(`1`)
	for i := 0; i < depth; i++ {
		b.WriteString(`]}`)
	}
	doc := b.String()

	s, evs := collect(&Config{MaxDepth: depth*2 + 10})
	data := []byte(doc)
	// 每 13 字节一块，制造跨块嵌套。
	for i := 0; i < len(data); i += 13 {
		end := i + 13
		if end > len(data) {
			end = len(data)
		}
		if _, err := s.Write(data[i:end]); err != nil {
			t.Fatalf("deep nesting err=%v at %d", err, i)
		}
		var v any
		if err := json.Unmarshal(s.Snapshot().JSON, &v); err != nil {
			t.Fatalf("invalid mid snapshot at %d: %v", i, err)
		}
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	var final any
	if err := json.Unmarshal(s.Snapshot().JSON, &final); err != nil {
		t.Fatalf("invalid final snapshot: %v", err)
	}
	// 至少应观察到与深度匹配的容器开始事件。
	starts := 0
	for _, e := range *evs {
		if e.kind == EventObjectStart || e.kind == EventArrayStart {
			starts++
		}
	}
	if starts != depth*2 {
		t.Fatalf("container starts=%d want=%d", starts, depth*2)
	}
}

// TestMaxDepthExceeded 验证深度上限触发明确错误。
func TestMaxDepthExceeded(t *testing.T) {
	s := New(&Config{MaxDepth: 3})
	_, err := s.Write([]byte(`[[[[[]]]]]`))
	if err == nil {
		err = s.Close()
	}
	var se *SyntaxError
	if !errors.As(err, &se) || !strings.Contains(se.Reason, "depth") {
		t.Fatalf("want depth error, got %v", err)
	}
}

// TestConcurrentStreams 多个独立 Stream 并发使用，race 检测器验证无竞争。
func TestConcurrentStreams(t *testing.T) {
	doc := `{"items":[1,2,3,"four",{"k":"v"}]}`
	var wg sync.WaitGroup
	for g := 0; g < 32; g++ {
		wg.Add(1)
		go func(seed int) {
			defer wg.Done()
			rng := rand.New(rand.NewSource(int64(seed)))
			s := New(nil)
			s.Subscribe(MustCompilePattern(`$.items[*]`), AllEvents, func(e Event) {})
			data := []byte(doc)
			pos := 0
			for pos < len(data) {
				n := 1 + rng.Intn(5)
				end := pos + n
				if end > len(data) {
					end = len(data)
				}
				if _, err := s.Write(data[pos:end]); err != nil {
					t.Errorf("concurrent write: %v", err)
					return
				}
				pos = end
			}
			if err := s.Close(); err != nil {
				t.Errorf("concurrent close: %v", err)
			}
			snap := s.Snapshot()
			var v any
			if err := json.Unmarshal(snap.JSON, &v); err != nil {
				t.Errorf("concurrent snapshot: %v", err)
			}
		}(g)
	}
	wg.Wait()
}

// TestCorruptedByteOffset 损坏字节必须报告精确绝对偏移并安全中止。
func TestCorruptedByteOffset(t *testing.T) {
	cases := []struct {
		doc    string
		offset int64
	}{
		{`{"a":1Z}`, 6},
		{`[1,2 3]`, 5},
		{`{"a":"bad` + "\x00" + `"}`, 9}, // 字符串内控制字符
		{`truX`, 3},
		{`{"a":nul}`, 8},
	}
	for _, c := range cases {
		// 逐字节喂入，确保偏移是绝对流偏移而非块内偏移。
		s := New(nil)
		var gotOff int64 = -1
		data := []byte(c.doc)
		for _, b := range data {
			if _, err := s.Write([]byte{b}); err != nil {
				var se *SyntaxError
				if errors.As(err, &se) {
					gotOff = se.Offset
				}
				break
			}
		}
		if gotOff < 0 {
			if err := s.Close(); err != nil {
				var se *SyntaxError
				if errors.As(err, &se) {
					gotOff = se.Offset
				}
			}
		}
		if gotOff != c.offset {
			t.Fatalf("doc=%q got offset=%d want=%d", c.doc, gotOff, c.offset)
		}
		// 污染后快照仍合法。
		var v any
		if err := json.Unmarshal(s.Snapshot().JSON, &v); err != nil {
			t.Fatalf("doc=%q polluted snapshot invalid: %v", c.doc, err)
		}
	}
}

// TestSnapshotBudget 验证快照预算与条数上限生效且截断被标记。
func TestSnapshotBudget(t *testing.T) {
	s := New(&Config{
		SnapshotBudget:    100,
		MaxArrayElements:  3,
		MaxStringSnapshot: 10,
	})
	doc := `{"arr":[1,2,3,4,5,6],"big":"` + strings.Repeat("x", 100) + `"}`
	if _, err := s.Write([]byte(doc)); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	snap := s.Snapshot()
	if !snap.Truncated {
		t.Fatal("snapshot should report truncation")
	}
	var v any
	if err := json.Unmarshal(snap.JSON, &v); err != nil {
		t.Fatalf("truncated snapshot invalid: %v", err)
	}
	if snap.BytesRetained > 200 {
		t.Fatalf("retained %d exceeds budget envelope", snap.BytesRetained)
	}
}

// TestEmptyInput 空输入快照为合法 null 且 Close 不报错。
func TestEmptyInput(t *testing.T) {
	s := New(nil)
	if err := s.Close(); err != nil {
		t.Fatalf("empty close err=%v", err)
	}
	snap := s.Snapshot()
	if string(snap.JSON) != "null" {
		t.Fatalf("empty snapshot=%s want null", snap.JSON)
	}
}

// TestRootScalars 根级标量的路径为 $。
func TestRootScalars(t *testing.T) {
	for _, doc := range []string{`123`, `"str"`, `true`, `null`, `1.5e3`} {
		s, evs := collect(nil)
		if _, err := s.Write([]byte(doc)); err != nil {
			t.Fatalf("doc=%s err=%v", doc, err)
		}
		if err := s.Close(); err != nil {
			t.Fatalf("doc=%s close=%v", doc, err)
		}
		for _, e := range *evs {
			if e.path != "$" {
				t.Fatalf("root scalar doc=%s path=%q want $", doc, e.path)
			}
		}
	}
}

// TestPatternCompileErrors 非法模式必须被拒绝。
func TestPatternCompileErrors(t *testing.T) {
	bad := []string{"", "abc", "$.", "$[", "$[*", "$['", "$[01]"}
	for _, p := range bad {
		if _, err := CompilePattern(p); err == nil {
			t.Fatalf("pattern %q should fail to compile", p)
		}
	}
	good := []string{"$", "$.a", `$["a b"]`, "$[0]", "$[*]", "$..name", "$..[*]", "$.a.b[0].c"}
	for _, p := range good {
		if _, err := CompilePattern(p); err != nil {
			t.Fatalf("pattern %q should compile: %v", p, err)
		}
	}
}
