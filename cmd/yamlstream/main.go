// Command yamlstream reads a YAML stream from standard input and emits the
// incremental parse events as JSON Lines.
//
// Usage:
//
//	yamlstream [-mode events|kv] [-skip-errors] [-max-depth N] [file]
//
// With -mode events (default) every Event is printed as one JSON object.
// With -mode kv only completed key/value updates are printed, one JSON
// object per update with the full path as a string array.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"

	"streamyaml"
)

type jsonEvent struct {
	Kind   string   `json:"kind"`
	Path   []string `json:"path,omitempty"`
	Key    string   `json:"key,omitempty"`
	Value  string   `json:"value,omitempty"`
	Style  string   `json:"style,omitempty"`
	Line   int      `json:"line,omitempty"`
	Column int      `json:"column,omitempty"`
	Doc    int      `json:"doc"`
	Error  string   `json:"error,omitempty"`
}

type jsonKV struct {
	Path  []string `json:"path"`
	Key   string   `json:"key"`
	Value string   `json:"value"`
	Style string   `json:"style,omitempty"`
	Line  int      `json:"line"`
}

func pathStrings(p streamyaml.Path) []string {
	out := make([]string, 0, len(p))
	for _, s := range p {
		if s.IsIndex {
			out = append(out, fmt.Sprintf("[%d]", s.Index))
		} else {
			out = append(out, s.Key)
		}
	}
	return out
}

func main() {
	mode := flag.String("mode", "events", "output mode: events or kv")
	skip := flag.Bool("skip-errors", false, "skip damaged paragraphs instead of aborting")
	maxDepth := flag.Int("max-depth", streamyaml.DefaultMaxDepth, "maximum nesting depth")
	flag.Parse()

	var r io.Reader = os.Stdin
	if flag.NArg() > 0 {
		f, err := os.Open(flag.Arg(0))
		if err != nil {
			fmt.Fprintln(os.Stderr, "open:", err)
			os.Exit(2)
		}
		defer f.Close()
		r = f
	}

	enc := json.NewEncoder(os.Stdout)
	opts := []streamyaml.Option{streamyaml.WithMaxDepth(*maxDepth)}
	if *skip {
		opts = append(opts, streamyaml.WithSkipErrors())
	}

	if *mode == "kv" {
		store := streamyaml.NewKVStore(func(u streamyaml.Update) {
			_ = enc.Encode(jsonKV{
				Path: u.PathStrings, Key: u.Key, Value: u.Value,
				Style: u.Style.String(), Line: u.Line,
			})
		})
		if err := streamyaml.ParseReader(r, store, opts...); err != nil {
			fmt.Fprintln(os.Stderr, "parse error:", err)
			os.Exit(1)
		}
		return
	}

	h := streamyaml.HandlerFunc(func(e streamyaml.Event) {
		je := jsonEvent{
			Kind: e.Kind.String(), Path: pathStrings(e.Path), Key: e.Key,
			Value: e.Value, Style: e.Style.String(), Line: e.Line,
			Column: e.Column, Doc: e.Doc,
		}
		if e.Err != nil {
			je.Error = e.Err.Error()
		}
		_ = enc.Encode(je)
	})
	if err := streamyaml.ParseReader(r, h, opts...); err != nil {
		fmt.Fprintln(os.Stderr, "parse error:", err)
		os.Exit(1)
	}
}
