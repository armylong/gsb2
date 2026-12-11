package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"time"

	"pumprisk/internal/engine"
	"pumprisk/internal/model"
	"pumprisk/internal/record"
)

type commonFlags struct {
	params *string
}

func addParamsFlag(fs *flag.FlagSet) *string {
	return fs.String("params", defaultParamsPath(), "模型参数 JSON 路径（单条/批量共用）")
}

// openOutput 打开结果输出目标；"-" 表示使用 stdout。返回的 closer
// 对文件负责关闭，对 stdout 返回 nil。
func openOutput(path string, stdout io.Writer) (io.Writer, io.Closer, error) {
	if path == "" || path == "-" {
		return stdout, nil, nil
	}
	f, err := os.Create(path)
	if err != nil {
		return nil, nil, fmt.Errorf("创建输出文件 %s: %w", path, err)
	}
	return f, f, nil
}

func writeResultJSON(w io.Writer, res *record.Result) error {
	if res.Risks == nil {
		res.Risks = []model.Risk{}
	}
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	return enc.Encode(res)
}

func runSingle(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("single", flag.ContinueOnError)
	fs.SetOutput(stderr)
	paramsPath := addParamsFlag(fs)
	input := fs.String("input", "", "单条记录 JSON 文件路径，- 表示标准输入")
	output := fs.String("output", "-", "结果输出路径，- 表示标准输出")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *input == "" {
		return fmt.Errorf("single 需要 --input")
	}
	p, err := model.Load(*paramsPath)
	if err != nil {
		return err
	}

	var in io.Reader = stdin
	if *input != "-" {
		f, err := os.Open(*input)
		if err != nil {
			return fmt.Errorf("打开记录 %s: %w", *input, err)
		}
		defer f.Close()
		in = f
	}
	rec, err := record.ReadSingle(in)
	if err != nil {
		return err
	}

	out := model.Infer(p, rec.Readings(), model.State{})
	res := &record.Result{
		RecordID:       rec.RecordID,
		PumpID:         rec.PumpID,
		HorizonSeconds: p.HorizonSeconds,
		AlertThreshold: p.AlertThreshold,
		Risks:          out.Risks,
	}
	w, closer, err := openOutput(*output, stdout)
	if err != nil {
		return err
	}
	if closer != nil {
		defer closer.Close()
	}
	return writeResultJSON(w, res)
}

