// Package benchlab 构造百万级读数、变化无关批次数量的规模实验,
// 测量固定 200 行批次预览在索引路径与无索引全表扫描路径下的耗时,
// 并对每次实验做正确性核对, 产出 JSON + Markdown 记录。
package benchlab

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"time"

	"weighbatch/internal/model"
	"weighbatch/internal/store"
)

// Config 规模实验配置。
type Config struct {
	DataDir       string // 每个 K 值使用 <DataDir>/k<K> 独立数据目录
	TotalReadings int    // 读数总数(默认 1,000,000)
	TargetRows    int    // 目标批次行数(默认 500, 保证 200 窗口有数据)
	Limit         int    // 预览固定行数(默认 200)
	Unrelated     []int  // 无关批次数量序列, 例如 10,100,1000,10000
	Iters         int    // 计时迭代次数
	Warmup        int    // 预热次数
	OutJSON       string
	OutMD         string
	KeepData      bool
}

// Timing 一组耗时样本的统计(纳秒)。
type Timing struct {
	Iters    int     `json:"iters"`
	MinNS    int64   `json:"min_ns"`
	MedianNS int64   `json:"median_ns"`
	P95NS    int64   `json:"p95_ns"`
	MaxNS    int64   `json:"max_ns"`
	MeanNS   float64 `json:"mean_ns"`
	MedianUS float64 `json:"median_us"`
}

// Correctness 单次 K 实验的正确性记录。
type Correctness struct {
	OK                  bool     `json:"ok"`
	ReturnedRows        int      `json:"returned_rows"`
	ExpectedFirstID     string   `json:"expected_first_id"`
	ActualFirstID       string   `json:"actual_first_id"`
	ExpectedLastID      string   `json:"expected_last_id"`
	ActualLastID        string   `json:"actual_last_id"`
	IDsAndOrderMatch    bool     `json:"ids_and_order_match"`
	AllRowsBatchCorrect bool     `json:"all_rows_batch_correct"`
	TotalCountMatch     bool     `json:"total_count_match"`
	PerBatchCountSumOK  bool     `json:"per_batch_count_sum_ok"`
	ReopenPreviewMatch  bool     `json:"reopen_preview_match"`
	VerifyOK            bool     `json:"verify_ok"`
	Checks              []string `json:"checks"`
}

// KResult 一个无关批次数量下的结果。
type KResult struct {
	UnrelatedBatches int         `json:"unrelated_batches"`
	TotalBatches     int         `json:"total_batches"`
	TotalReadings    int         `json:"total_readings"`
	TargetRows       int         `json:"target_rows"`
	PreviewLimit     int         `json:"preview_limit"`
	SeedDurationMS   float64     `json:"seed_duration_ms"`
	Indexed          Timing      `json:"indexed_preview"`
	FlatScan         Timing      `json:"flat_scan_baseline"`
	ScanScannedRows  int         `json:"scan_scanned_rows"`
	Correctness      Correctness `json:"correctness"`
}

// Linearity 跨 K 的线性度分析。
type Linearity struct {
	MedianNSByK      map[int]int64 `json:"median_ns_by_k"`
	MaxOverMinRatio  float64       `json:"max_over_min_median_ratio"`
	SlopeNSPerBatch  float64       `json:"slope_ns_per_unrelated_batch"`
	IndexMedianMaxUS float64       `json:"index_median_max_us"`
	Verdict          string        `json:"verdict"`
}

// Report 完整实验报告。
type Report struct {
	GeneratedAt time.Time `json:"generated_at"`
	GoVersion   string    `json:"go_version"`
	GOOS        string    `json:"goos"`
	GOARCH      string    `json:"goarch"`
	NumCPU      int       `json:"num_cpu"`
	Hostname    string    `json:"hostname,omitempty"`
	Command     string    `json:"command"`
	Config      Config    `json:"config"`
	Results     []KResult `json:"results"`
	Linearity   Linearity `json:"linearity"`
	AllOK       bool      `json:"all_ok"`
}

