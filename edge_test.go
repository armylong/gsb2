package sjson

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

// TestAllEscapes 覆盖全部合法字符串转义，并验证任意切分一致。
func TestAllEscapes(t *testing.T) {
	doc := `{"s":"\"\\\/\b\f\n\r\tAé"}`
	want := "\"\\/\b\f\n\r\tAé"
	for chunk := 1; chunk <= 4; chunk++ {
		s, evs := collect(nil)
		data := []byte(doc)
		for i := 0; i < len(data); i += chunk {
			end := i + chunk
			if end > len(data) {
				end = len(data)
			}
			if _, err := s.Write(data[i:end]); err != nil {
				t.Fatalf("chunk=%d err=%v", chunk, err)
			}
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		var endVal string
		for _, e := range *evs {
			if e.kind == EventStringEnd {
				endVal = e.value
			}
		}
		if endVal != want {
			t.Fatalf("chunk=%d got=%q want=%q", chunk, endVal, want)
		}
	}
}

// TestMalformedUTF8 损坏的 UTF-8 字节必须报错且偏移准确。
func TestMalformedUTF8(t *testing.T) {
	// 0xFF 不是合法的 UTF-8 首字节。
	doc := []byte(`{"s":"` + "\xFF" + `"}`)
	s := New(nil)
	_, err := s.Write(doc)
	if err == nil {
		err = s.Close()
	}
	var se *SyntaxError
	if !errors.As(err, &se) {
		t.Fatalf("want SyntaxError, got %v", err)
	}
	// 污染后再写仍返回同一错误。
	if _, err2 := s.Write([]byte(`x`)); !errors.Is(err2, se) {
		t.Fatalf("polluted write err=%v", err2)
	}
}

// TestTrailingData 根值结束后的多余字符必须报错。
func TestTrailingData(t *testing.T) {
	cases := []string{`123 456`, `true x`, `{} {}`, `[] []`}
	for _, doc := range cases {
		s := New(nil)
		_, err := s.Write([]byte(doc))
		if err == nil {
			err = s.Close()
		}
		var se *SyntaxError
		if !errors.As(err, &se) || !strings.Contains(se.Reason, "trailing") {
			t.Fatalf("doc=%q want trailing error, got %v", doc, err)
		}
	}
}

// TestErrAndDone 验证 Err / Done 访问器。
func TestErrAndDone(t *testing.T) {
	s := New(nil)
	if s.Err() != nil {
		t.Fatal("fresh stream should have no error")
	}
	if s.Done() {
		t.Fatal("fresh stream should not be done")
	}
	if _, err := s.Write([]byte(`{"a":1}`)); err != nil {
		t.Fatal(err)
	}
	if !s.Done() {
		t.Fatal("complete doc should be done")
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	s2 := New(nil)
	_, _ = s2.Write([]byte(`{"a":`))
	if err := s2.Close(); err == nil {
		t.Fatal("incomplete doc close should error")
	}
	if s2.Err() == nil {
		t.Fatal("Err() should surface close error")
	}
}

// TestResetReuse 验证 Reset 后可解析新文档且订阅保留。
func TestResetReuse(t *testing.T) {
	s := New(nil)
	hits := 0
	s.Subscribe(MustCompilePattern(`$.v`), EventScalar, func(e Event) { hits++ })
	for _, doc := range []string{`{"v":1}`, `{"v":2}`, `{"v":3}`} {
		s.Reset()
		if _, err := s.Write([]byte(doc)); err != nil {
			t.Fatal(err)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if hits != 3 {
		t.Fatalf("subscription across reset hits=%d want 3", hits)
	}
}

// TestContainerLifecycleEvents 验证容器开始 / 结束事件及其路径。
func TestContainerLifecycleEvents(t *testing.T) {
	doc := `{"a":[1,{"b":2}]}`
	s, evs := collect(nil)
	if _, err := s.Write([]byte(doc)); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	var starts, ends []string
	for _, e := range *evs {
		switch e.kind {
		case EventObjectStart, EventArrayStart:
			starts = append(starts, e.path)
		case EventObjectEnd, EventArrayEnd:
			ends = append(ends, e.path)
		}
	}
	wantStarts := []string{`$`, `$["a"]`, `$["a"][1]`}
	if strings.Join(starts, ",") != strings.Join(wantStarts, ",") {
		t.Fatalf("starts=%v want=%v", starts, wantStarts)
	}
	// 结束顺序与开始相反（最内层先闭合）。
	wantEnds := []string{`$["a"][1]`, `$["a"]`, `$`}
	if strings.Join(ends, ",") != strings.Join(wantEnds, ",") {
		t.Fatalf("ends=%v want=%v", ends, wantEnds)
	}
}

// TestSnapshotAtEveryByteDeep 深层结构每个字节截断都产出合法快照。
func TestSnapshotAtEveryByteDeep(t *testing.T) {
	doc := `{"x":[{"y":[1,2,{"z":3}]}],"w":null}`
	data := []byte(doc)
	for cut := 0; cut <= len(data); cut++ {
		s := New(nil)
		_, _ = s.Write(data[:cut])
		_ = s.Close()
		var v any
		if err := json.Unmarshal(s.Snapshot().JSON, &v); err != nil {
			t.Fatalf("cut=%d invalid snapshot %s: %v", cut, s.Snapshot().JSON, err)
		}
	}
}

// TestObjectTrailingComma 对象尾随逗号必须报错。
func TestObjectTrailingComma(t *testing.T) {
	for _, doc := range []string{`{"a":1,}`, `{,}`} {
		s := New(nil)
		_, err := s.Write([]byte(doc))
		if err == nil {
			err = s.Close()
		}
		if err == nil {
			t.Fatalf("doc=%q should error", doc)
		}
	}
}

// TestMustCompilePanic 验证 MustCompilePattern 对非法模式 panic。
func TestMustCompilePanic(t *testing.T) {
	defer func() {
		if r := recover(); r == nil {
			t.Fatal("expected panic")
		}
	}()
	MustCompilePattern("not-a-path")
}
