package streamyaml_test

import (
	"math/rand"
	"reflect"
	"strings"
	"testing"

	"streamyaml"
)

// recHandler records every event.
type recHandler struct{ events []streamyaml.Event }

func (h *recHandler) Handle(e streamyaml.Event) { h.events = append(h.events, e) }

func runOneShot(t *testing.T, input string, opts ...streamyaml.Option) []streamyaml.Event {
	t.Helper()
	h := &recHandler{}
	if err := streamyaml.ParseBytes([]byte(input), h, opts...); err != nil {
		t.Fatalf("one-shot parse failed: %v\ninput:\n%s", err, input)
	}
	return h.events
}

func runChunks(t *testing.T, input string, chunks [][]byte, opts ...streamyaml.Option) []streamyaml.Event {
	t.Helper()
	h := &recHandler{}
	p := streamyaml.NewParser(h, opts...)
	for _, c := range chunks {
		if _, err := p.Write(c); err != nil {
			t.Fatalf("chunk Write failed: %v\ninput:\n%s", err, input)
		}
	}
	if err := p.Close(); err != nil {
		t.Fatalf("chunk Close failed: %v\ninput:\n%s", err, input)
	}
	return h.events
}

func byteChunks(s string) [][]byte {
	out := make([][]byte, len(s))
	for i := 0; i < len(s); i++ {
		out[i] = []byte{s[i]}
	}
	return out
}

// splitChunks cuts s at the given byte boundaries.
func splitChunks(s string, cuts ...int) [][]byte {
	var out [][]byte
	prev := 0
	for _, c := range cuts {
		out = append(out, []byte(s[prev:c]))
		prev = c
	}
	out = append(out, []byte(s[prev:]))
	return out
}

// corpus is the set of valid documents used for split-equivalence checks.
var corpus = []string{
	"",
	"# only a comment\n",
	"a: 1\n",
	"a: 1\nb: two\nc: true\n",
	"root:\n  child: value\n  num: 42\n",
	"items:\n  - one\n  - two\n  - three\n",
	"items:\n  - name: first\n    age: 1\n  - name: second\n    age: 2\n",
	"nested:\n  a:\n    b:\n      c: deep\n",
	"flow: [1, 2, 3]\n",
	"flow: {a: 1, b: [2, 3], c: {d: \"x y\"}}\n",
	"flowmulti: [1,\n 2,\n {a: 1}]\n",
	"literal: |\n  line1\n  line2\n  line3\n",
	"literal_strip: |-\n  no trailing\n  newline\n",
	"literal_keep: |+\n  kept\n\n\n",
	"folded: >\n  hello\n  world\n\n  para\n",
	"folded_more: >\n  normal line\n\n    indented\n    block\n",
	"dq: \"hello\\nworld\\t!\\u0041\\x42\"\n",
	"sq: 'it''s a test'\n",
	"dqmulti: \"hello\n  world\"\n",
	"sqmulti: 'hello\n  world'\n",
	"comments: value # trailing comment\n# full comment\nother: x # c\n",
	"empty:\nnull1: null\nnull2: ~\nnull3:\n",
	"crlf: 1\r\nother: 2\r\n",
	"---\na: 1\n---\nb: 2\n...\n",
	"---\ndoc: first\n...\n---\ndoc: second\n",
	"\"k:y\": v\n'other key': 1\n",
	"deepflow: [[[1, 2], [3]], {x: [4]}]\n",
	"mixed:\n  map:\n    - a\n    - b\n  seq:\n    - k: v\n      w: z\n",
	"spaces:   multiple   spaces   in   plain\n",
	"url: https://example.com/path?a=1&b=2\n",
	"hash: a#notcomment\nhash2: a # comment\n",
	"block_dash_item:\n  - |\n    block\n    text\n  - >\n    folded\n    text\n",
	"unicode: caf\u00e9 \u2603 \U0001F600\n",
}