// Run 执行全部 K 实验并写出记录文件。
func Run(cfg Config) (*Report, error) {
	if cfg.TotalReadings <= 0 {
		cfg.TotalReadings = 1_000_000
	}
	if cfg.TargetRows <= 0 {
		cfg.TargetRows = 500
	}
	if cfg.Limit <= 0 {
		cfg.Limit = 200
	}
	if len(cfg.Unrelated) == 0 {
		cfg.Unrelated = []int{10, 100, 1000, 10000}
	}
	if cfg.Iters <= 0 {
		cfg.Iters = 51
	}
	if cfg.Warmup <= 0 {
		cfg.Warmup = 5
	}
	if cfg.DataDir == "" {
		cfg.DataDir = filepath.Join("tmp", "bench-preview")
	}

	host, _ := os.Hostname()
	rep := &Report{
		GeneratedAt: time.Now(),
		GoVersion:   runtime.Version(),
		GOOS:        runtime.GOOS,
		GOARCH:      runtime.GOARCH,
		NumCPU:      runtime.NumCPU(),
		Hostname:    host,
		Command: fmt.Sprintf("wb bench-preview --total %d --target-rows %d --limit %d --unrelated %s --iters %d",
			cfg.TotalReadings, cfg.TargetRows, cfg.Limit, joinInts(cfg.Unrelated), cfg.Iters),
		Config: cfg,
		AllOK:  true,
	}

	for _, k := range cfg.Unrelated {
		kr, err := runOne(cfg, k)
		if err != nil {
			return nil, fmt.Errorf("K=%d: %w", k, err)
		}
		rep.Results = append(rep.Results, kr)
		rep.AllOK = rep.AllOK && kr.Correctness.OK
	}
	rep.Linearity = analyzeLinearity(rep.Results)
	rep.AllOK = rep.AllOK && rep.Linearity.Verdict == "flat"

	if cfg.OutJSON != "" {
		if err := writeJSON(cfg.OutJSON, rep); err != nil {
			return nil, err
		}
	}
	if cfg.OutMD != "" {
		if err := writeMarkdown(cfg.OutMD, rep); err != nil {
			return nil, err
		}
	}
	if !cfg.KeepData {
		_ = os.RemoveAll(cfg.DataDir)
	}
	return rep, nil
}

