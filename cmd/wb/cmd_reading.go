package main

import (
	"fmt"
	"time"

	"weighbatch/internal/model"
	"weighbatch/internal/store"
)

func cmdReading(args []string) error {
	if len(args) == 0 {
		return fmt.Errorf("用法: wb reading add --batch B --sample S --value V [--unit U] [--operator O] [--note T]")
	}
	if args[0] != "add" {
		return fmt.Errorf("未知 reading 子命令 %q(可用 add)", args[0])
	}
	return addReadingCmd(args[1:], model.KindNormal)
}

func cmdRetest(args []string) error {
	return addReadingCmd(args, model.KindRetest)
}

func addReadingCmd(args []string, kind model.ReadingKind) error {
	fs := newFlagSet("reading add")
	dataDir, asJSON := commonFlags(fs)
	batchID := fs.String("batch", "", "批次编号")
	sample := fs.String("sample", "", "样品编号")
	valueStr := fs.String("value", "", "称量值")
	unit := fs.String("unit", "", "单位(默认批次单位)")
	operator := fs.String("operator", "", "称量人")
	note := fs.String("note", "", "备注")
	takenAtStr := fs.String("taken-at", "", "业务称量时间(RFC3339, 默认当前)")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	if *batchID == "" || *sample == "" || *valueStr == "" {
		return fmt.Errorf("必须提供 --batch、--sample、--value")
	}
	value, err := parseValue(*valueStr)
	if err != nil {
		return err
	}
	var takenAt time.Time
	if *takenAtStr != "" {
		takenAt, err = time.Parse(time.RFC3339, *takenAtStr)
		if err != nil {
			return fmt.Errorf("--taken-at 需为 RFC3339 时间: %w", err)
		}
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	in := store.AddReadingInput{
		BatchID: *batchID,
		ReadingInput: store.ReadingInput{
			SampleID: *sample, Value: value, Unit: *unit, Kind: kind,
			Operator: *operator, Note: *note, TakenAt: takenAt,
		},
	}
	r, err := st.AddReading(in)
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(r)
	}
	kindCN := "普通读数"
	if kind == model.KindRetest {
		kindCN = "复测记录"
	}
	fmt.Printf("已保存%s %s: 批次 %s 样品 %s = %s %s (序号 %d, 轮次 %d%s)\n",
		kindCN, r.ID, r.BatchID, r.SampleID, formatNum(r.Value), r.Unit, r.Seq, r.Generation,
		cycleSuffix(r.CycleID))
	return nil
}

func cmdReadings(args []string, isPreview bool) error {
	fs := newFlagSet("readings")
	dataDir, asJSON := commonFlags(fs)
	limit := fs.Int("limit", 200, "返回行数(固定窗口)")
	offset := fs.Int("offset", 0, "偏移行数")
	if err := parseArgs(fs, args); err != nil {
		return err
	}
	batchID := ""
	if fs.NArg() > 0 {
		batchID = fs.Arg(0)
	}
	if batchID == "" {
		return fmt.Errorf("用法: wb %s <批次编号> [--limit 200] [--offset 0]", map[bool]string{true: "preview", false: "readings"}[isPreview])
	}
	st, err := store.Open(store.Options{Dir: *dataDir})
	if err != nil {
		return err
	}
	defer st.Close()
	rows, total, err := st.PreviewReadings(batchID, *limit, *offset)
	if err != nil {
		return err
	}
	if *asJSON {
		return printJSON(map[string]any{
			"batch_id": batchID, "limit": *limit, "offset": *offset,
			"total": total, "rows": rows,
		})
	}
	title := "称量归属台账"
	if isPreview {
		title = fmt.Sprintf("批次预览(固定 %d 行窗口)", *limit)
	}
	fmt.Printf("%s: 批次 %s 共 %d 条, 当前显示 %d 条(偏移 %d)\n", title, batchID, total, len(rows), *offset)
	tw := newTable()
	fmt.Fprintln(tw, "序号\t称量ID\t样品\t数值\t单位\t类型\t轮次/周期\t称量人\t称量时间\t归属")
	for _, row := range rows {
		r := row.Reading
		kindCN := "普通"
		if r.Kind == model.KindRetest {
			kindCN = "复测"
		}
		round := fmt.Sprintf("G%d", r.Generation)
		if r.CycleID != "" {
			round = r.CycleID
		}
		fmt.Fprintf(tw, "%d\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n",
			r.Seq, r.ID, r.SampleID, formatNum(r.Value), r.Unit, kindCN, round,
			dash(r.Operator), r.TakenAt.Format("01-02 15:04:05"), attributionStateCN(row.AttributionState))
	}
	tw.Flush()
	if len(rows) == 0 {
		fmt.Println("(窗口内无记录)")
	}
	return nil
}

func attributionStateCN(state string) string {
	if state == "pending" {
		return "未封存(当前轮)"
	}
	if len(state) > 6 && state[:6] == "sealed:" {
		return "已采用于 " + state[6:]
	}
	return state
}

func cycleSuffix(cycle string) string {
	if cycle == "" {
		return ""
	}
	return ", 周期 " + cycle
}

func dash(s string) string {
	if s == "" {
		return "-"
	}
	return s
}

func formatNum(v float64) string {
	return formatFloatCLI(v)
}