// runBatch 同时服务 batch 与 chaos（chaos 只是多了故障注入与报告）。
func runBatch(args []string, stdin io.Reader, stdout, stderr io.Writer, chaos bool) error {
	fs := flag.NewFlagSet(map[bool]string{true: "chaos", false: "batch"}[chaos], flag.ContinueOnError)
	fs.SetOutput(stderr)
	paramsPath := addParamsFlag(fs)
	input := fs.String("input", "", "批量记录 JSONL/JSON 路径，- 表示标准输入")
	output := fs.String("output", "-", "结果输出路径，- 表示标准输出")
	concurrency := fs.Int("concurrency", engine.DefaultConcurrency, "并发记录路数")
	segSamples := fs.Int("segment-samples", engine.DefaultSegmentSamples, "每段最大有效采样数")
	windowSamples := fs.Int64("window-samples", engine.DefaultWindowSamples, "重排窗口采样额度（内存背压）")
	format := fs.String("format", "jsonl", "输出格式: jsonl 或 json 数组")
	statsFile := fs.String("stats-file", "", "把计数与内存报告写入该 JSON 文件")

	failRecord := fs.String("fail-record", "", "chaos: 要注入失败的记录编号")
	failSegment := fs.Int("fail-segment", 0, "chaos: 要注入失败的段序号（从 0 开始）")
	reportPath := fs.String("report", "", "chaos: 故障/去重报告 JSON 路径（空则写 stderr）")

	if err := fs.Parse(args); err != nil {
		return err
	}
	if *input == "" {
		return fmt.Errorf("%s 需要 --input", fs.Name())
	}
	if *concurrency < 1 {
		return fmt.Errorf("--concurrency 必须 >= 1")
	}
	if *segSamples < 1 {
		return fmt.Errorf("--segment-samples 必须 >= 1")
	}
	if *format != "jsonl" && *format != "json" {
		return fmt.Errorf("--format 只能是 jsonl 或 json")
	}

	p, err := model.Load(*paramsPath)
	if err != nil {
		return err
	}

	var src record.Source
	if *input == "-" {
		br, err := record.OpenBatchReader(stdin)
		if err != nil {
			return err
		}
		src = br
	} else {
		br, err := record.OpenBatch(*input)
		if err != nil {
			return err
		}
		defer br.Close()
		src = br
	}

	w, closer, err := openOutput(*output, stdout)
	if err != nil {
		return err
	}
	if closer != nil {
		defer closer.Close()
	}

	var sink record.Sink
	if *format == "json" {
		sink, err = record.NewJSONArraySink(w)
		if err != nil {
			return err
		}
	} else {
		sink = record.NewJSONLSink(w)
	}

	cfg := engine.Config{
		Params:         p,
		Concurrency:    *concurrency,
		SegmentSamples: *segSamples,
		WindowSamples:  *windowSamples,
		MaxAttempts:    3,
	}

	faultInfo := map[string]any{}
	if chaos {
		if *failRecord == "" {
			return fmt.Errorf("chaos 需要 --fail-record")
		}
		faultInfo = map[string]any{
			"fail_record":  *failRecord,
			"fail_segment": *failSegment,
			"attempt":      0,
			"late_result":  true,
			"max_attempts": cfg.MaxAttempts,
		}
		fr, fsIdx := *failRecord, *failSegment
		cfg.Fault = func(t engine.Task, attempt int) engine.FaultDecision {
			if attempt == 0 && t.RecordID == fr && t.SegmentIndex == fsIdx {
				return engine.FaultDecision{Fail: true, LateResult: true}
			}
			return engine.FaultDecision{}
		}
	}

	start := time.Now()
	stats, err := engine.Run(contextBackground(), src, sink, cfg)
	wall := time.Since(start).Seconds()
	if err != nil {
		return err
	}
	if closer != nil {
		_ = closer.Close()
	}

	rss := currentRSSMiB()
	report := map[string]any{
		"wall_seconds":    round3(wall),
		"max_rss_mib":     rss,
		"concurrency":     *concurrency,
		"segment_samples": *segSamples,
		"window_samples":  *windowSamples,
		"params":          *paramsPath,
		"stats":           stats,
	}
	if chaos {
		report["fault"] = faultInfo
	}

	if *statsFile != "" {
		if err := writeJSONFile(*statsFile, report); err != nil {
			return fmt.Errorf("写统计报告: %w", err)
		}
	}
	if chaos && *reportPath != "" {
		if err := writeJSONFile(*reportPath, report); err != nil {
			return fmt.Errorf("写 chaos 报告: %w", err)
		}
	} else if chaos {
		data, _ := json.MarshalIndent(report, "", "  ")
		fmt.Fprintf(stderr, "%s\n", data)
	}

	fmt.Fprintf(stderr,
		"%s 完成: 记录 %d 交付 %d (空 %d), 有效采样 %d, 告警 %d, 段尝试 %d 重试 %d, 迟到 %d, 重复段 %d 重复样本 %d, 用时 %.3fs, 峰值RSS %.1fMiB\n",
		fs.Name(), stats.RecordsRead, stats.RecordsDelivered, stats.EmptyRecords,
		stats.RisksUnique, stats.Alerts, stats.SegmentAttempts, stats.Retries,
		stats.LateArrivals, stats.DuplicateSegmentArrivals, stats.DuplicateSampleHits,
		wall, rss)
	return nil
}

func writeJSONFile(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return os.WriteFile(path, data, 0o644)
}

func round3(v float64) float64 {
	return float64(int(v*1000+0.5)) / 1000
}