func runOne(cfg Config, k int) (KResult, error) {
	dir := filepath.Join(cfg.DataDir, fmt.Sprintf("k%d", k))
	if err := os.RemoveAll(dir); err != nil {
		return KResult{}, err
	}
	st, err := store.Open(store.Options{Dir: dir})
	if err != nil {
		return KResult{}, err
	}

	targetID := "TARGET"
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: targetID, Name: "性能目标批次", Unit: "g"}); err != nil {
		_ = st.Close()
		return KResult{}, err
	}

	seedStart := time.Now()

	// 先建无关批次并灌数据, 使目标批次在全局堆中位于末尾,
	// 这样无索引全表扫描必须越过约 Total-TargetRows 条无关读数。
	remaining := cfg.TotalReadings - cfg.TargetRows
	if remaining < 0 {
		return KResult{}, fmt.Errorf("total %d < target rows %d", cfg.TotalReadings, cfg.TargetRows)
	}
	per := remaining / k
	rem := remaining % k
	for i := 0; i < k; i++ {
		n := per
		if i < rem {
			n++
		}
		bid := fmt.Sprintf("U-%05d", i)
		if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: bid, Name: fmt.Sprintf("无关批次 %d", i), Unit: "g"}); err != nil {
			_ = st.Close()
			return KResult{}, err
		}
		rows := make([]store.ReadingInput, 0, n)
		for j := 0; j < n; j++ {
			rows = append(rows, store.ReadingInput{
				SampleID: fmt.Sprintf("%s-S%06d", bid, j%20000),
				Value:    benchValue(i, j),
				Unit:     "g",
				Kind:     model.KindNormal,
				Operator: "bench",
			})
		}
		if _, _, err := st.ImportReadings(store.ImportInput{BatchID: bid, Rows: rows}); err != nil {
			_ = st.Close()
			return KResult{}, err
		}
	}

	// 最后灌目标批次的 TargetRows 条。
	targetRows := make([]store.ReadingInput, 0, cfg.TargetRows)
	for j := 0; j < cfg.TargetRows; j++ {
		targetRows = append(targetRows, store.ReadingInput{
			SampleID: fmt.Sprintf("T-S%04d", j%250),
			Value:    benchValue(999, j),
			Unit:     "g",
			Kind:     model.KindNormal,
			Operator: "bench",
		})
	}
	if _, n, err := st.ImportReadings(store.ImportInput{BatchID: targetID, Rows: targetRows}); err != nil {
		_ = st.Close()
		return KResult{}, err
	} else if n != cfg.TargetRows {
		_ = st.Close()
		return KResult{}, fmt.Errorf("target import n=%d want %d", n, cfg.TargetRows)
	}
	seedMS := float64(time.Since(seedStart).Microseconds()) / 1000.0

	// ---- 正确性核对(关闭重开前先取 oracle) ----
	allTarget, err := st.AllReadings(targetID)
	if err != nil {
		_ = st.Close()
		return KResult{}, err
	}
	pre, total, err := st.PreviewReadings(targetID, cfg.Limit, 0)
	if err != nil {
		_ = st.Close()
		return KResult{}, err
	}
	corr := checkCorrectness(cfg, k, st, allTarget, pre, total)

	// ---- 索引路径计时 ----
	runtime.GC()
	for i := 0; i < cfg.Warmup; i++ {
		if _, _, err := st.PreviewReadings(targetID, cfg.Limit, 0); err != nil {
			_ = st.Close()
			return KResult{}, err
		}
	}
	samples := make([]int64, 0, cfg.Iters)
	for i := 0; i < cfg.Iters; i++ {
		t0 := time.Now()
		rows, _, err := st.PreviewReadings(targetID, cfg.Limit, 0)
		if err != nil {
			_ = st.Close()
			return KResult{}, err
		}
		if len(rows) != cfg.Limit {
			_ = st.Close()
			return KResult{}, fmt.Errorf("preview rows=%d want %d", len(rows), cfg.Limit)
		}
		samples = append(samples, time.Since(t0).Nanoseconds())
	}
	indexed := summarize(samples)

	// ---- 无索引全表扫描基线(少量样本) ----
	scanSamples := make([]int64, 0, 5)
	var scanned int
	for i := 0; i < 5; i++ {
		t0 := time.Now()
		rows, n := st.ScanPreviewFlat(targetID, cfg.Limit)
		scanSamples = append(scanSamples, time.Since(t0).Nanoseconds())
		scanned = n
		if len(rows) != cfg.Limit {
			_ = st.Close()
			return KResult{}, fmt.Errorf("scan baseline rows=%d", len(rows))
		}
	}
	flat := summarize(scanSamples)

	// ---- 关闭并重开, 验证恢复后预览一致 ----
	if err := st.Close(); err != nil {
		return KResult{}, err
	}
	st2, err := store.Open(store.Options{Dir: dir})
	if err != nil {
		return KResult{}, err
	}
	defer st2.Close()
	post, _, err := st2.PreviewReadings(targetID, cfg.Limit, 0)
	if err != nil {
		return KResult{}, err
	}
	match := len(post) == len(pre)
	if match {
		for i := range post {
			if post[i].Reading.ID != pre[i].Reading.ID {
				match = false
				break
			}
		}
	}
	corr.ReopenPreviewMatch = match
	if !match {
		corr.OK = false
		corr.Checks = append(corr.Checks, "重开恢复后预览与关闭前不一致")
	}
	vr, err := st2.Verify()
	if err != nil {
		return KResult{}, err
	}
	corr.VerifyOK = vr.OK
	if !vr.OK {
		corr.OK = false
		corr.Checks = append(corr.Checks, "Verify 报告问题: "+fmt.Sprint(vr.Issues))
	}

	return KResult{
		UnrelatedBatches: k,
		TotalBatches:     k + 1,
		TotalReadings:    cfg.TotalReadings,
		TargetRows:       cfg.TargetRows,
		PreviewLimit:     cfg.Limit,
		SeedDurationMS:   round2(seedMS),
		Indexed:          indexed,
		FlatScan:         flat,
		ScanScannedRows:  scanned,
		Correctness:      corr,
	}, nil
}

