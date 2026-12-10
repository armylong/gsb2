package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"

	"gsb2/split"
)

// record is one JSON line written to stdout. Complete statements are the
// only items that belong in a directory; incomplete ones are reported with
// the byte offset of the delimiter that was never closed, so a caller can
// quarantine them instead of indexing them.
type record struct {
	Index     int64  `json:"index"`
	Start     int64  `json:"start"`
	End       int64  `json:"end"`
	Complete  bool   `json:"complete"`
	Error     string `json:"error,omitempty"`
	ErrorKind string `json:"error_kind,omitempty"`
	ErrorAt   *int64 `json:"error_at,omitempty"`
	Text      string `json:"text,omitempty"`
}

func main() {
	var (
		configPath = flag.String("config", "", "JSON delimiter declaration (default: built-in line dialect)")
		showText   = flag.Bool("text", false, "include the exact source text of each statement")
		chunkBytes = flag.Int("chunk", 64<<10, "read granularity in bytes; does not affect output")
		raw        = flag.Bool("raw", false, "emit tab-separated index/start/end/complete instead of JSON lines")
	)
	flag.Parse()

	cfg := split.DefaultConfig()
	if *configPath != "" {
		data, err := os.ReadFile(*configPath)
		if err != nil {
			fatal(err)
		}
		cfg, err = split.ParseConfig(data)
		if err != nil {
			fatal(err)
		}
	}
	if *chunkBytes <= 0 {
		fatal(fmt.Errorf("chunk must be positive"))
	}

	var in io.Reader = os.Stdin
	if flag.NArg() > 0 {
		f, err := os.Open(flag.Arg(0))
		if err != nil {
			fatal(err)
		}
		defer f.Close()
		in = f
	}

	out := bufio.NewWriterSize(os.Stdout, 64<<10)
	defer out.Flush()
	enc := json.NewEncoder(out)

	var pending []byte
	h := split.HandlerFunc(func(e split.Event) error {
		switch e.Kind {
		case split.EventBegin:
			pending = pending[:0]
		case split.EventData:
			if *showText {
				pending = append(pending, e.Data...)
			}
		case split.EventEnd:
			if *raw {
				fmt.Fprintf(out, "%d\t%d\t%d\t%t\n", e.Stmt.Index, e.Stmt.Start, e.Stmt.End, e.Stmt.Complete)
			} else {
				r := record{
					Index: e.Stmt.Index, Start: e.Stmt.Start, End: e.Stmt.End,
					Complete: e.Stmt.Complete,
				}
				if *showText {
					r.Text = string(pending)
				}
				if e.Stmt.Err != nil {
					at := e.Stmt.Err.Offset
					r.Error = e.Stmt.Err.Error()
					r.ErrorKind = e.Stmt.Err.Kind
					r.ErrorAt = &at
				}
				if err := enc.Encode(r); err != nil {
					return err
				}
			}
		}
		return nil
	})

	sc := split.NewScanner(cfg, h)
	buf := make([]byte, *chunkBytes)
	for {
		n, err := in.Read(buf)
		if n > 0 {
			if _, werr := sc.Write(buf[:n]); werr != nil {
				fatal(werr)
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			fatal(err)
		}
	}
	if err := sc.Close(); err != nil {
		fatal(err)
	}
	if err := out.Flush(); err != nil {
		fatal(err)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "gosplit:", err)
	os.Exit(1)
}
