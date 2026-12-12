// Command mosaic is the offline read/write tool for the mosaic workshop
// package format.
//
// Usage:
//
//	mosaic list     -f package.mpk [--json] [--strict]
//	mosaic extract  -f package.mpk -i N [-x X -y Y -w W -h H] [-o out] [--format txt|raw]
//	mosaic verify   -f package.mpk [--rewrite new.mpk] [--json]
//	mosaic import   -i old.txt -o new.mpk
//	mosaic export   -f package.mpk [-o out.txt] [--mode final|source]
//	mosaic gen      -o big.mpk --spec 20000x2000:seed=1:patches=2000,...
//	mosaic fixture  [--out examples]
//	mosaic batch    -d dir
package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"mosaic/internal/mosaic"
)

func main() {
	// Defense in depth: malformed inputs must produce a diagnostic and a
	// non-zero exit, never a raw Go panic trace.
	defer func() {
		if r := recover(); r != nil {
			fmt.Fprintf(os.Stderr, "mosaic: 遇到未预期的输入问题，已中止: %v\n", r)
			os.Exit(2)
		}
	}()
	os.Exit(run(os.Args[1:]))
}

// samePath reports whether two paths refer to the same file (absolute path
// comparison plus os.SameFile for existing files), preventing an output
// path from truncating the input package.
func samePath(a, b string) bool {
	ca, ea := filepath.Abs(filepath.Clean(a))
	cb, eb := filepath.Abs(filepath.Clean(b))
	if ea == nil && eb == nil && ca == cb {
		return true
	}
	if fa, errA := os.Stat(a); errA == nil {
		if fb, errB := os.Stat(b); errB == nil && os.SameFile(fa, fb) {
			return true
		}
	}
	return false
}

func run(args []string) int {
	if len(args) == 0 {
		usage(os.Stdout)
		return 0
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "-h", "--help", "help":
		usage(os.Stdout)
		return 0
	case "list":
		return cmdList(rest)
	case "extract":
		return cmdExtract(rest)
	case "verify":
		return cmdVerify(rest)
	case "import":
		return cmdImport(rest)
	case "export":
		return cmdExport(rest)
	case "gen":
		return cmdGen(rest)
	case "fixture":
		return cmdFixture(rest)
	case "batch":
		return cmdBatch(rest)
	default:
		fmt.Fprintf(os.Stderr, "未知子命令: %s\n\n", cmd)
		usage(os.Stderr)
		return 1
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `镶嵌画图案包离线读写工具 mosaic `+mosaic.ToolVersion+`

用法:
  mosaic list     -f 包.mpk [--json] [--strict]
      列出包内每一幅图；损坏的幅给出“第几幅的哪段”，并自动跳到下一幅。
  mosaic extract  -f 包.mpk -i 幅序号 [--x0 X --y0 Y --w W --h H]
                  [-o 输出] [--format txt|raw]
      只取一幅或其中一块区域；raw 输出为小端 uint32，大小恰为 宽*高*4。
      不带区域参数时取整幅。换色按记录顺序覆盖，同格以最后一次有效变化为准。
  mosaic verify   -f 包.mpk [--rewrite 新包.mpk] [--json]
      全量校验所有段与 CRC，计算每幅终格指纹；加 --rewrite 时流式重写并
      回读比对，证明读写后每格编号一致、重复生成稳定。
  mosaic import   -i 旧文本.txt -o 新包.mpk
      把“一行行彩砖编号”的旧文本方言（含 @patch 局部换色行）转成二进制包。
  mosaic export   -f 包.mpk [-o 文本.txt] [--mode final|source]
      导出规范文本；final（默认）输出换色后的终格，source 保留底图行和换色记录。
  mosaic gen      -o 包.mpk --spec 'WxH[:seed=N][:patches=K],...'
      生成确定性的合成包，用于边界与内存验收（总计可超过 8000 万格）。
  mosaic fixture  [--out 目录]
      生成示例与全套损坏样本（截断/CRC/尺寸矛盾/超限声明等）。
  mosaic batch    -d 目录
      在同一进程内逐个检查目录下所有 *.mpk，单个坏包不影响后续包。

退出码: 0 成功；1 参数或用法错误；3 包内容损坏或校对不一致（诊断已打印）。
格式细节见仓库 FORMAT.md。
`)
}