func checkCorrectness(cfg Config, k int, st *store.Store, allTarget []*model.Reading, pre []store.PreviewRow, total int) Correctness {
	c := Correctness{Checks: []string{}}
	wantN := cfg.Limit
	if cfg.TargetRows < cfg.Limit {
		wantN = cfg.TargetRows
	}
	c.ReturnedRows = len(pre)
	if len(pre) > 0 {
		c.ActualFirstID = pre[0].Reading.ID
		c.ActualLastID = pre[len(pre)-1].Reading.ID
		c.ExpectedFirstID = allTarget[0].ID
		c.ExpectedLastID = allTarget[wantN-1].ID
	}
	c.IDsAndOrderMatch = len(pre) == wantN && total == cfg.TargetRows && len(allTarget) == cfg.TargetRows
	if c.IDsAndOrderMatch {
		for i := 0; i < wantN; i++ {
			if pre[i].Reading.ID != allTarget[i].ID || pre[i].Reading.Seq != int64(i+1) {
				c.IDsAndOrderMatch = false
				break
			}
		}
	}
	c.AllRowsBatchCorrect = true
	for _, r := range pre {
		if r.Reading.BatchID != "TARGET" {
			c.AllRowsBatchCorrect = false
			break
		}
	}
	c.TotalCountMatch = st.CountReadings() == cfg.TotalReadings
	counts := st.BatchReadingCounts()
	sum := 0
	for _, n := range counts {
		sum += n
	}
	c.PerBatchCountSumOK = sum == cfg.TotalReadings && len(counts) == k+1
	c.VerifyOK = true // 由调用方在重开后覆盖
	c.OK = c.IDsAndOrderMatch && c.AllRowsBatchCorrect && c.TotalCountMatch && c.PerBatchCountSumOK
	if c.IDsAndOrderMatch {
		c.Checks = append(c.Checks, fmt.Sprintf("预览前 %d 条 ID/序号/顺序与目标批次索引完全一致", wantN))
	} else {
		c.Checks = append(c.Checks, "预览 ID/顺序核对失败")
	}
	if c.AllRowsBatchCorrect {
		c.Checks = append(c.Checks, "返回行归属全部为 TARGET")
	}
	if c.TotalCountMatch {
		c.Checks = append(c.Checks, fmt.Sprintf("全库读数总数 = %d", cfg.TotalReadings))
	}
	if c.PerBatchCountSumOK {
		c.Checks = append(c.Checks, fmt.Sprintf("批次数 = %d, 各批计数之和 = 总数", k+1))
	}
	return c
}

func summarize(samples []int64) Timing {
	s := append([]int64(nil), samples...)
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
	var sum int64
	for _, v := range s {
		sum += v
	}
	med := s[len(s)/2]
	p95 := s[int(float64(len(s)-1)*0.95)]
	return Timing{
		Iters:    len(s),
		MinNS:    s[0],
		MedianNS: med,
		P95NS:    p95,
		MaxNS:    s[len(s)-1],
		MeanNS:   float64(sum) / float64(len(s)),
		MedianUS: float64(med) / 1000.0,
	}
}

