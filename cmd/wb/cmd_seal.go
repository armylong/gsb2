package main

import (
	"fmt"

	"weighbatch/internal/model"
	"weighbatch/internal/store"
)

func cmdSeal(args []string) error {
	fs := newFlagSet("seal")
	dataDir, asJSON := commonFlags(fs)
	key := fs.String("key", "", "封存幂等键(重试请用同一 key; 留空则按批次当前轮次幂等)")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	batchID := ""
	if fs.NArg() > 0 {
		batchID = fs.Arg(0)
	}
	if batchID == "" {
		return fmt.Errorf("用法: wb seal <批次编号> [--key K]")
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	res, err := st.SealBatch(batchID, *key)
	if err != nil {
		return err
	}
	m := res.Manifest
	if *asJSON {
		return printJSON(map[string]any{"reused": res.Reused, "reason": res.Reason, "manifest": m})
	}
	action := "封存完成"
	if res.Reused {
		action = "幂等命中(未新增版号)"
	}
	fmt.Printf("%s: 批次 %s 版号 %s\n", action, m.Header.BatchID, m.Header.Label)
	fmt.Printf("  封存时间: %s    seal_key: %s\n", m.Header.SealedAt.Format("2006-01-02 15:04:05"), m.Header.SealKey)
	fmt.Printf("  明细样品数: %d    称量条数: %d (普通 %d / 复测 %d, 返工轮 %d)\n",
		m.Summary.SampleCount, m.Summary.ReadingCount, m.Summary.NormalCount, m.Summary.RetestCount, m.Summary.ReworkReadingCount)
	fmt.Printf("  明细摘要: %s\n", m.Header.DetailSHA256)
	if res.Reason != "" {
		fmt.Printf("  说明: %s\n", res.Reason)
	}
	fmt.Printf("  导出: wb export %s --version %d --format bundle --out exports/%s-%s\n",
		m.Header.BatchID, m.Header.Version, m.Header.BatchID, m.Header.Label)
	return nil
}

func cmdRework(args []string) error {
	fs := newFlagSet("rework")
	dataDir, asJSON := commonFlags(fs)
	from := fs.Int("from", 0, "基于的版号(0=最新版)")
	cycle := fs.String("cycle", "", "返工周期 ID(默认 RW-轮次)")
	reason := fs.String("reason", "", "返工原因")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	batchID := ""
	if fs.NArg() > 0 {
		batchID = fs.Arg(0)
	}
	if batchID == "" {
		return fmt.Errorf("用法: wb rework <批次编号> [--from N] [--reason T]")
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	b, err := st.StartRework(batchID, store.ReworkInput{FromVersion: *from, CycleID: *cycle, Reason: *reason})
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(b)
	}
	fmt.Printf("批次 %s 进入返工: 周期 %s, 基于 %s, 轮次 G%d\n", b.ID, b.CycleID, model.LabelOf(b.ReworkFromVer), b.Generation)
	if *reason != "" {
		fmt.Printf("原因: %s\n", *reason)
	}
	fmt.Printf("旧版 %s 仍可完整导出; 现在可用: wb retest --batch %s --sample <样品> --value <值>\n",
		model.LabelOf(b.ReworkFromVer), b.ID)
	return nil
}

func cmdVersions(args []string) error {
	fs := newFlagSet("versions")
	dataDir, asJSON := commonFlags(fs)
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	batchID := ""
	if fs.NArg() > 0 {
		batchID = fs.Arg(0)
	}
	if batchID == "" {
		return fmt.Errorf("用法: wb versions <批次编号>")
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	vs, err := st.Versions(batchID)
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(map[string]any{"batch_id": batchID, "versions": vs})
	}
	if len(vs) == 0 {
		fmt.Printf("批次 %s 尚无已确认封存版号\n", batchID)
		return nil
	}
	tw := newTable()
	fmt.Fprintln(tw, "版号\t封存时间\t样品\t称量\tseal_key\t清单SHA256(前12)")
	for _, v := range vs {
		sha := v.ManifestSHA
		if len(sha) > 12 {
			sha = sha[:12]
		}
		fmt.Fprintf(tw, "%s\t%s\t%d\t%d\t%s\t%s\n", v.Label, v.SealedAt.Format("2006-01-02 15:04:05"),
			v.ItemCount, v.ReadingCount, v.SealKey, sha)
	}
	tw.Flush()
	return nil
}
