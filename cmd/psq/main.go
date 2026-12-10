// Command psq is the local Photo Sequence tool: create, ingest, browse,
// export and verify PSQ archives, scan directories of capture files and run
// the bounded-memory middle preview.
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
	"strings"
	"time"

	"photoseries/internal/psq"
)

const version = "1.0.0"

func main() {
	os.Exit(run(os.Args[1:]))
}

// exitError carries a process exit code while still allowing the command to
// print its normal output first.
type exitError struct {
	code int
	err  error
}

func (e *exitError) Error() string { return e.err.Error() }

func exitf(code int, format string, args ...any) error {
	return &exitError{code: code, err: fmt.Errorf(format, args...)}
}

func run(args []string) int {
	if len(args) == 0 {
		usage(os.Stdout)
		return 1
	}
	cmd, rest := args[0], args[1:]
	var err error
	switch cmd {
	case "version":
		fmt.Printf("psq %s (format %s v%d)\n", version, psq.Magic, psq.FormatVersion)
		return 0
	case "new":
		err = cmdNew(rest)
	case "add":
		err = cmdAdd(rest)
	case "ingest":
		err = cmdIngest(rest)
	case "list":
		err = cmdList(rest)
	case "get":
		err = cmdGet(rest)
	case "export":
		err = cmdExport(rest)
	case "preview":
		err = cmdPreview(rest)
	case "scan":
		err = cmdScan(rest)
	case "verify":
		err = cmdVerify(rest)
	case "-h", "--help", "help":
		usage(os.Stdout)
		return 0
	default:
		fmt.Fprintf(os.Stderr, "psq: unknown command %q\n\n", cmd)
		usage(os.Stderr)
		return 1
	}
	if err != nil {
		var ee *exitError
		if errors.As(err, &ee) {
			if ee.err != nil && ee.err.Error() != "" {
				fmt.Fprintf(os.Stderr, "psq: %s\n", ee.err)
			}
			return ee.code
		}
		fmt.Fprintf(os.Stderr, "psq: %v\n", err)
		return 1
	}
	return 0
}

func usage(w io.Writer) {
	fmt.Fprint(w, `psq — 本地实验照片序列格式工具

用法:
  psq version
  psq new     --archive <a.psq> --shoot <拍摄ID> [--created-at <RFC3339>] [--note <说明>]
  psq add     --archive <a.psq> --file <照片> [--seq N] [--photo-id ID]
              [--type <mime>] [--anno key=value]... [--shoot <ID> --created-at T]
  psq ingest  --archive <a.psq> (--manifest <m.json> | --dir <目录>)
              [--seqs 1-6,8] [--shoot <ID>] [--created-at T] [--json]
  psq list    --archive <a.psq> [--json]
  psq get     --archive <a.psq> --seq N [--out <文件> | --stdout]
  psq get     --collection <目录> --shoot <拍摄ID> --seq N [--out <文件> | --stdout]
  psq export  --archive <a.psq> --out <目录> [--seqs 1-6,8]
  psq preview --archive <a.psq> --middle 3 --out <目录> [--json]
  psq scan    (--dir <目录> | <file.psq>...) [--json]
  psq verify  --archive <a.psq> [--json]

说明:
  编号 = 记录里显式保存的拍摄内序号，只增不改；半张记录不会提交、不占编号。
  重发同一张按 photo_id / seq / SHA-256 去重；未知说明原样保留并标记。
  scan 逐文件处理，单个文件损坏只记录带拍摄ID和字节范围的诊断，随后继续下一份。
`)
}

func newFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet("psq "+name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	return fs
}

func parseTimeFlag(s string) time.Time {
	if s == "" {
		return time.Time{}
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t
	}
	if t, err := time.Parse("2006-01-02 15:04:05", s); err == nil {
		return t
	}
	return time.Time{}
}

func printJSON(v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	_, err = os.Stdout.Write(append(b, '\n'))
	return err
}

