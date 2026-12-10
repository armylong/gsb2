package streamyaml_test

import (
	"reflect"
	"testing"

	"streamyaml"
)

// FuzzChunkEquivalence feeds arbitrary bytes both one-shot and one byte at a
// time in skip mode and requires identical event sequences. A panic or a
// mismatch is a fuzz failure.
func FuzzChunkEquivalence(f *testing.F) {
	seeds := []string{
		"a: 1\n",
		"app:\n  name: x\n  items:\n    - a\n    - b\n",
		"a: |\n  block\n  text\n",
		"a: \"x\\ny\\t\"\n",
		"flow: [1, {a: 2}, [3]]\n",
		"---\na: 1\n---\nb: 2\n",
		"k: 'it''s'\n",
		"  \tbad\n",
		"a: [1,\n 2,\n 3]\n",
	}
	for _, s := range seeds {
		f.Add([]byte(s))
	}
	f.Fuzz(func(t *testing.T, data []byte) {
		input := string(data)
		opts := []streamyaml.Option{streamyaml.WithSkipErrors(), streamyaml.WithMaxDepth(64)}
		want := runOneShot(t, input, opts...)
		got := runChunks(t, input, byteChunks(input), opts...)
		if !reflect.DeepEqual(want, got) {
			t.Fatalf("byte-wise mismatch for %q\nwant:\n%s\ngot:\n%s",
				input, dumpEvents(want), dumpEvents(got))
		}
	})
}

// FuzzNoPanicRandomChunks feeds arbitrary data through a parser using
// irregular chunk boundaries in skip mode; it must always terminate.
func FuzzNoPanicRandomChunks(f *testing.F) {
	f.Add([]byte("a: 1\nb:\n  - x\n"))
	f.Fuzz(func(t *testing.T, data []byte) {
		h := &recHandler{}
		p := streamyaml.NewParser(h, streamyaml.WithSkipErrors(), streamyaml.WithMaxDepth(32))
		pos := 0
		for pos < len(data) {
			n := 1 + int(data[pos])%7
			if pos+n > len(data) {
				n = len(data) - pos
			}
			if _, err := p.Write(data[pos : pos+n]); err != nil {
				t.Fatalf("Write: %v", err)
			}
			pos += n
		}
		if err := p.Close(); err != nil {
			t.Fatalf("Close: %v", err)
		}
	})
}
