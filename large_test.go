package streamyaml_test

import (
	"bytes"
	"fmt"
	"strings"
	"testing"

	"streamyaml"
)

// buildLargeStream builds a document with n deeply-many short key/value
// lines under one root map.
func buildLargeStream(n int) []byte {
	var b strings.Builder
	b.Grow(n * 32)
	b.WriteString("root:\n")
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "  key_%06d: value_%06d\n", i, i)
	}
	return []byte(b.String())
}

// countHandler counts scalar Value events and remembers the last path.
type countHandler struct {
	values   int
	keys     int
	lastPath string
	lastVal  string
}

func (h *countHandler) Handle(e streamyaml.Event) {
	switch e.Kind {
	case streamyaml.Key:
		h.keys++
	case streamyaml.Value:
		h.values++
		h.lastPath = e.Path.String()
		h.lastVal = e.Value
	}
}

// TestLargeStreamCorrectness processes a multi-megabyte stream in small
// fragments and checks every line was parsed exactly once.
func TestLargeStreamCorrectness(t *testing.T) {
	const n = 200_000 // ~6 MB
	data := buildLargeStream(n)
	h := &countHandler{}
	p := streamyaml.NewParser(h)
	const chunk = 4096
	for off := 0; off < len(data); off += chunk {
		end := off + chunk
		if end > len(data) {
			end = len(data)
		}
		if _, err := p.Write(data[off:end]); err != nil {
			t.Fatalf("Write at %d: %v", off, err)
		}
	}
	if err := p.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if h.keys != n+1 { // n inner keys plus the outer "root" key
		t.Errorf("Key events=%d want %d", h.keys, n+1)
	}
	if h.values != n {
		t.Errorf("Value events=%d want %d", h.values, n)
	}
	if h.lastPath != "root.key_199999" || h.lastVal != "value_199999" {
		t.Errorf("last update=%s=%q", h.lastPath, h.lastVal)
	}
}

// TestLargeStreamKVStore runs the same stream through the KV store and
// spot-checks first/middle/last entries.
func TestLargeStreamKVStore(t *testing.T) {
	const n = 100_000
	data := buildLargeStream(n)
	store := streamyaml.NewKVStore(nil)
	if err := streamyaml.ParseReader(strings.NewReader(string(data)), store); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ i int }{{i: 0}, {i: 49999}, {i: 99999}} {
		key := fmt.Sprintf("key_%06d", tc.i)
		want := fmt.Sprintf("value_%06d", tc.i)
		if got, ok := store.Get("root", key); !ok || got != want {
			t.Errorf("root.%s=%q ok=%v want %q", key, got, ok, want)
		}
	}
	if len(store.Updates()) != n {
		t.Errorf("updates=%d want %d", len(store.Updates()), n)
	}
}

// TestHugeSingleLine exercises the per-line buffer cap path without error
// when under the configured limit.
func TestHugeSingleLine(t *testing.T) {
	body := strings.Repeat("x", 1<<20) // 1 MiB plain value
	input := "big: " + body + "\n"
	h := &countHandler{}
	p := streamyaml.NewParser(h, streamyaml.WithMaxLineBytes(8<<20))
	for i := 0; i < len(input); i += 7000 {
		end := i + 7000
		if end > len(input) {
			end = len(input)
		}
		if _, err := p.Write([]byte(input[i:end])); err != nil {
			t.Fatal(err)
		}
	}
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	if h.values != 1 || h.lastVal != body {
		t.Errorf("huge line value len=%d values=%d", len(h.lastVal), h.values)
	}
}

// TestMaxLineBytesRejects verifies the line cap reports a positioned error
// in abort mode and skips the line in skip mode.
func TestMaxLineBytesRejects(t *testing.T) {
	input := "a: " + strings.Repeat("y", 100) + "\nnext: 1\n"
	err := streamyaml.ParseBytes([]byte(input), streamyaml.HandlerFunc(func(streamyaml.Event) {}),
		streamyaml.WithMaxLineBytes(32))
	if err == nil || !strings.Contains(err.Error(), "maximum length") {
		t.Fatalf("expected line-length error, got %v", err)
	}

	h := &recHandler{}
	p := streamyaml.NewParser(h, streamyaml.WithSkipErrors(), streamyaml.WithMaxLineBytes(32))
	if _, werr := p.Write([]byte(input)); werr != nil {
		t.Fatal(werr)
	}
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	var foundLineErr bool
	var nextValue bool
	for _, e := range h.events {
		if e.Kind == streamyaml.Error && strings.Contains(e.Err.Msg, "maximum length") {
			foundLineErr = true
			if e.Err.Line != 1 {
				t.Errorf("line-length error line=%d want 1", e.Err.Line)
			}
		}
		if e.Kind == streamyaml.Value && e.Path.String() == "next" && e.Value == "1" {
			nextValue = true
		}
	}
	if !foundLineErr {
		t.Error("missing line-length Error event")
	}
	if !nextValue {
		t.Error("parser did not continue after over-long line")
	}
}

// BenchmarkLargeStream measures throughput on a ~31 MB stream.
func BenchmarkLargeStream(b *testing.B) {
	data := buildLargeStream(1_000_000)
	b.SetBytes(int64(len(data)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		h := &countHandler{}
		if err := streamyaml.ParseReader(bytes.NewReader(data), h); err != nil {
			b.Fatal(err)
		}
		if h.values != 1_000_000 {
			b.Fatalf("values=%d", h.values)
		}
	}
}
