// Package app 串起“流式读取 -> 解析 -> 存储 -> 展开复核 -> 逐卷交付”。
//
// 交付边界：每读到“卷尾”且该卷各行宽度复核通过，立刻输出整卷结果，
// 不必等待后续卷；之后任何错误都不会改动已交出的结果。被截断的卷只
// 报“未完成”，不输出织行；其后的下一卷仍能独立核对。
package app

import (
	"bufio"
	"fmt"
	"io"
	"os"

	"colcheck/internal/parse"
	"colcheck/internal/store"
	"colcheck/internal/stream"
	"colcheck/internal/weave"
)

// Config 控制一次复核运行。
type Config struct {
	Input       io.Reader
	Output      io.Writer
	Diag        io.Writer
	ChunkSize   int    // 底层读取块大小；任意正整数结果都应一致
	SpoolDir    string // 磁盘假脱机目录，空值用系统临时目录
	SummaryOnly bool   // 只输出每卷汇总，不逐条输出织行
}

// Stats 是一次运行的计数汇总。
type Stats struct {
	Rolls       int
	Completed   int
	Unfinished  int
	Failed      int
	TotalRows   int64
	MaxRowsRoll int
	DiagCount   int
}

type activeRoll struct {
	meta     *parse.RollMeta
	st       store.Store
	complete bool
}

// Runner 实现 parse.Handler 并持有运行态。
type Runner struct {
	cfg     Config
	out     *bufio.Writer
	diag    *bufio.Writer
	cur     *activeRoll
	st      Stats
	maxRows int64
}

// Run 执行完整复核，返回汇总与可能的底层 IO 错误。
func Run(cfg Config) (Stats, error) {
	r := &Runner{
		cfg:  cfg,
		out:  bufio.NewWriterSize(cfg.Output, 32*1024),
		diag: bufio.NewWriterSize(cfg.Diag, 8*1024),
	}
	sr := stream.NewReader(cfg.Input, cfg.ChunkSize)
	parser := parse.NewParser(sr, r, 200)
	err := parser.Run()
	flushErr := r.out.Flush()
	if err == nil {
		err = flushErr
	}
	diagErr := r.diag.Flush()
	if err == nil {
		err = diagErr
	}
	return r.st, err
}

func (r *Runner) BeginRoll(number int, pos parse.Pos) {
	r.st.Rolls++
	r.cur = &activeRoll{
		meta: &parse.RollMeta{Number: number, Colors: map[string]string{}, Start: pos},
		st:   store.New(r.cfg.SpoolDir),
	}
}

func (r *Runner) Width(w int64, pos parse.Pos) { r.cur.meta.HasWidth = true; r.cur.meta.Width = w }

func (r *Runner) Color(alias, full string, pos parse.Pos) {
	r.cur.meta.Colors[alias] = full
}

func (r *Runner) Note(text string, pos parse.Pos) {
	r.cur.meta.Notes = append(r.cur.meta.Notes, text)
}

func (r *Runner) Row(id int64, dir string, segs []parse.Segment, pos parse.Pos) {
	r.cur.st.AppendRow(dir, segs, pos)
}

func (r *Runner) Begin(id int64, kind parse.Kind, times int64, pos parse.Pos) {
	r.cur.st.AppendBegin(kind, times, pos)
}

func (r *Runner) End(endID, beginID, subRows, totalRows int64, kind parse.Kind, times int64, pos parse.Pos) {
	r.cur.st.AppendEnd(endID, beginID, subRows, totalRows, kind, times, pos)
}

func (r *Runner) Error(d parse.Diagnostic) {
	r.st.DiagCount++
	fmt.Fprintf(r.diag, "诊断 %s\n", d.String())
}

func (r *Runner) EndRoll(pos parse.Pos, complete bool) {
	ar := r.cur
	r.cur = nil
	meta := ar.meta
	ar.complete = complete
	defer ar.st.Close()

	fmt.Fprintf(r.out, "==== 卷 %d ====\n", meta.Number)
	for _, note := range meta.Notes {
		fmt.Fprintf(r.out, "说明: %s\n", note)
	}
	if !complete {
		// 截断卷：只报未完成，不输出任何织行结果。
		r.st.Unfinished++
		fmt.Fprintln(r.out, "状态: 未完成（清单在本卷结束前中断或重复区未收尾）")
		r.emitDiags(meta.Diag)
		fmt.Fprintln(r.out)
		_ = r.out.Flush()
		return
	}

	// 宽度与色名登记先整体复核；有错则该卷判失败，不输出织行。
	widthDiags := weave.CheckWidths(ar.st, meta.Width, meta.HasWidth, meta.Colors, meta.Start)
	for _, d := range widthDiags {
		fmt.Fprintf(r.diag, "诊断 %s\n", d.String())
		r.st.DiagCount++
	}
	if len(meta.Diag) > 0 || len(widthDiags) > 0 {
		r.st.Failed++
		fmt.Fprintln(r.out, "状态: 错误（见诊断，未输出织行）")
		r.emitDiags(meta.Diag)
		for _, d := range widthDiags {
			fmt.Fprintf(r.out, "诊断: %s\n", d.String())
		}
		fmt.Fprintln(r.out)
		_ = r.out.Flush()
		return
	}

	// 通过复核：流式展开并逐行交付，常驻内存与总行数无关。
	r.st.Completed++
	fmt.Fprintln(r.out, "状态: 完成")
	var rowCount int64
	emitErr := weave.Walk(ar.st, meta.Colors, func(row weave.Row) error {
		rowCount++
		if r.cfg.SummaryOnly {
			return nil
		}
		fmt.Fprintf(r.out, "织行 %d 开工边=%s 换边次数=%d 源=%s\n",
			row.No, row.StartSide, row.Flips, row.Src.String())
		for _, sg := range row.Segs {
			fmt.Fprintf(r.out, "  色段 %d 列%d-%d 宽%d %s(%s)\n",
				sg.Index, sg.From, sg.To, sg.Width, sg.Name, sg.Full)
		}
		return nil
	})
	if emitErr != nil {
		// 存储层故障属于运行错误：标注后继续交给上层返回。
		fmt.Fprintf(r.diag, "诊断 卷%d 展开失败: %v\n", meta.Number, emitErr)
	}
	r.st.TotalRows += rowCount
	if rowCount > r.maxRows {
		r.maxRows = rowCount
		r.st.MaxRowsRoll = meta.Number
	}
	fmt.Fprintf(r.out, "织行数: %d\n", rowCount)
	fmt.Fprintln(r.out)
	// 立刻冲刷：下游校样工具无需等待下一卷就能拿到本卷完整结果。
	_ = r.out.Flush()
}

func (r *Runner) emitDiags(diags []parse.Diagnostic) {
	for _, d := range diags {
		fmt.Fprintf(r.out, "诊断: %s\n", d.String())
	}
}

// RunFile 是给命令行用的便捷封装。
func RunFile(path string, cfg Config) (Stats, error) {
	if path == "" || path == "-" {
		cfg.Input = os.Stdin
	} else {
		f, err := os.Open(path)
		if err != nil {
			return Stats{}, err
		}
		defer f.Close()
		cfg.Input = f
	}
	if cfg.Output == nil {
		cfg.Output = os.Stdout
	}
	if cfg.Diag == nil {
		cfg.Diag = os.Stderr
	}
	return Run(cfg)
}