// TestChunkEquivalenceEveryByte is the core requirement: feeding the input
// one byte at a time must yield exactly the same event sequence as a single
// Write.
func TestChunkEquivalenceEveryByte(t *testing.T) {
	for i, input := range corpus {
		input := input
		t.Run(corpusName(i, input), func(t *testing.T) {
			want := runOneShot(t, input)
			got := runChunks(t, input, byteChunks(input))
			if !reflect.DeepEqual(want, got) {
				t.Fatalf("byte-wise split mismatch for corpus[%d]\ninput:\n%q\nwant:\n%s\ngot:\n%s",
					i, input, dumpEvents(want), dumpEvents(got))
			}
		})
	}
}

// TestChunkEquivalenceRandomSplits feeds random multi-byte fragments with a
// fixed seed so failures are reproducible.
func TestChunkEquivalenceRandomSplits(t *testing.T) {
	rng := rand.New(rand.NewSource(49696))
	for i, input := range corpus {
		if len(input) == 0 {
			continue
		}
		for trial := 0; trial < 60; trial++ {
			var cuts []int
			pos := 0
			for pos < len(input) {
				pos += 1 + rng.Intn(9)
				if pos < len(input) {
					cuts = append(cuts, pos)
				}
			}
			want := runOneShot(t, input)
			got := runChunks(t, input, splitChunks(input, cuts...))
			if !reflect.DeepEqual(want, got) {
				t.Fatalf("random split mismatch corpus[%d] trial %d cuts %v\ninput:\n%q\nwant:\n%s\ngot:\n%s",
					i, trial, cuts, input, dumpEvents(want), dumpEvents(got))
			}
		}
	}
}

// TestChunkEquivalenceEveryCut performs a two-chunk split at every byte
// boundary for small snippets, which specifically exercises split state at
// indentation/quote/block/flow boundaries.
func TestChunkEquivalenceEveryCut(t *testing.T) {
	for i, input := range corpus {
		if len(input) > 220 {
			continue
		}
		want := runOneShot(t, input)
		for cut := 1; cut < len(input); cut++ {
			got := runChunks(t, input, splitChunks(input, cut))
			if !reflect.DeepEqual(want, got) {
				t.Fatalf("cut at %d mismatch corpus[%d]\ninput:\n%q\nwant:\n%s\ngot:\n%s",
					cut, i, input, dumpEvents(want), dumpEvents(got))
			}
		}
	}
}

func corpusName(i int, s string) string {
	name := strings.Fields(s)
	if len(name) == 0 {
		return "empty"
	}
	n := name[0]
	if len(n) > 24 {
		n = n[:24]
	}
	return strings.ReplaceAll(n, ":", "_") + "_" + itoaTest(i)
}

func itoaTest(i int) string {
	if i == 0 {
		return "0"
	}
	var b [8]byte
	pos := len(b)
	for i > 0 {
		pos--
		b[pos] = byte('0' + i%10)
		i /= 10
	}
	return string(b[pos:])
}

func dumpEvents(evs []streamyaml.Event) string {
	var b strings.Builder
	for _, e := range evs {
		b.WriteString(e.Kind.String())
		b.WriteByte(' ')
		b.WriteString(e.Path.String())
		if e.Key != "" {
			b.WriteString(" key=")
			b.WriteString(quoteTest(e.Key))
		}
		if e.Value != "" || e.Kind == streamyaml.Value {
			b.WriteString(" val=")
			b.WriteString(quoteTest(e.Value))
		}
		if e.Style != streamyaml.Plain {
			b.WriteString(" style=")
			b.WriteString(e.Style.String())
		}
		if e.Kind == streamyaml.Error && e.Err != nil {
			b.WriteString(" err=")
			b.WriteString(e.Err.Error())
		}
		b.WriteByte('\n')
	}
	return b.String()
}

func quoteTest(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for _, r := range s {
		switch r {
		case '"':
			b.WriteString(`\"`)
		case '\n':
			b.WriteString(`\n`)
		case '\t':
			b.WriteString(`\t`)
		case '\r':
			b.WriteString(`\r`)
		default:
			b.WriteRune(r)
		}
	}
	b.WriteByte('"')
	return b.String()
}