func annoFlags(fs *flag.FlagSet) *stringSlice {
	var annos stringSlice
	fs.Var(&annos, "anno", "annotation key=value (repeatable; unknown keys are preserved)")
	return &annos
}

type stringSlice []string

func (s *stringSlice) String() string { return strings.Join(*s, ",") }
func (s *stringSlice) Set(v string) error {
	*s = append(*s, v)
	return nil
}

func parseAnnos(items []string) ([]psq.KV, error) {
	var out []psq.KV
	for _, it := range items {
		k, v, ok := strings.Cut(it, "=")
		if !ok || k == "" {
			return nil, fmt.Errorf("invalid --anno %q, expected key=value", it)
		}
		out = append(out, psq.KV{Key: k, Value: v})
	}
	return out, nil
}

func seqListFromFilter(filter map[uint64]bool) []uint64 {
	if filter == nil {
		return nil
	}
	out := make([]uint64, 0, len(filter))
	for s := range filter {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// ---- new -------------------------------------------------------------------

func cmdNew(args []string) error {
	fs := newFlagSet("new")
	archive := fs.String("archive", "", "archive path (required)")
	shoot := fs.String("shoot", "", "shoot id (required)")
	created := fs.String("created-at", "", "creation time RFC3339 (default: now)")
	note := fs.String("note", "", "shoot note")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *archive == "" || *shoot == "" {
		return exitf(1, "--archive and --shoot are required")
	}
	ct := parseTimeFlag(*created)
	if ct.IsZero() {
		ct = time.Now().UTC()
	}
	st, err := psq.CreateStore(*archive, *shoot, ct, *note)
	if err != nil {
		return err
	}
	if err := st.Close(); err != nil {
		return err
	}
	fmt.Printf("created %s (shoot %s)\n", *archive, *shoot)
	return nil
}

// ---- add -------------------------------------------------------------------

func cmdAdd(args []string) error {
	fs := newFlagSet("add")
	archive := fs.String("archive", "", "archive path (required)")
	file := fs.String("file", "", "photo file (required)")
	seq := fs.Uint64("seq", 0, "shoot-local sequence (0 = auto next)")
	photoID := fs.String("photo-id", "", "stable photo identity (default derived)")
	contentType := fs.String("type", "", "MIME content type")
	shoot := fs.String("shoot", "", "shoot id when creating the archive")
	created := fs.String("created-at", "", "creation time when creating the archive")
	annos := annoFlags(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *archive == "" || *file == "" {
		return exitf(1, "--archive and --file are required")
	}
	kv, err := parseAnnos(*annos)
	if err != nil {
		return exitf(1, "%v", err)
	}
	ct := parseTimeFlag(*created)
	if ct.IsZero() {
		ct = time.Now().UTC()
	}
	st, err := psq.OpenOrCreateStore(*archive, *shoot, ct)
	if err != nil {
		return err
	}
	defer st.Close()

	f, err := os.Open(*file)
	if err != nil {
		return err
	}
	defer f.Close()
	out, err := st.Add(psq.PhotoInput{Reader: f}, psq.AddOptions{
		Seq: *seq, PhotoID: *photoID, ContentType: *contentType, Annotations: kv,
	})
	if err != nil {
		return err
	}
	if err := st.Sync(); err != nil {
		return err
	}
	return printJSON(map[string]any{"outcome": out})
}

// ---- ingest ----------------------------------------------------------------

func cmdIngest(args []string) error {
	fs := newFlagSet("ingest")
	archive := fs.String("archive", "", "archive path (required)")
	manifest := fs.String("manifest", "", "manifest JSON describing the batch")
	dir := fs.String("dir", "", "directory of numbered photo files")
	seqsExpr := fs.String("seqs", "", "optional subset, e.g. 1-6,8")
	shoot := fs.String("shoot", "", "shoot id when creating the archive from --dir")
	created := fs.String("created-at", "", "creation time when creating the archive")
	asJSON := fs.Bool("json", false, "print machine-readable report")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *archive == "" || (*manifest == "" && *dir == "") {
		return exitf(1, "--archive and one of --manifest/--dir are required")
	}
	filter, err := psq.ParseSeqFilter(*seqsExpr)
	if err != nil {
		return exitf(1, "%v", err)
	}

	var st *psq.Store
	if *manifest != "" {
		m, err := psq.LoadManifest(*manifest)
		if err != nil {
			return err
		}
		ct := m.CreatedAtTime()
		if ct.IsZero() {
			ct = parseTimeFlag(*created)
		}
		if ct.IsZero() {
			ct = time.Now().UTC()
		}
		st, err = psq.OpenOrCreateStore(*archive, m.ShootID, ct)
		if err != nil {
			return err
		}
		defer st.Close()
		rep, err := psq.IngestManifest(st, *manifest, filter)
		if err != nil {
			return err
		}
		_ = st.Sync()
		return emitIngestReport(rep, *asJSON)
	}

	ct := parseTimeFlag(*created)
	if ct.IsZero() {
		ct = time.Now().UTC()
	}
	st, err = psq.OpenOrCreateStore(*archive, *shoot, ct)
	if err != nil {
		return err
	}
	defer st.Close()
	rep, err := psq.IngestDirectory(st, *dir, filter)
	if err != nil {
		return err
	}
	_ = st.Sync()
	return emitIngestReport(rep, *asJSON)
}

func emitIngestReport(rep *psq.IngestReport, asJSON bool) error {
	if asJSON {
		if err := printJSON(rep); err != nil {
			return err
		}
	} else {
		for _, it := range rep.Items {
			switch it.Status {
			case "added":
				fmt.Printf("ADD  #%06d %s %d bytes %s\n", it.Seq, it.PhotoID, it.Size, it.SHA256[:12])
			case "duplicate":
				fmt.Printf("DUP  #%06d %s (%s) unchanged\n", it.Seq, it.PhotoID, it.Reason)
			case "failed":
				fmt.Printf("FAIL %s #%d: %s\n", it.File, it.Seq, it.Error)
			}
		}
		fmt.Printf("summary: added=%d duplicate=%d failed=%d\n", rep.Added, rep.Duplicated, rep.Failed)
		for _, d := range rep.Diagnostics {
			if d.Severity == psq.SeverityError {
				fmt.Fprintf(os.Stderr, "WARN %s\n", d.Error())
			}
		}
	}
	if rep.Failed > 0 {
		return exitf(2, "ingest completed with %d failed item(s)", rep.Failed)
	}
	return nil
}

// ---- list ------------------------------------------------------------------

func cmdList(args []string) error {
	fs := newFlagSet("list")
	archive := fs.String("archive", "", "archive path (required)")
	asJSON := fs.Bool("json", false, "print machine-readable listing")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *archive == "" {
		return exitf(1, "--archive is required")
	}
	a, err := psq.OpenArchive(*archive)
	if err != nil {
		return err
	}
	defer a.Close()
	recs := a.Records()
	if *asJSON {
		out := map[string]any{
			"archive":     *archive,
			"shoot_id":    a.Header().ShootID,
			"records":     recs,
			"diagnostics": a.Diagnostics(),
		}
		if err := printJSON(out); err != nil {
			return err
		}
	} else {
		fmt.Printf("shoot=%s archive=%s photos=%d\n", a.Header().ShootID, *archive, len(recs))
		fmt.Printf("%-8s %-28s %-24s %12s  %s\n", "seq", "photo_id", "type", "size", "sha256")
		for _, r := range recs {
			sha := r.SHA256
			if len(sha) >= 12 {
				sha = sha[:12]
			}
			anns := make([]string, 0, len(r.Annotations)+len(r.UnknownAnnotations))
			for _, kv := range r.Annotations {
				anns = append(anns, kv.Key+"="+kv.Value)
			}
			for _, kv := range r.UnknownAnnotations {
				anns = append(anns, "?"+kv.Key+"="+kv.Value)
			}
			fmt.Printf("%-8d %-28s %-24s %12d  %s %s\n", r.Seq, truncate(r.PhotoID, 28),
				truncate(r.ContentType, 24), r.Size, sha, strings.Join(anns, " "))
		}
		for _, d := range a.Diagnostics() {
			fmt.Fprintf(os.Stderr, "%s\n", d.Error())
		}
	}
	if a.ScanResult().HasErrors() {
		return exitf(2, "listing recovered %d record(s) but the archive has structural diagnostics", len(recs))
	}
	return nil
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n-1] + "…"
}

// ---- get -------------------------------------------------------------------

func cmdGet(args []string) error {
	fs := newFlagSet("get")
	archive := fs.String("archive", "", "archive path")
	collection := fs.String("collection", "", "collection directory of *.psq files")
	shoot := fs.String("shoot", "", "shoot id when using --collection")
	seq := fs.Uint64("seq", 0, "sequence number (required)")
	out := fs.String("out", "", "output file (use - for stdout)")
	toStdout := fs.Bool("stdout", false, "write raw bytes to stdout")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *seq == 0 {
		return exitf(1, "--seq is required")
	}
	if *archive == "" && *collection == "" {
		return exitf(1, "--archive or --collection is required")
	}

	var rec *psq.Record
	var exporter func(io.Writer) error
	var closer func() error
	if *collection != "" {
		if *shoot == "" {
			return exitf(1, "--shoot is required when using --collection")
		}
		coll, err := psq.OpenCollection(*collection)
		if err != nil {
			return err
		}
		defer coll.Close()
		r, a, ok := coll.Photo(*shoot, *seq)
		if !ok {
			return exitf(1, "photo shoot=%q seq=%d not found", *shoot, *seq)
		}
		rec = r
		exporter = func(w io.Writer) error { return a.ExportTo(r, w) }
		closer = func() error { return nil }
	} else {
		a, err := psq.OpenArchive(*archive)
		if err != nil {
			return err
		}
		defer a.Close()
		r, ok := a.RecordBySeq(*seq)
		if !ok {
			return exitf(1, "sequence %d not found in %s", *seq, *archive)
		}
		rec = r
		exporter = func(w io.Writer) error { return a.ExportTo(r, w) }
		closer = a.Close
	}
	_ = closer

	if *toStdout || *out == "-" {
		if err := exporter(os.Stdout); err != nil {
			return err
		}
		return nil
	}
	if *out == "" {
		return exitf(1, "--out <file> or --stdout is required")
	}
	f, err := os.OpenFile(*out, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if err := exporter(f); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return printJSON(map[string]any{
		"seq": rec.Seq, "photo_id": rec.PhotoID, "file": *out,
		"size": rec.Size, "sha256": rec.SHA256,
	})
}

// ---- export ----------------------------------------------------------------

func cmdExport(args []string) error {
	fs := newFlagSet("export")
	archive := fs.String("archive", "", "archive path (required)")
	outDir := fs.String("out", "", "output directory (required)")
	seqsExpr := fs.String("seqs", "", "sequences to export, e.g. 1-6; default all")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *archive == "" || *outDir == "" {
		return exitf(1, "--archive and --out are required")
	}
	filter, err := psq.ParseSeqFilter(*seqsExpr)
	if err != nil {
		return exitf(1, "%v", err)
	}
	a, err := psq.OpenArchive(*archive)
	if err != nil {
		return err
	}
	defer a.Close()
	rep, err := a.ExportDir(*outDir, seqListFromFilter(filter))
	if err != nil {
		return err
	}
	return printJSON(rep)
}

// ---- preview ---------------------------------------------------------------

func cmdPreview(args []string) error {
	fs := newFlagSet("preview")
	archive := fs.String("archive", "", "archive path (required)")
	middle := fs.Int("middle", 3, "number of central photos to preview")
	outDir := fs.String("out", "", "output directory (required)")
	asJSON := fs.Bool("json", true, "print JSON report (default)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *archive == "" || *outDir == "" {
		return exitf(1, "--archive and --out are required")
	}
	a, err := psq.OpenArchive(*archive)
	if err != nil {
		return err
	}
	defer a.Close()
	res, err := a.PreviewMiddle(*middle, *outDir)
	if err != nil {
		return err
	}
	report := map[string]any{
		"preview":        res,
		"peak_rss_bytes": psq.PeakRSSBytes(),
		"note":           "preview streams payloads through one 1 MiB buffer; index is metadata-only",
	}
	if *asJSON {
		return printJSON(report)
	}
	fmt.Printf("previewed middle %d photos (#%d..#%d) -> %s; peak RSS %d bytes\n",
		res.MiddleCount, res.FirstSeq, res.LastSeq, res.Dir, report["peak_rss_bytes"])
	return nil
}

// ---- scan ------------------------------------------------------------------

func cmdScan(args []string) error {
	fs := newFlagSet("scan")
	dir := fs.String("dir", "", "directory containing *.psq files")
	asJSON := fs.Bool("json", false, "print machine-readable report")
	if err := fs.Parse(args); err != nil {
		return err
	}
	paths := fs.Args()
	var report *psq.ScanReport
	if *dir != "" {
		r, err := psq.ScanDirectory(*dir)
		if err != nil {
			return err
		}
		report = r
	} else if len(paths) > 0 {
		report = psq.ScanPaths(paths)
	} else {
		return exitf(1, "provide --dir <directory> or one or more .psq file paths")
	}
	if *asJSON {
		if err := printJSON(report); err != nil {
			return err
		}
	} else {
		for _, f := range report.Files {
			if f.ScanError != "" {
				fmt.Printf("FILE %s OPEN-ERROR %s\n", f.Path, f.ScanError)
				continue
			}
			fmt.Printf("FILE %s shoot=%s records=%d diagnostics=%d bytes=%d\n",
				f.Path, f.ShootID, len(f.Records), len(f.Diagnostics), f.BytesRead)
			for _, r := range f.Records {
				fmt.Printf("  #%06d %s %d bytes %s\n", r.Seq, r.PhotoID, r.Size, r.SHA256[:min12(r.SHA256)])
			}
			for _, d := range f.Diagnostics {
				fmt.Fprintf(os.Stderr, "  %s\n", d.Error())
			}
		}
		fmt.Printf("summary: healthy=%d damaged=%d records=%d\n",
			report.HealthyFiles, report.DamagedFiles, report.Records)
	}
	if report.DamagedFiles > 0 {
		return exitf(2, "scan found %d damaged file(s); all files were still processed", report.DamagedFiles)
	}
	return nil
}

func min12(s string) int {
	if len(s) < 12 {
		return len(s)
	}
	return 12
}

// ---- verify ----------------------------------------------------------------

func cmdVerify(args []string) error {
	fs := newFlagSet("verify")
	archive := fs.String("archive", "", "archive path (required)")
	asJSON := fs.Bool("json", false, "print machine-readable report")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *archive == "" {
		return exitf(1, "--archive is required")
	}
	res, err := psq.ScanFile(*archive, psq.DefaultScanOptions())
	if err != nil {
		return err
	}
	if *asJSON {
		if err := printJSON(res); err != nil {
			return err
		}
	} else {
		fmt.Printf("verify %s: shoot=%v records=%d diagnostics=%d bytes=%d\n",
			*archive, shootIDOrEmpty(res.Header), len(res.Records), len(res.Diagnostics), res.BytesRead)
		for _, d := range res.Diagnostics {
			fmt.Fprintf(os.Stderr, "%s\n", d.Error())
		}
		if !res.HasErrors() {
			fmt.Println("OK: all blocks and record hashes verified")
		}
	}
	if res.HasErrors() {
		return exitf(2, "verify found %d error diagnostic(s)", len(res.ErrorDiagnostics()))
	}
	return nil
}

func shootIDOrEmpty(h *psq.Header) string {
	if h == nil {
		return ""
	}
	return h.ShootID
}
