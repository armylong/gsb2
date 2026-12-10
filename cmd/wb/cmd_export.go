package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"weighbatch/internal/exportx"
	"weighbatch/internal/store"
)

func cmdExport(args []string) error {
	fs := newFlagSet("export")
	dataDir, _ := commonFlags(fs)
	versionStr := fs.String("version", "latest", "版号 N 或 latest")
	format := fs.String("format", "json", "导出格式: json | csv | ledger | bundle")
	out := fs.String("out", "", "输出路径(json/csv/ledger 为文件; bundle 为目录; 留空输出到 stdout)")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	batchID := ""
	if fs.NArg() > 0 {
		batchID = fs.Arg(0)
	}
	if batchID == "" {
		return fmt.Errorf("用法: wb export <批次编号> --version N|latest [--format json|csv|ledger|bundle] [--out PATH]")
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()

	version := 0
	if *versionStr == "latest" {
		version, err = st.LatestVersion(batchID)
		if err != nil {
			return err
		}
		if version == 0 {
			return fmt.Errorf("批次 %s 还没有已确认封存版号", batchID)
		}
	} else {
		version, err = strconv.Atoi(*versionStr)
		if err != nil || version <= 0 {
			return fmt.Errorf("--version 需为正整数或 latest, 得到 %q", *versionStr)
		}
	}
	m, err := st.Manifest(batchID, version)
	if err != nil {
		return err
	}

	switch *format {
	case "json":
		if *out == "" {
			return exportx.WriteJSON(m, os.Stdout)
		}
		return writeAtomic(*out, func(f *os.File) error { return exportx.WriteJSON(m, f) })
	case "csv":
		if *out == "" {
			return exportx.WriteDetailsCSV(m, os.Stdout)
		}
		return writeAtomic(*out, func(f *os.File) error { return exportx.WriteDetailsCSV(m, f) })
	case "ledger":
		if *out == "" {
			return exportx.WriteLedgerCSV(m, os.Stdout)
		}
		return writeAtomic(*out, func(f *os.File) error { return exportx.WriteLedgerCSV(m, f) })
	case "bundle":
		if *out == "" {
			return errors.New("--format bundle 必须指定 --out 目录")
		}
		if err := exportx.WriteBundleDir(*out, m); err != nil {
			return err
		}
		fmt.Printf("已导出 %s 版号 %s 的 bundle 到目录 %s\n", batchID, m.Header.Label, *out)
		fmt.Printf("  header.json / details.json / summary.json / details.csv / weighings.csv / bundle.json / SHA256SUMS\n")
		fmt.Printf("  头部-明细-汇总同属版号 %d; 明细 %d 个样品(每样品一行); 台账 %d 条称量\n",
			version, len(m.Details), len(m.Weighings))
		return nil
	default:
		return fmt.Errorf("未知导出格式 %q(可用 json/csv/ledger/bundle)", *format)
	}
}

func writeAtomic(path string, write func(f *os.File) error) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if err := write(f); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	fmt.Printf("已导出 -> %s\n", path)
	return nil
}

func cmdExportVerify(args []string) error {
	fs := newFlagSet("export-verify")
	file := fs.String("file", "", "待校验的单文件 JSON 导出")
	asJSON := fs.Bool("json", false, "JSON 输出")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	if *file == "" {
		return fmt.Errorf("用法: wb export-verify --file <bundle.json>")
	}
	f, err := os.Open(*file)
	if err != nil {
		return err
	}
	defer f.Close()
	res, err := exportx.VerifyBundle(f)
	if err != nil {
		return err
	}
	if *asJSON {
		_ = printJSON(res)
	} else {
		fmt.Printf("校验文件: %s\n", *file)
		fmt.Printf("批次 %s 版号 %d: 头部=%d 汇总=%d 明细行=%d\n",
			res.BatchID, res.Version, res.HeaderVersion, res.SummaryVersion, res.ItemCount)
		fmt.Printf("明细摘要匹配: %v; 汇总摘要匹配: %v\n", res.DetailHashOK, res.SummaryHashOK)
		if res.OK {
			fmt.Println("✅ 头部、明细、汇总同版号且摘要全部一致, 导出完整可信")
		} else {
			for _, e := range res.Errors {
				fmt.Printf("❌ %s\n", e)
			}
		}
	}
	if !res.OK {
		os.Exit(2)
	}
	return nil
}

func cmdVerify(args []string) error {
	fs := newFlagSet("verify")
	dataDir, asJSON := commonFlags(fs)
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	rep, err := st.Verify()
	if err != nil {
		return err
	}
	if *asJSON {
		_ = printJSON(rep)
	} else {
		fmt.Printf("数据目录: %s\n", *dataDir)
		fmt.Printf("批次 %d | 读数 %d | 已确认版号 %d | WAL 事件 %d\n",
			rep.Batches, rep.Readings, rep.SealedVersions, rep.WALRecords)
		r := rep.Recovery
		if r.TruncatedTornTail {
			fmt.Printf("恢复动作: 截断撕裂 WAL 尾部 %d 字节\n", r.TornBytes)
		}
		for _, q := range r.QuarantinedManifests {
			fmt.Printf("恢复动作: 隔离未确认清单 %s\n", q)
		}
		for _, t := range r.RemovedTempFiles {
			fmt.Printf("恢复动作: 清理临时文件 %s\n", t)
		}
		for _, p := range r.PendingSeals {
			fmt.Printf("未确认封存: 批次 %s %s(key=%s), 重试 seal 即可完成\n", p.BatchID, labelN(p.Version), p.Key)
		}
		if len(rep.Issues) == 0 && rep.OK {
			fmt.Println("✅ WAL 帧、清单摘要、版号一致性、样品唯一性全部检查通过")
		} else {
			for _, is := range rep.Issues {
				fmt.Printf("[%s] %s: %s\n", is.Level, is.Target, is.Message)
			}
		}
	}
	if !rep.OK {
		os.Exit(2)
	}
	return nil
}

func labelN(v int) string {
	return fmt.Sprintf("V%04d", v)
}
