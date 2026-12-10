package main

import (
	"fmt"

	"weighbatch/internal/model"
	"weighbatch/internal/store"
)

func cmdInit(args []string) error {
	fs := newFlagSet("init")
	dataDir, asJSON := commonFlags(fs)
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	if *asJSON {
		return printJSON(map[string]any{"data_dir": *dataDir, "recovery": st.Recovery})
	}
	fmt.Printf("数据目录已就绪: %s\n", *dataDir)
	if st.Recovery.TruncatedTornTail {
		fmt.Printf("恢复: 截断撕裂 WAL 尾部 %d 字节\n", st.Recovery.TornBytes)
	}
	if len(st.Recovery.QuarantinedManifests) > 0 {
		fmt.Printf("恢复: 隔离 %d 份未确认清单\n", len(st.Recovery.QuarantinedManifests))
	}
	if len(st.Recovery.PendingSeals) > 0 {
		fmt.Printf("恢复: 发现 %d 个未确认封存意图, 可重试 seal 继续完成\n", len(st.Recovery.PendingSeals))
	}
	fmt.Printf("批次 %d 个, 读数 %d 条, 已确认版号 %d 个\n", st.CountBatches(), st.CountReadings(), st.CountVersions())
	return nil
}

func cmdBatch(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("用法: wb batch create <编号> | list | show <编号>")
	}
	sub := args[0]
	rest := args[1:]
	switch sub {
	case "create":
		return cmdBatchCreate(rest)
	case "list", "ls":
		return cmdBatchList(rest)
	case "show", "info":
		return cmdBatchShow(rest)
	default:
		return fmt.Errorf("未知 batch 子命令 %q(可用 create/list/show)", sub)
	}
}

func cmdBatchCreate(args []string) error {
	fs := newFlagSet("batch create")
	dataDir, asJSON := commonFlags(fs)
	name := fs.String("name", "", "批次名称")
	unit := fs.String("unit", "g", "默认单位")
	idFlag := fs.String("id", "", "批次编号(也可作为位置参数)")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	id := *idFlag
	if id == "" && fs.NArg() > 0 {
		id = fs.Arg(0)
	}
	if id == "" {
		return fmt.Errorf("必须提供批次编号, 例如: wb batch create B001")
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	b, created, err := st.CreateBatch(store.CreateBatchInput{ID: id, Name: *name, Unit: *unit})
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(map[string]any{"batch": b, "created": created})
	}
	if created {
		fmt.Printf("已创建批次 %s(%s), 默认单位 %s, 状态 %s\n", b.ID, b.Name, b.Unit, statusCN(b.Status))
	} else {
		fmt.Printf("批次 %s 已存在, 幂等直接使用(不重复创建)\n", b.ID)
	}
	return nil
}

func cmdBatchList(args []string) error {
	fs := newFlagSet("batch list")
	dataDir, asJSON := commonFlags(fs)
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	batches := st.ListBatches()
	if *asJSON {
		return printJSON(map[string]any{"batches": batches, "count": len(batches)})
	}
	tw := newTable()
	fmt.Fprintln(tw, "批次编号\t名称\t状态\t当前轮次\t最新版号\t读数数")
	for _, b := range batches {
		latest, _ := st.LatestVersion(b.ID)
		counts := st.BatchReadingCounts()
		latestLabel := "-"
		if latest > 0 {
			latestLabel = model.LabelOf(latest)
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%d\t%s\t%d\n", b.ID, b.Name, statusCN(b.Status), b.Generation, latestLabel, counts[b.ID])
	}
	tw.Flush()
	if len(batches) == 0 {
		fmt.Println("(暂无批次, 用 wb batch create <编号> 创建)")
	}
	return nil
}

func cmdBatchShow(args []string) error {
	fs := newFlagSet("batch show")
	dataDir, asJSON := commonFlags(fs)
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	id := ""
	if fs.NArg() > 0 {
		id = fs.Arg(0)
	}
	if id == "" {
		return fmt.Errorf("用法: wb batch show <编号>")
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	b, err := st.GetBatch(id)
	if err != nil {
		return err
	}
	vs, err := st.Versions(id)
	if err != nil {
		return err
	}
	rows, total, err := st.PreviewReadings(id, 1, 0)
	if err != nil {
		return err
	}
	_ = rows
	if *asJSON {
		return printJSON(map[string]any{"batch": b, "versions": vs, "reading_count": total, "pending": st.PendingSeals()})
	}
	fmt.Printf("批次: %s  %s\n", b.ID, b.Name)
	fmt.Printf("状态: %s    默认单位: %s    创建: %s\n", statusCN(b.Status), b.Unit, b.CreatedAt.Format("2006-01-02 15:04:05"))
	fmt.Printf("当前收集轮次: %d", b.Generation)
	if b.CycleID != "" {
		fmt.Printf("(%s, 基于 %s, 原因: %s)", b.CycleID, model.LabelOf(b.ReworkFromVer), b.ReworkReason)
	}
	fmt.Println()
	fmt.Printf("读数总数: %d    已封存版号: %d\n", total, len(vs))
	if len(vs) > 0 {
		tw := newTable()
		fmt.Fprintln(tw, "版号\t封存时间\t样品数\t称量条数\tseal_key")
		for _, v := range vs {
			fmt.Fprintf(tw, "%s\t%s\t%d\t%d\t%s\n", v.Label, v.SealedAt.Format("2006-01-02 15:04:05"), v.ItemCount, v.ReadingCount, v.SealKey)
		}
		tw.Flush()
	}
	if ps := st.PendingSeals(); len(ps) > 0 {
		for _, p := range ps {
			fmt.Printf("⚠ 未确认封存意图: %s (key=%s) 于 %s, 重试 wb seal %s 可复用该版号\n",
				model.LabelOf(p.Version), p.Key, p.At.Format("15:04:05"), id)
		}
	}
	return nil
}

func statusCN(s model.BatchStatus) string {
	switch s {
	case model.StatusCollecting:
		return "收集中"
	case model.StatusSealed:
		return "已封存"
	case model.StatusRework:
		return "返工中"
	default:
		return string(s)
	}
}