func analyzeLinearity(rs []KResult) Linearity {
	l := Linearity{MedianNSByK: map[int]int64{}}
	if len(rs) == 0 {
		l.Verdict = "no-data"
		return l
	}
	minMed, maxMed := int64(math.MaxInt64), int64(0)
	for _, r := range rs {
		m := r.Indexed.MedianNS
		l.MedianNSByK[r.UnrelatedBatches] = m
		if m < minMed {
			minMed = m
		}
		if m > maxMed {
			maxMed = m
		}
		if us := r.Indexed.MedianUS; us > l.IndexMedianMaxUS {
			l.IndexMedianMaxUS = us
		}
	}
	if minMed > 0 {
		l.MaxOverMinRatio = float64(maxMed) / float64(minMed)
	}
	// 最小二乘斜率 median_ns = a + b*K
	n := float64(len(rs))
	var sx, sy, sxx, sxy float64
	for _, r := range rs {
		x := float64(r.UnrelatedBatches)
		y := float64(r.Indexed.MedianNS)
		sx += x
		sy += y
		sxx += x * x
		sxy += x * y
	}
	den := n*sxx - sx*sx
	if den != 0 {
		l.SlopeNSPerBatch = (n*sxy - sx*sy) / den
	}
	// 判定: 最大中位耗时 < 2ms(固定 200 行的宽松 SLA), 且 K 扩大 ~1000 倍时
	// 中位耗时倍数 < 3(噪声范围内的平坦), 且回归斜率相对 K 区间总耗时可忽略。
	flat := l.IndexMedianMaxUS < 2000 && l.MaxOverMinRatio < 3 && l.SlopeNSPerBatch < 1.0
	if flat {
		l.Verdict = "flat"
	} else {
		l.Verdict = "growth-suspected"
	}
	return l
}

func benchValue(i, j int) float64 {
	// 确定性伪随机正值, 不依赖全局随机源。
	x := int64(i)*1000003 + int64(j)*9176 + 12345
	x = (x ^ (x >> 13)) * 65317
	x ^= x >> 16
	return float64((x%9000)+100) / 10.0 // 10.0 .. 910.0
}

func writeJSON(path string, v any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}