// reportError prints a structured diagnostic and returns exit code 3 for
// package problems, 1 for everything else.
func reportError(err error) int {
	var pe *mosaic.Error
	if errors.As(err, &pe) {
		fmt.Fprintf(os.Stderr, "错误: %s\n", pe.Error())
		return 3
	}
	fmt.Fprintf(os.Stderr, "错误: %v\n", err)
	return 1
}

// parseFlags parses a subcommand flag set. It returns -1 on success and the
// process exit code to use when parsing failed (including -h/--help, whose
// usage is printed once by the FlagSet's Usage handler).
func parseFlags(fs *flag.FlagSet, args []string) int {
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 1
	}
	return -1
}

func newFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	fs.Usage = func() { usage(os.Stderr) }
	return fs
}

// ---------- list ----------

type listFrameJSON struct {
	Ordinal int           `json:"ordinal"`
	Offset  int64         `json:"offset"`
	Width   uint32        `json:"width,omitempty"`
	Height  uint32        `json:"height,omitempty"`
	Rows    int           `json:"rows,omitempty"`
	Patches int           `json:"patches,omitempty"`
	Status  string        `json:"status"`
	Error   *mosaic.Error `json:"error,omitempty"`
}

type listJSON struct {
	File          string          `json:"file"`
	FormatVersion uint16          `json:"format_version"`
	OK            bool            `json:"ok"`
	Images        []listFrameJSON `json:"images"`
	Warnings      []string        `json:"warnings,omitempty"`
}

