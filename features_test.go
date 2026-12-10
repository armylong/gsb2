package streamyaml_test

import (
	"strings"
	"testing"

	"streamyaml"
)

func kvFrom(t *testing.T, input string, opts ...streamyaml.Option) *streamyaml.KVStore {
	t.Helper()
	store := streamyaml.NewKVStore(nil)
	if err := streamyaml.ParseBytes([]byte(input), store, opts...); err != nil {
		t.Fatalf("ParseBytes: %v\ninput:\n%s", err, input)
	}
	return store
}

func TestKVStoreFullPaths(t *testing.T) {
	input := "app:\n  name: demo\n  port: 8080\n  tags:\n    - web\n    - api\n  db:\n    host: localhost\n"
	k := kvFrom(t, input)
	paths := []struct {
		path streamyaml.Path
		want string
	}{
		{streamyaml.Path{streamyaml.KeySeg("app"), streamyaml.KeySeg("name")}, "demo"},
		{streamyaml.Path{streamyaml.KeySeg("app"), streamyaml.KeySeg("port")}, "8080"},
		{streamyaml.Path{streamyaml.KeySeg("app"), streamyaml.KeySeg("tags"), streamyaml.IndexSeg(0)}, "web"},
		{streamyaml.Path{streamyaml.KeySeg("app"), streamyaml.KeySeg("tags"), streamyaml.IndexSeg(1)}, "api"},
		{streamyaml.Path{streamyaml.KeySeg("app"), streamyaml.KeySeg("db"), streamyaml.KeySeg("host")}, "localhost"},
	}
	for _, tc := range paths {
		if got, ok := k.GetPath(tc.path); !ok || got != tc.want {
			t.Errorf("path %s: got %q ok=%v want %q", tc.path.String(), got, ok, tc.want)
		}
	}
	if v, ok := k.Get("app", "name"); !ok || v != "demo" {
		t.Errorf("Get(app,name)=%q,%v", v, ok)
	}
	ups := k.Updates()
	if len(ups) != 5 {
		t.Fatalf("expected 5 updates, got %d: %+v", len(ups), ups)
	}
	if ups[0].Path.String() != "app.name" || ups[0].Key != "name" || ups[0].Value != "demo" {
		t.Errorf("first update wrong: %+v", ups[0])
	}
	if got := ups[2].Path.String(); got != "app.tags[0]" {
		t.Errorf("index path render = %q", got)
	}
}

func TestCommentsIgnored(t *testing.T) {
	input := "# header comment\nkey: value # trailing\n# standalone\nquoted: \"a # b\" # tail\nspace: a#b\n"
	k := kvFrom(t, input)
	if v, _ := k.Get("key"); v != "value" {
		t.Errorf("key=%q", v)
	}
	if v, _ := k.Get("quoted"); v != "a # b" {
		t.Errorf("quoted=%q", v)
	}
	if v, _ := k.Get("space"); v != "a#b" {
		t.Errorf("space=%q", v)
	}
}

