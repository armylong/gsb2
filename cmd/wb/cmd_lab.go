package main

import (
	"fmt"
	"os"
	"strings"
	"time"

	"weighbatch/internal/benchlab"
	"weighbatch/internal/store"
)

func cmdBenchPreview(args []string) error {
	fs := newFlagSet("bench-preview")
	dataDir := fs.String("data", "tmp/bench-preview", "实验数据目录(每档 K 独立子目录)")
	total := fs.Int("total", 1_000_000, "读数总数")
	targetRows := fs.Int("target-rows", 500, "目标批次行数")
	limit := fs.Int("limit", 200, "预览固定行数")
	unrelated := fs.String("unrelated", "10,100,1000,10000", "无关批次数量序列, 逗号分隔")
	iters := fs.Int("iters", 51, "每档计时迭代次数")
	outJSON := fs.String("out", "records/preview-performance.json", "JSON 记录输出路径")
	outMD := fs.String("md", "records/preview-performance.md", "Markdown 记录输出路径")
	keepData := fs.Bool("keep-data", false, "保留实验数据目录")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	ks, err := parseKList(*unrelated)
	if err != nil {
		return err
	}
	rep, err := benchlab.Run(benchlab.Config{
		DataDir: *dataDir, TotalReadings: *total, TargetRows: *targetRows,
		Limit: *limit, Unrelated: ks, Iters: *iters,
		OutJSON: *outJSON, OutMD: *outMD, KeepData: *keepData,
	})
	if err != nil {
		return err
	}
	fmt.Printf("规模实验完成: %d 档 K, AllOK=%v, 线性判定=%s\n", len(rep.Results), rep.AllOK, rep.Linearity.Verdict)
	for _, r := range rep.Results {
		fmt.Printf("  K=%-5d 索引预览中位 %8.2f µs (P95 %8.2f, max %8.2f) | 全表扫描中位 %8.3f ms 扫 %d 行 | 正确性=%v\n",
			r.UnrelatedBatches, r.Indexed.MedianUS,
			float64(r.Indexed.P95NS)/1000, float64(r.Indexed.MaxNS)/1000,
			float64(r.FlatScan.MedianNS)/1e6, r.ScanScannedRows, r.Correctness.OK)
	}
	fmt.Printf("记录已写出: %s\n          %s\n", *outJSON, *outMD)
	if !rep.AllOK {
		os.Exit(2)
	}
	return nil
}

func parseKList(s string) ([]int, error) {
	parts := strings.Split(s, ",")
	out := make([]int, 0, len(parts))
	for _, p := range parts {
		p = strings.TrimSpace(p)
		if p == "" {
			continue
		}
		var k int
		if _, err := fmt.Sscanf(p, "%d", &k); err != nil || k <= 0 {
			return nil, fmt.Errorf("非法无关批次数量 %q", p)
		}
		out = append(out, k)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("--unrelated 至少需要一个正整数")
	}
	return out, nil
}

// cmdCrashRun 是集成测试的断电模拟器: 跑一个固定封存脚本并在指定持久化屏障处 os.Exit。
func cmdCrashRun(args []string) error {
	fs := newFlagSet("crash-run")
	dataDir := fs.String("data", "", "数据目录")
	point := fs.String("point", "", "崩溃点: seal.after-begin|seal.after-manifest-tmp|seal.after-rename|seal.after-commit|wal-torn")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	if *dataDir == "" || *point == "" {
		return fmt.Errorf("用法: wb crash-run --data D --point <point>")
	}

	if *point == "wal-torn" {
		return runTornTailCrash(*dataDir)
	}

	st, err := store.Open(store.Options{
		Dir: *dataDir,
		CrashHook: func(p string) {
			if p == *point {
				fmt.Fprintf(os.Stderr, "[crash-run] 模拟断电: 到达屏障 %s, 立即退出\n", p)
				_ = os.Stderr.Sync()
				os.Exit(2)
			}
		},
	})
	if err != nil {
		return err
	}
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: "CRASHB", Name: "崩溃脚本批次", Unit: "g"}); err != nil {
		return err
	}
	samples := []struct {
		sample string
		value  float64
	}{
		{"CS1", 11.1}, {"CS2", 22.2}, {"CS3", 33.3},
	}
	for _, s := range samples {
		if _, err := st.AddReading(store.AddReadingInput{
			BatchID:      "CRASHB",
			ReadingInput: store.ReadingInput{SampleID: s.sample, Value: s.value, Operator: "crash"},
		}); err != nil {
			return err
		}
	}
	if _, err := st.SealBatch("CRASHB", "crash-key-1"); err != nil {
		return err
	}
	_ = st.Close()
	return nil
}

// runTornTailCrash 先持久化 4 条读数, 再向 WAL 末尾追加半帧垃圾, 然后退出。
func runTornTailCrash(dataDir string) error {
	st, err := store.Open(store.Options{Dir: dataDir})
	if err != nil {
		return err
	}
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: "TORNB", Name: "撕裂尾批次", Unit: "g"}); err != nil {
		return err
	}
	for i := 0; i < 4; i++ {
		if _, err := st.AddReading(store.AddReadingInput{
			BatchID:      "TORNB",
			ReadingInput: store.ReadingInput{SampleID: fmt.Sprintf("T%d", i), Value: float64(10 + i), Operator: "crash"},
		}); err != nil {
			return err
		}
	}
	wp := st.WALPath()
	if err := st.Close(); err != nil {
		return err
	}
	f, err := os.OpenFile(wp, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	// 声明 payload 长度 4096, 但只写帧头 + 5 字节 payload -> 扫描判定为撕裂尾部。
	garbage := make([]byte, 13)
	garbage[0] = 0x00
	garbage[1] = 0x00
	garbage[2] = 0x10
	garbage[3] = 0x00 // len=4096
	for i := 4; i < 8; i++ {
		garbage[i] = byte(i) // 假 CRC
	}
	copy(garbage[8:], []byte("{\"ty"))
	if _, err := f.Write(garbage); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	_ = f.Close()
	fmt.Fprintln(os.Stderr, "[crash-run] 模拟 WAL 撕裂尾部写入后退出")
	os.Exit(2)
	return nil
}

func cmdSoak(args []string) error {
	fs := newFlagSet("soak")
	dataDir := fs.String("data", "", "数据目录")
	batchID := fs.String("batch", "SOAKB", "批次编号")
	count := fs.Int("count", 1_000_000, "计划写入条数")
	interval := fs.Duration("interval", time.Millisecond, "每条间隔")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	if *dataDir == "" {
		return fmt.Errorf("用法: wb soak --data D [--batch B] [--count N]")
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	if _, _, err := st.CreateBatch(store.CreateBatchInput{ID: *batchID, Name: "浸泡写入批次", Unit: "g"}); err != nil {
		return err
	}
	for i := 0; i < *count; i++ {
		if _, err := st.AddReading(store.AddReadingInput{
			BatchID: *batchID,
			ReadingInput: store.ReadingInput{
				SampleID: fmt.Sprintf("S-%05d", i%500),
				Value:    float64(i%1000) / 10,
				Operator: "soak",
			},
		}); err != nil {
			return err
		}
		if i%200 == 0 {
			fmt.Fprintf(os.Stderr, "[soak] 已写入 %d 条\n", i)
		}
		time.Sleep(*interval)
	}
	return nil
}
