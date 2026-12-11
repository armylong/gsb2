package main

import (
	"encoding/csv"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"strconv"
	"strings"

	"ohist/internal/archive"
)

func main() {
	if len(os.Args) < 2 {
		usage()
	}
	cmd := os.Args[1]
	args := os.Args[2:]
	switch cmd {
	case "publish":
		cmdPublish(args)
	case "retract":
		cmdRetract(args)
	case "get":
		cmdGet(args)
	case "page":
		cmdPage(args)
	case "export":
		cmdExport(args)
	case "versions":
		cmdVersions(args)
	case "stats":
		cmdStats(args)
	case "merge":
		cmdMerge(args)
	case "checkpoint":
		cmdCheckpoint(args)
	case "help", "-h", "--help":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n\n", cmd)
		usage()
	}
}

func usage() {
	fmt.Fprint(os.Stderr, `ohist - offline oral-history archive CLI

commands:
  publish    -dir DIR -biz ID -file excerpts.json
  retract    -dir DIR -biz ID -ivc 12,14
  get        -dir DIR -version N -id N
  page       -dir DIR -version N [-cursor C] [-limit 50]
  export     -dir DIR -version N [-format json|csv] [-o FILE]
  versions   -dir DIR
  stats      -dir DIR
  merge      -dir DIR          force one compaction pass
  checkpoint -dir DIR          force a checkpoint/WAL rotation

excerpts.json is an array of {"id","interviewee_id","interviewee_name","group","text"}.
`)
	os.Exit(2)
}

func openStore(fs *flag.FlagSet) *archive.Store {
	dir := fs.Lookup("dir").Value.String()
	retain := fs.Lookup("retain").Value.String()
	n, _ := strconv.Atoi(retain)
	opts := archive.Options{RetainVersions: n}
	s, err := archive.Open(dir, opts)
	if err != nil {
		fatal("open %s: %v", dir, err)
	}
	return s
}

func fatal(format string, a ...any) {
	fmt.Fprintf(os.Stderr, format+"\n", a...)
	os.Exit(1)
}

func newFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ExitOnError)
	fs.String("dir", "", "archive directory (required)")
	fs.Int("retain", 8, "versions to retain")
	return fs
}

func mustDir(fs *flag.FlagSet) {
	if fs.Lookup("dir").Value.String() == "" {
		fatal("-dir is required")
	}
}

func cmdPublish(args []string) {
	fs := newFlagSet("publish")
	biz := fs.String("biz", "", "business id (required)")
	file := fs.String("file", "", "excerpts JSON file (required)")
	_ = fs.Parse(args)
	mustDir(fs)
	if *biz == "" || *file == "" {
		fatal("-biz and -file are required")
	}
	f, err := os.Open(*file)
	if err != nil {
		fatal("%v", err)
	}
	var items []archive.Excerpt
	if err := json.NewDecoder(f).Decode(&items); err != nil {
		f.Close()
		fatal("decode %s: %v", *file, err)
	}
	f.Close()
	s := openStore(fs)
	defer s.Close()
	res, err := s.Publish(*biz, items)
	if err != nil {
		fatal("publish: %v", err)
	}
	printJSON(res)
}

func cmdRetract(args []string) {
	fs := newFlagSet("retract")
	biz := fs.String("biz", "", "business id (required)")
	ivc := fs.String("ivc", "", "comma separated interviewee ids (required)")
	_ = fs.Parse(args)
	mustDir(fs)
	if *biz == "" || *ivc == "" {
		fatal("-biz and -ivc are required")
	}
	ids, err := parseInts(*ivc)
	if err != nil {
		fatal("%v", err)
	}
	s := openStore(fs)
	defer s.Close()
	res, err := s.Retract(*biz, ids)
	if err != nil {
		fatal("retract: %v", err)
	}
	printJSON(res)
}