func writeMarkdown(path string, rep *Report) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	var b strings.Builder
	p := func(format string, args ...any) {
		fmt.Fprintf(&b, format, args...)
	}
	p("# 批次预览规模与正确性记录\n\n")
	p("- 生成时间: %s\n", rep.GeneratedAt.Format("2006-01-02 15:04:05 MST"))
	p("- 运行环境: %s %s/%s, CPU 核数 %d%s\n", rep.GoVersion, rep.GOOS, rep.GOARCH, rep.NumCPU, hostSuffix(rep.Hostname))
	p("- 复现命令: `%s`\n", rep.Command)
	p("- 数据布局: 每个 K 独立数据目录; 先建 K 个无关批次并灌入其余读数, 目标批次 `TARGET` 最后写入; 每批一次原子导入帧。\n")
	p("- 计时方法: 每档预热 %d 次后计时 %d 次, 报告中位数/P95; 索引路径走 `Store.PreviewReadings(limit=200)`(批次 map 定位 + 索引窗口); 基线走 `ScanPreviewFlat` 全局堆扫描。\n\n",
		rep.Config.Warmup, rep.Config.Iters)
	p("## 结论\n\n")
	if rep.AllOK && rep.Linearity.Verdict == "flat" {
		p("全部 %d 档实验正确性核对通过; 固定 200 行预览的索引中位耗时在无关批次从 %d 增至 %d(%.0f 倍)时保持平坦(最大中位 %.1f µs, 最大/最小中位比 %.2f, 线性回归斜率 %.4f ns/批次), **不随无关批次数量线性增长**。\n\n",
			len(rep.Results), firstK(rep.Results), lastK(rep.Results), float64(lastK(rep.Results))/float64(firstK(rep.Results)),
			rep.Linearity.IndexMedianMaxUS, rep.Linearity.MaxOverMinRatio, rep.Linearity.SlopeNSPerBatch)
	} else {
		p("存在未通过项或疑似线性增长, 请查看下表与 JSON 明细。\n\n")
	}
	p("## 用时记录\n\n")
	p("| 无关批次数 K | 总批次数 | 读数总数 | 播种耗时(s) | 索引预览中位(µs) | 索引 min–P95–max(µs) | 全表扫描基线中位(ms) | 基线扫描行数 | 正确性 |\n")
	p("|---:|---:|---:|---:|---:|---:|---:|---:|:---:|\n")
	for _, r := range rep.Results {
		p("| %d | %d | %d | %.2f | %.2f | %.2f / %.2f / %.2f | %.3f | %d | %s |\n",
			r.UnrelatedBatches, r.TotalBatches, r.TotalReadings, r.SeedDurationMS/1000,
			r.Indexed.MedianUS,
			float64(r.Indexed.MinNS)/1000, float64(r.Indexed.P95NS)/1000, float64(r.Indexed.MaxNS)/1000,
			float64(r.FlatScan.MedianNS)/1e6, r.ScanScannedRows, correctnessMark(r.Correctness.OK))
	}
	p("\n线性度分析: 中位耗时序列 `%v`\n", rep.Linearity.MedianNSByK)
	p("- 最大/最小中位耗时比: %.2f\n", rep.Linearity.MaxOverMinRatio)
	p("- 最小二乘斜率: %.6f ns/无关批次\n", rep.Linearity.SlopeNSPerBatch)
	p("- 判定: `%s`(平坦标准: 最大中位 < 2000 µs 且 最大/最小比 < 3 且斜率 < 1 ns/批次)\n\n", rep.Linearity.Verdict)

	p("## 正确性记录\n\n")
	for _, r := range rep.Results {
		c := r.Correctness
		p("### K=%d(无关批次), 总读数 %d\n\n", r.UnrelatedBatches, r.TotalReadings)
		p("- 结论: %s\n", correctnessMark(c.OK))
		p("- 预览返回行数: %d(期望 %d)\n", c.ReturnedRows, rep.Config.Limit)
		p("- 首条 ID: 期望 `%s` / 实际 `%s`; 末条: 期望 `%s` / 实际 `%s`\n",
			c.ExpectedFirstID, c.ActualFirstID, c.ExpectedLastID, c.ActualLastID)
		p("- ID 与序号顺序匹配: %v; 返回行归属全部为 TARGET: %v\n", c.IDsAndOrderMatch, c.AllRowsBatchCorrect)
		p("- 全库总数核对: %v; 各批计数之和核对(批次数 %d): %v\n", c.TotalCountMatch, r.TotalBatches, c.PerBatchCountSumOK)
		p("- 关闭重开后预览一致: %v; 重开后 Verify 通过: %v\n", c.ReopenPreviewMatch, c.VerifyOK)
		p("- 核对项:\n")
		for _, chk := range c.Checks {
			p("  - %s\n", chk)
		}
		p("\n")
	}
	p("## 机器可读原始数据\n\n完整 JSON 见 `%s`(与本 Markdown 同一次运行写出)。\n", filepath.Base(rep.Config.OutJSON))
	return os.WriteFile(path, []byte(b.String()), 0o644)
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

func correctnessMark(ok bool) string {
	if ok {
		return "✅ 通过"
	}
	return "❌ 失败"
}

func hostSuffix(h string) string {
	if h == "" {
		return ""
	}
	return " (" + h + ")"
}

func joinInts(xs []int) string {
	parts := make([]string, len(xs))
	for i, x := range xs {
		parts[i] = strconv.Itoa(x)
	}
	return strings.Join(parts, ",")
}

func firstK(rs []KResult) int {
	if len(rs) == 0 {
		return 0
	}
	return rs[0].UnrelatedBatches
}
func lastK(rs []KResult) int {
	if len(rs) == 0 {
		return 0
	}
	return rs[len(rs)-1].UnrelatedBatches
}