func cmdList(args []string) int {
	fs := newFlagSet("list")
	file := fs.String("f", "", "包文件路径（必填）")
	jsonOut := fs.Bool("json", false, "输出 JSON")
	strict := fs.Bool("strict", false, "存在损坏帧时以退出码 3 结束")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if *file == "" {
		fmt.Fprintln(os.Stderr, "list: 缺少 -f 包文件")
		return 1
	}
	rep, _, err := mosaic.ScanPath(*file, mosaic.ScanOptions{})
	if err != nil {
		return reportError(err)
	}

	if *jsonOut {
		out := listJSON{File: rep.Path, FormatVersion: rep.Version, OK: rep.OK()}
		for _, fi := range rep.Frames {
			fj := listFrameJSON{Ordinal: fi.Ordinal, Offset: fi.Offset,
				Width: fi.Header.Width, Height: fi.Header.Height,
				Rows: fi.RowCount, Patches: fi.PatchCount}
			if fi.Err != nil {
				fj.Status = "broken"
				fj.Error = fi.Err
			} else {
				fj.Status = "ok"
			}
			out.Images = append(out.Images, fj)
		}
		for _, w := range rep.Warnings {
			out.Warnings = append(out.Warnings, w.String())
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(out); err != nil {
			return reportError(err)
		}
	} else {
		fmt.Printf("包: %s  格式版本: %d  图像数: %d  状态: %s\n",
			rep.Path, rep.Version, len(rep.Frames), map[bool]string{true: "全部可读", false: "有损坏幅"}[rep.OK()])
		for _, fi := range rep.Frames {
			if fi.Err != nil {
				fmt.Printf("  #%d 损坏 @byte=%d\n      %s\n", fi.Ordinal, fi.Offset, fi.Err.Error())
			} else {
				fmt.Printf("  #%d OK  %dx%d  行=%d 换色=%d  @byte=%d\n",
					fi.Ordinal, fi.Header.Width, fi.Header.Height, fi.RowCount, fi.PatchCount, fi.Offset)
			}
		}
		for _, w := range rep.Warnings {
			fmt.Printf("  警告: %s\n", w.String())
		}
	}
	if *strict && !rep.OK() {
		return 3
	}
	return 0
}

// ---------- extract ----------

func cmdExtract(args []string) int {
	fs := newFlagSet("extract")
	file := fs.String("f", "", "包文件路径（必填）")
	image := fs.Int("i", 0, "幅序号，从 1 开始（必填）")
	x0 := fs.Int64("x0", 0, "区域起点列（默认 0）")
	y0 := fs.Int64("y0", 0, "区域起点行（默认 0）")
	w := fs.Int64("w", 0, "区域宽（默认到右边界）")
	h := fs.Int64("h", 0, "区域高（默认到下边界）")
	outPath := fs.String("o", "", "输出文件（默认标准输出）")
	format := fs.String("format", "txt", "输出格式: txt | raw（小端 uint32）")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if *file == "" || *image < 1 {
		fmt.Fprintln(os.Stderr, "extract: 需要 -f 包文件 和 -i 幅序号")
		return 1
	}
	if *outPath != "" && samePath(*file, *outPath) {
		fmt.Fprintln(os.Stderr, "extract: -o 输出不能与 -f 输入包是同一路径，否则会覆盖原包")
		return 1
	}
	var out io.Writer = os.Stdout
	var f *os.File
	if *outPath != "" {
		var err error
		f, err = os.Create(*outPath)
		if err != nil {
			return reportError(err)
		}
		out = f
	}
	of := mosaic.FormatText
	switch strings.ToLower(*format) {
	case "txt", "text":
		of = mosaic.FormatText
	case "raw", "bin":
		of = mosaic.FormatRaw
	default:
		fmt.Fprintf(os.Stderr, "extract: 未知格式 %q（支持 txt|raw）\n", *format)
		if f != nil {
			f.Close()
			os.Remove(*outPath)
		}
		return 1
	}
	res, err := mosaic.ExtractPath(*file, *image,
		mosaic.Region{X0: *x0, Y0: *y0, W: *w, H: *h}, of, out)
	if err != nil {
		if f != nil {
			f.Close()
			os.Remove(*outPath) // never leave a partial result behind
		}
		return reportError(err)
	}
	if f != nil {
		if err := f.Close(); err != nil {
			return reportError(err)
		}
	}
	fmt.Fprintf(os.Stderr, "已取第 %d 幅区域 [%d,%d)+%dx%d，写出 %d 行 / %d 字节（%s）\n",
		res.Ordinal, res.Region.X0, res.Region.Y0, res.Region.W, res.Region.H,
		res.RowsWritten, res.Bytes, *format)
	for _, wn := range res.Warnings {
		fmt.Fprintf(os.Stderr, "警告: %s\n", wn.String())
	}
	return 0
}

// ---------- verify ----------

func cmdVerify(args []string) int {
	fs := newFlagSet("verify")
	file := fs.String("f", "", "包文件路径（必填）")
	rewrite := fs.String("rewrite", "", "把规范重写包写到该路径并回读比对")
	jsonOut := fs.Bool("json", false, "输出 JSON 报告")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if *file == "" {
		fmt.Fprintln(os.Stderr, "verify: 缺少 -f 包文件")
		return 1
	}
	if *rewrite != "" && samePath(*file, *rewrite) {
		fmt.Fprintln(os.Stderr, "verify: --rewrite 不能与 -f 输入包是同一路径")
		return 1
	}
	vr, err := mosaic.VerifyPath(*file, *rewrite)
	if err != nil {
		return reportError(err)
	}
	if *jsonOut {
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		if err := enc.Encode(vr); err != nil {
			return reportError(err)
		}
	} else {
		fmt.Print(mosaic.FormatVerifyText(vr))
	}
	if !vr.OK {
		return 3
	}
	return 0
}

// ---------- import ----------

func cmdImport(args []string) int {
	fs := newFlagSet("import")
	in := fs.String("i", "", "旧文本文件（必填）")
	out := fs.String("o", "", "输出 .mpk（必填）")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if *in == "" || *out == "" {
		fmt.Fprintln(os.Stderr, "import: 需要 -i 旧文本 和 -o 新包")
		return 1
	}
	if samePath(*in, *out) {
		fmt.Fprintln(os.Stderr, "import: -o 输出不能与 -i 输入文本是同一路径")
		return 1
	}
	rf, err := os.Open(*in)
	if err != nil {
		return reportError(err)
	}
	defer rf.Close()
	wf, err := os.Create(*out)
	if err != nil {
		return reportError(err)
	}
	rep, err := mosaic.ImportText(rf, wf)
	if cerr := wf.Close(); cerr != nil && err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(*out)
		return reportError(err)
	}
	fmt.Printf("导入完成: %s -> %s；图像 %d 幅，编号行 %d，换色记录 %d（文本 %d 行）\n",
		*in, *out, rep.Images, rep.Rows, rep.Patches, rep.Lines)
	return 0
}

// ---------- export ----------