func cmdGet(args []string) {
	fs := newFlagSet("get")
	ver := fs.Uint64("version", 0, "version number (0 = latest)")
	id := fs.Int64("id", 0, "excerpt id (required)")
	_ = fs.Parse(args)
	mustDir(fs)
	if *id <= 0 {
		fatal("-id is required and must be positive")
	}
	s := openStore(fs)
	defer s.Close()
	e, err := s.Get(*ver, *id)
	if err != nil {
		fatal("get: %v", err)
	}
	printJSON(e)
}

func cmdPage(args []string) {
	fs := newFlagSet("page")
	ver := fs.Uint64("version", 0, "version number (0 = latest)")
	cursor := fs.String("cursor", "", "continuation cursor")
	limit := fs.Int("limit", 50, "page size")
	_ = fs.Parse(args)
	mustDir(fs)
	s := openStore(fs)
	defer s.Close()
	pg, err := s.Page(*ver, *cursor, *limit)
	if err != nil {
		fatal("page: %v", err)
	}
	printJSON(pg)
}

func cmdExport(args []string) {
	fs := newFlagSet("export")
	ver := fs.Uint64("version", 0, "version number (0 = latest)")
	format := fs.String("format", "json", "json|csv")
	out := fs.String("o", "", "output file (default stdout)")
	_ = fs.Parse(args)
	mustDir(fs)
	s := openStore(fs)
	defer s.Close()
	var w *os.File
	if *out == "" {
		w = os.Stdout
	} else {
		f, err := os.Create(*out)
		if err != nil {
			fatal("%v", err)
		}
		defer f.Close()
		w = f
	}
	switch strings.ToLower(*format) {
	case "json":
		var total int64
		sum := map[string]any{}
		ex := []archive.Excerpt{}
		if _, err := s.ExportAll(*ver, func(e *archive.Excerpt, g string) error {
			ex = append(ex, *e)
			total++
			return nil
		}); err != nil {
			fatal("export: %v", err)
		}
		sum["excerpts"] = ex
		sum["exported_total"] = total
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		enc.SetEscapeHTML(false)
		_ = enc.Encode(sum)
	case "csv":
		cw := csv.NewWriter(w)
		_ = cw.Write([]string{"id", "interviewee_id", "interviewee_name", "group", "text"})
		var total int64
		if _, err := s.ExportAll(*ver, func(e *archive.Excerpt, g string) error {
			total++
			return cw.Write([]string{
				strconv.FormatInt(e.ID, 10), strconv.FormatInt(e.IntervieweeID, 10),
				e.IntervieweeName, e.Group, e.Text,
			})
		}); err != nil {
			fatal("export: %v", err)
		}
		cw.Flush()
		_ = total
	default:
		fatal("unknown format %q", *format)
	}
}

func cmdVersions(args []string) {
	fs := newFlagSet("versions")
	_ = fs.Parse(args)
	mustDir(fs)
	s := openStore(fs)
	defer s.Close()
	printJSON(map[string]any{"versions": s.ListVersions()})
}

func cmdStats(args []string) {
	fs := newFlagSet("stats")
	_ = fs.Parse(args)
	mustDir(fs)
	s := openStore(fs)
	defer s.Close()
	printJSON(s.Stats())
}

func cmdMerge(args []string) {
	fs := newFlagSet("merge")
	_ = fs.Parse(args)
	mustDir(fs)
	s := openStore(fs)
	defer s.Close()
	if err := s.MergeNow(); err != nil {
		fatal("merge: %v", err)
	}
	printJSON(s.Stats())
}

func cmdCheckpoint(args []string) {
	fs := newFlagSet("checkpoint")
	_ = fs.Parse(args)
	mustDir(fs)
	s := openStore(fs)
	defer s.Close()
	if err := s.CheckpointNow(); err != nil {
		fatal("checkpoint: %v", err)
	}
	printJSON(s.Stats())
}

func printJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func parseInts(s string) ([]int64, error) {
	parts := strings.Split(s, ",")
	out := make([]int64, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		n, err := strconv.ParseInt(p, 10, 64)
		if err != nil {
			return nil, fmt.Errorf("bad id %q", p)
		}
		out = append(out, n)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no ids given")
	}
	return out, nil
}
