package main

import (
	"flag"
	"fmt"
	"os"
	"runtime"
	"strings"

	"gsb2/lamp"
)

// The import window calls the reader with one declaration per batch. This
// command line mirrors that flow: every batch file is opened with its own
// declaration, fed in chunks, and the items are printed as JSON lines.

func main() {
	var (
		declSpec = flag.String("decls", "", "comma-separated encoding:delimiter:quote:escape:newline declarations, in batch order (empty quote disables quoting)")
		chunk    = flag.Int("chunk", 64<<10, "feed size in bytes")
		jsonOut  = flag.Bool("json", true, "emit JSON lines (otherwise tab-separated)")
		stats    = flag.Bool("stats", false, "print a summary to stderr")
	)
	flag.Parse()
	if flag.NArg() == 0 {
		fmt.Fprintln(os.Stderr, "usage: lampread [-decls ...] [-chunk N] batchfile...")
		os.Exit(2)
	}
	var decls []string
	if *declSpec != "" {
		decls = strings.Split(*declSpec, ",")
	}
	if len(decls) > 0 && len(decls) != flag.NArg() {
		fmt.Fprintf(os.Stderr, "lampread: %d declarations for %d files\n", len(decls), flag.NArg())
		os.Exit(2)
	}

	// remark holds the decoded remark of the record being delivered; pieces
	// arrive immediately before the item.
	var remark strings.Builder
	var remarkPair int64
	im := lamp.New(lamp.Options{Handler: func(ev lamp.Event) error {
		switch ev.Kind {
		case lamp.EventPairData:
			if ev.PairIdx != remarkPair {
				remarkPair = ev.PairIdx
				remark.Reset()
			}
			remark.Write(ev.Data)
			return nil
		case lamp.EventError:
			remarkPair = 0
			remark.Reset()
			fmt.Fprintf(os.Stderr, "lampread: %v\n", ev.Err)
			return nil
		case lamp.EventItem:
		default:
			return nil
		}
		remarkText := ""
		if remarkPair == ev.PairIdx {
			remarkText = remark.String()
		}
		remarkPair = 0
		remark.Reset()
		r := ev.Record
		if *jsonOut {
			fields := make([]string, len(r.Fields))
			for i, f := range r.Fields {
				fields[i] = fmt.Sprintf(`{"name":%q,"start":%d,"end":%d,"quoted":%v}`, f.Name, f.Start, f.End, f.Quoted)
			}
			fmt.Printf("{\"batch\":%q,\"source\":%q,\"lamp\":%q,\"qty\":%v,\"remark\":%q,\"remark_bytes\":%d,\"row_start\":%d,\"row_end\":%d,\"line\":%d,\"confirmed\":%v,\"duplicate\":%v,\"fields\":[%s]}\n",
				r.Batch, r.Source, r.Lamp, r.Quantity, remarkText, r.RemarkLen, r.RowStart, r.RowEnd, r.Line, r.Confirmed, r.Duplicate, strings.Join(fields, ","))
		} else {
			fmt.Printf("%s\t%s\t%v\t%d\t%d\t%d\n", r.Batch, r.Lamp, r.Quantity, r.RowStart, r.RowEnd, r.RemarkLen)
		}
		return nil
	}})

	for i, path := range flag.Args() {
		d, err := parseDecl(path, decls, i)
		if err != nil {
			fmt.Fprintf(os.Stderr, "lampread: %v\n", err)
			os.Exit(1)
		}
		f, err := os.Open(path)
		if err != nil {
			fmt.Fprintf(os.Stderr, "lampread: %v\n", err)
			os.Exit(1)
		}
		b, err := im.BeginBatch(d)
		if err != nil {
			fmt.Fprintf(os.Stderr, "lampread: %v\n", err)
			f.Close()
			continue
		}
		buf := make([]byte, *chunk)
		for {
			n, rerr := f.Read(buf)
			if n > 0 {
				if err := b.Feed(buf[:n]); err != nil {
					fmt.Fprintf(os.Stderr, "lampread: %v\n", err)
					break
				}
			}
			if rerr != nil {
				break
			}
		}
		f.Close()
		if err := b.Close(); err != nil {
			fmt.Fprintf(os.Stderr, "lampread: %v\n", err)
		}
	}
	if *stats {
		batches, items, errs := im.Stats()
		var ms runtime.MemStats
		runtime.ReadMemStats(&ms)
		fmt.Fprintf(os.Stderr, "batches=%d items=%d errors=%d heap=%d KiB\n", batches, items, errs, ms.HeapAlloc>>10)
	}
}

// parseDecl builds a declaration from the command line. The file name is used
// as the batch id; an optional declaration overrides encoding and syntax.
func parseDecl(path string, decls []string, i int) (lamp.Dialect, error) {
	d := lamp.Dialect{
		Batch:   path,
		Columns: []string{"lamp", "qty", "remark"},
	}
	if len(decls) == 0 || i >= len(decls) || decls[i] == "" {
		return d, nil
	}
	parts := strings.Split(decls[i], ":")
	if len(parts) < 1 {
		return d, fmt.Errorf("bad declaration %q", decls[i])
	}
	if parts[0] != "" {
		d.Encoding = parts[0]
	}
	if len(parts) > 1 && parts[1] != "" {
		d.Delimiter = unescape(parts[1])
	}
	if len(parts) > 2 {
		if parts[2] == "" {
			d.NoQuote = true
		} else {
			d.Quote = unescape(parts[2])
		}
	}
	if len(parts) > 3 {
		d.Escape = unescape(parts[3])
	}
	if len(parts) > 4 {
		d.Newline = parts[4]
	}
	if len(parts) > 5 {
		d.Encoding = parts[5]
	}
	return d, nil
}

// unescape turns \t, \n, \r and \\ in a declaration into their bytes so a
// tab or a backslash can be passed from a shell.
func unescape(s string) string {
	if !strings.Contains(s, "\\") {
		return s
	}
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+1 < len(s) {
			switch s[i+1] {
			case 't':
				b.WriteByte('\t')
				i++
				continue
			case 'n':
				b.WriteByte('\n')
				i++
				continue
			case 'r':
				b.WriteByte('\r')
				i++
				continue
			case '\\':
				b.WriteByte('\\')
				i++
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}