func TestBlockScalarSemantics(t *testing.T) {
	tests := []struct {
		name  string
		input string
		path  string
		want  string
		style streamyaml.Style
	}{
		{"literal clip", "a: |\n  x\n  y\n", "a", "x\ny\n", streamyaml.LiteralBlock},
		{"literal strip", "a: |-\n  x\n  y\n", "a", "x\ny", streamyaml.LiteralBlock},
		{"literal keep", "a: |+\n  x\n\n", "a", "x\n\n", streamyaml.LiteralBlock},
		{"folded clip", "a: >\n  a\n  b\n", "a", "a b\n", streamyaml.FoldedBlock},
		{"folded blank paragraph", "a: >\n  a\n\n  b\n", "a", "a\nb\n", streamyaml.FoldedBlock},
		{"literal blank middle", "a: |\n  a\n\n  b\n", "a", "a\n\nb\n", streamyaml.LiteralBlock},
		{"explicit indent", "a: |2\n  x\n", "a", "x\n", streamyaml.LiteralBlock},
		{"seq item literal", "items:\n  - |\n    block\n    text\n", "items[0]", "block\ntext\n", streamyaml.LiteralBlock},
		{"folded more-indented preserved", "a: >\n  normal\n\n    code\n    line\n", "a", "normal\n  code\n  line\n", streamyaml.FoldedBlock},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			h := &recHandler{}
			if err := streamyaml.ParseBytes([]byte(tc.input), h); err != nil {
				t.Fatalf("parse: %v", err)
			}
			var chunks strings.Builder
			var sawStart, sawEnd bool
			var startStyle streamyaml.Style
			for _, e := range h.events {
				switch e.Kind {
				case streamyaml.BlockStart:
					sawStart = true
					startStyle = e.Style
					if e.Path.String() != tc.path {
						t.Errorf("BlockStart path=%q want %q", e.Path.String(), tc.path)
					}
				case streamyaml.BlockChunk:
					if e.Path.String() != tc.path {
						t.Errorf("chunk path=%q", e.Path.String())
					}
					chunks.WriteString(e.Value)
				case streamyaml.BlockEnd:
					sawEnd = true
					if e.Path.String() != tc.path {
						t.Errorf("BlockEnd path=%q", e.Path.String())
					}
				}
			}
			if !sawStart || !sawEnd {
				t.Fatalf("missing block start/end: start=%v end=%v", sawStart, sawEnd)
			}
			if startStyle != tc.style {
				t.Errorf("style=%v want %v", startStyle, tc.style)
			}
			if chunks.String() != tc.want {
				t.Errorf("chunk concat=%q want %q", chunks.String(), tc.want)
			}
			// KVStore assembles the same value.
			k := kvFrom(t, tc.input)
			updates := k.Updates()
			var got string
			for _, u := range updates {
				if u.Path.String() == tc.path {
					got = u.Value
				}
			}
			if got != tc.want {
				t.Errorf("KV value=%q want %q", got, tc.want)
			}
		})
	}
}

func TestQuotedEscapes(t *testing.T) {
	input := "a: \"x\\ny\\t!\\u0041\\x42\\U00000043\\/\\\\\\\"\"\n"
	k := kvFrom(t, input)
	want := "x\ny\t!ABC/" + "\\" + "\""
	if v, _ := k.Get("a"); v != want {
		t.Errorf("decoded=%q want %q", v, want)
	}

	// Multi-line quoted folding.
	k2 := kvFrom(t, "a: \"hello\n  world\"\n")
	if v, _ := k2.Get("a"); v != "hello world" {
		t.Errorf("multiline quoted=%q", v)
	}
	// Single quoted with doubled quote and folded line.
	k3 := kvFrom(t, "a: 'it''s'\nb: 'line1\n  line2'\n")
	if v, _ := k3.Get("a"); v != "it's" {
		t.Errorf("single doubled=%q", v)
	}
	if v, _ := k3.Get("b"); v != "line1 line2" {
		t.Errorf("single multiline=%q", v)
	}
}

func TestMultiDocument(t *testing.T) {
	input := "---\na: 1\n---\nb:\n  c: 2\n...\n---\nd: 3\n"
	h := &recHandler{}
	if err := streamyaml.ParseBytes([]byte(input), h); err != nil {
		t.Fatal(err)
	}
	var docs []int
	var docStarts, docEnds int
	for _, e := range h.events {
		switch e.Kind {
		case streamyaml.DocStart:
			docStarts++
			docs = append(docs, e.Doc)
			if e.Doc != docStarts-1 {
				t.Errorf("DocStart index=%d", e.Doc)
			}
		case streamyaml.DocEnd:
			docEnds++
		}
	}
	if docStarts != 3 || docEnds != 3 {
		t.Fatalf("doc starts=%d ends=%d want 3/3 (docs=%v)", docStarts, docEnds, docs)
	}
	k := streamyaml.NewKVStore(nil)
	if err := streamyaml.ParseBytes([]byte(input), k); err != nil {
		t.Fatal(err)
	}
	if v, ok := k.Get("a"); !ok || v != "1" {
		t.Errorf("doc0 a=%q,%v", v, ok)
	}
	if v, ok := k.Get("b", "c"); !ok || v != "2" {
		t.Errorf("doc1 b.c=%q,%v", v, ok)
	}
	if v, ok := k.Get("d"); !ok || v != "3" {
		t.Errorf("doc2 d=%q,%v", v, ok)
	}
	// No cross-document path leakage.
	if _, ok := k.Get("a", "c"); ok {
		t.Error("path leaked across documents")
	}
}