func cmdExport(args []string) int {
	fs := newFlagSet("export")
	file := fs.String("f", "", "包文件路径（必填）")
	outPath := fs.String("o", "", "输出文本（默认标准输出）")
	mode := fs.String("mode", "final", "导出模式: final（换色后终格）| source（底图+换色记录）")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if *file == "" {
		fmt.Fprintln(os.Stderr, "export: 缺少 -f 包文件")
		return 1
	}
	if *outPath != "" && samePath(*file, *outPath) {
		fmt.Fprintln(os.Stderr, "export: -o 输出不能与 -f 输入包是同一路径，否则会覆盖原包")
		return 1
	}
	var out io.Writer = os.Stdout
	var f *os.File
	if *outPath != "" {
		var err error
		f, err = os.Create(*outPath)
		if err != nil {
			return reportError(err)
		}
		defer f.Close()
		out = f
	}
	rep, err := mosaic.ExportPath(*file, out, *mode)
	if err != nil {
		return reportError(err)
	}
	for _, fi := range rep.Frames {
		if fi.Err != nil {
			fmt.Fprintf(os.Stderr, "跳过损坏的第 %d 幅: %s\n", fi.Ordinal, fi.Err.Error())
		}
	}
	for _, w := range rep.Warnings {
		fmt.Fprintf(os.Stderr, "警告: %s\n", w.String())
	}
	if !rep.OK() {
		return 3
	}
	return 0
}

// ---------- gen ----------

func cmdGen(args []string) int {
	fs := newFlagSet("gen")
	out := fs.String("o", "", "输出 .mpk 路径（必填）")
	spec := fs.String("spec", "", "规格列表，如 20000x2000:seed=1:patches=2000,10000x4100:seed=2:patches=3000")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if *out == "" || *spec == "" {
		fmt.Fprintln(os.Stderr, "gen: 需要 -o 输出 和 --spec 规格")
		return 1
	}
	specs, err := mosaic.ParseSpecs(*spec)
	if err != nil {
		return reportError(err)
	}
	total := uint64(0)
	for _, sp := range specs {
		total += uint64(sp.Width) * uint64(sp.Height)
	}
	if err := mosaic.GenerateFile(*out, specs); err != nil {
		return reportError(err)
	}
	fmt.Printf("已生成 %s：%d 幅，总图面 %d 格（%.2f 百万格）\n",
		*out, len(specs), total, float64(total)/1e6)
	return 0
}

// ---------- fixture ----------

func cmdFixture(args []string) int {
	fs := newFlagSet("fixture")
	out := fs.String("out", "examples", "示例输出目录")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if err := mosaic.WriteExamples(*out); err != nil {
		return reportError(err)
	}
	fmt.Printf("示例与损坏样本已写入 %s/（sample.mpk、sample.legacy.txt、cases/bad-*.mpk）\n", *out)
	return 0
}

// ---------- batch ----------

func cmdBatch(args []string) int {
	fs := newFlagSet("batch")
	dir := fs.String("d", "", "包含 *.mpk 的目录（必填）")
	if code := parseFlags(fs, args); code >= 0 {
		return code
	}
	if *dir == "" {
		fmt.Fprintln(os.Stderr, "batch: 缺少 -d 目录")
		return 1
	}
	entries, err := os.ReadDir(*dir)
	if err != nil {
		return reportError(err)
	}
	var files []string
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".mpk") {
			files = append(files, filepath.Join(*dir, e.Name()))
		}
	}
	sort.Strings(files)
	if len(files) == 0 {
		fmt.Printf("目录 %s 下没有 *.mpk\n", *dir)
		return 0
	}
	badPackages := 0
	for _, path := range files {
		rep, _, err := mosaic.ScanPath(path, mosaic.ScanOptions{})
		if err != nil {
			badPackages++
			fmt.Printf("[包] %s 致命错误: %s\n", path, err)
			continue
		}
		if rep.OK() {
			fmt.Printf("[包] %s  OK  图像 %d 幅\n", path, len(rep.Frames))
			continue
		}
		badPackages++
		for _, fi := range rep.Frames {
			if fi.Err != nil {
				fmt.Printf("[包] %s  第%d幅损坏: %s\n", path, fi.Ordinal, fi.Err.Error())
			}
		}
	}
	fmt.Printf("批次完成: %d 个包，%d 个存在损坏幅；各包独立处理，互不影响\n",
		len(files), badPackages)
	if badPackages > 0 {
		return 3
	}
	return 0
}