func TestEmptyInput(t *testing.T) {
	for _, in := range []string{"", "   \n", "# just a comment\n\n"} {
		h := &recHandler{}
		if err := streamyaml.ParseBytes([]byte(in), h); err != nil {
			t.Errorf("input %q: %v", in, err)
		}
		if len(h.events) != 0 {
			t.Errorf("input %q produced %d events: %s", in, len(h.events), dumpEvents(h.events))
		}
	}
}

func TestErrorPositionsAbort(t *testing.T) {
	tests := []struct {
		name       string
		input      string
		wantLine   int
		wantCol    int
		wantSubstr string
	}{
		{"tab indent start", "\tkey: v\n", 1, 1, "tab"},
		{"tab mixed indent", "  \tkey: v\n", 1, 3, "tab"},
		{"bad dedent", "a:\n  b: 1\n c: 2\n", 3, 2, "indentation"},
		{"broken escape", "a: \"x\\q\"\n", 1, 7, "escape"},
		{"bad hex escape", "a: \"\\xZZ\"\n", 1, 7, "escape"},
		{"unterminated quote", "a: \"abc", 1, 4, "unterminated"},
		{"unterminated flow", "a: [1, 2", 1, 4, "flow"},
		{"bad block header", "a: |x\n", 1, 5, "block scalar header"},
		{"dash in map", "a:\n  b: 1\n  - c\n", 3, 3, "sequence dash"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			h := &recHandler{}
			p := streamyaml.NewParser(h)
			_, werr := p.Write([]byte(tc.input))
			cerr := p.Close()
			err := werr
			if err == nil {
				err = cerr
			}
			if err == nil {
				t.Fatalf("expected error for %q, events:\n%s", tc.input, dumpEvents(h.events))
			}
			pe, ok := err.(*streamyaml.ParseError)
			if !ok {
				t.Fatalf("error type %T: %v", err, err)
			}
			if pe.Line != tc.wantLine || pe.Column != tc.wantCol {
				t.Errorf("position %d:%d want %d:%d (%v)", pe.Line, pe.Column, tc.wantLine, tc.wantCol, pe)
			}
			if !strings.Contains(pe.Msg, tc.wantSubstr) {
				t.Errorf("message %q does not contain %q", pe.Msg, tc.wantSubstr)
			}
			if len(p.Errors()) != 1 {
				t.Errorf("Errors() len=%d", len(p.Errors()))
			}
		})
	}
}

func TestDeepNestingLimit(t *testing.T) {
	var b strings.Builder
	depth := 40
	for i := 0; i < depth; i++ {
		b.WriteString(strings.Repeat("  ", i))
		b.WriteString("k")
		b.WriteString(itoaTest(i))
		b.WriteString(":\n")
	}
	b.WriteString(strings.Repeat("  ", depth))
	b.WriteString("leaf: v\n")

	// Default limit accepts it.
	k := kvFrom(t, b.String())
	if v, ok := k.GetPath(mkDeepPath(depth)); !ok || v != "v" {
		t.Fatalf("deep path not found: %q ok=%v", v, ok)
	}

	// Low limit reports a positioned error.
	h := &recHandler{}
	p := streamyaml.NewParser(h, streamyaml.WithMaxDepth(5))
	if _, err := p.Write([]byte(b.String())); err == nil {
		t.Fatal("expected depth error")
	} else {
		pe, ok := err.(*streamyaml.ParseError)
		if !ok || !strings.Contains(pe.Msg, "depth") {
			t.Fatalf("unexpected error: %v", err)
		}
		if pe.Line == 0 || pe.Column == 0 {
			t.Errorf("error missing position: %v", pe)
		}
	}
}

func mkDeepPath(depth int) streamyaml.Path {
	p := make(streamyaml.Path, 0, depth+1)
	for i := 0; i < depth; i++ {
		p = append(p, streamyaml.KeySeg("k"+itoaTest(i)))
	}
	p = append(p, streamyaml.KeySeg("leaf"))
	return p
}

func TestSkipModeRecovers(t *testing.T) {
	input := "good: 1\n\tbad: 2\nafter: 3\nbroken: \"x\\q\"\nfinal: 4\n"
	h := &recHandler{}
	p := streamyaml.NewParser(h, streamyaml.WithSkipErrors())
	if _, err := p.Write([]byte(input)); err != nil {
		t.Fatalf("Write in skip mode: %v", err)
	}
	if err := p.Close(); err != nil {
		t.Fatalf("Close in skip mode: %v", err)
	}
	var errEvents int
	for _, e := range h.events {
		if e.Kind == streamyaml.Error {
			errEvents++
			if e.Err == nil || e.Err.Line == 0 {
				t.Errorf("error event missing position: %+v", e)
			}
		}
	}
	if errEvents < 2 {
		t.Errorf("expected >=2 error events, got %d:\n%s", errEvents, dumpEvents(h.events))
	}
	k := streamyaml.NewKVStore(nil)
	if err := streamyaml.ParseBytes([]byte(input), k, streamyaml.WithSkipErrors()); err != nil {
		t.Fatalf("ParseBytes skip: %v", err)
	}
	for _, key := range []string{"good", "after", "final"} {
		if v, ok := k.Get(key); !ok || v != map[string]string{"good": "1", "after": "3", "final": "4"}[key] {
			t.Errorf("recovery lost key %s: %q,%v", key, v, ok)
		}
	}
	if _, ok := k.Get("bad"); ok {
		t.Error("damaged tab line should not produce a KV")
	}
}

func TestMalformedInputNeverPanics(t *testing.T) {
	inputs := []string{
		"",
		"[",
		"{",
		"a: [1, 2",
		"a: {x: 1",
		`a: "`,
		"a: '",
		"a: |\n",
		"a: >\n  x\n",
		"  \t\n\t\n",
		"a:\n  b: 1\n\tc: 2\n",
		"---\n...\n---\n???\n",
		"[[[[[[[[[[[[[[[[[[[",
		"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: b\n",
		"a: \"\\x\"\n",
		"a: \"\\u12\"\n",
		"a: \"\\U000000\"\n",
		"[1,,2]\n",
		"{a: 1 b: 2}\n",
		"a: 1\n  b: 2\n    c: 3\n d: 4\n",
		"%YAML 1.2\n---\na: 1\n",
		"-\n-\n-\n  deep\n",
		"a: |-\n  x\n",
		"a: ???\n",
		"\xff\xfe\x00\x01\n",
	}
	for i, in := range inputs {
		// Byte-wise feeding in skip mode must always terminate.
		h := &recHandler{}
		p := streamyaml.NewParser(h, streamyaml.WithSkipErrors(), streamyaml.WithMaxDepth(12))
		for _, b := range []byte(in) {
			if _, err := p.Write([]byte{b}); err != nil {
				t.Fatalf("case %d byte write: %v", i, err)
			}
		}
		if err := p.Close(); err != nil {
			t.Fatalf("case %d Close: %v\ninput=%q", i, err, in)
		}
		// One-shot abort mode must return an error or nil, never panic.
		_ = streamyaml.ParseBytes([]byte(in), streamyaml.HandlerFunc(func(streamyaml.Event) {}),
			streamyaml.WithMaxDepth(12))
	}
}
