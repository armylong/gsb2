package app_test

import (
	"bytes"
	"strings"
	"testing"

	"colcheck/internal/app"
	"colcheck/internal/store"
)

const manifest = `卷 1
宽度 100
色名 A 本白棉纱
色名 B 靛蓝棉纱
说明 含 结束 和 色段 字样的说明
色段 左 A:40 B:60
换边重织 2
色段 右 B:50 A:50
结束
卷尾
卷 2
宽度 100
色名 A 漂白涤纶
色名 B 靛蓝棉纱
色段 左 A:100
卷尾
卷 3
宽度 50
色名 A 本白棉纱
色段 左 A:60
卷尾
卷 4
宽度 50
色名 A 本白棉纱
色段 左 A:50
换边重织 2
`

func run(t *testing.T, chunk int) (string, string, app.Stats) {
	t.Helper()
	var out, diag bytes.Buffer
	st, err := app.Run(app.Config{
		Input: strings.NewReader(manifest), Output: &out, Diag: &diag,
		ChunkSize: chunk, SpoolDir: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("Run 错误: %v", err)
	}
	return out.String(), diag.String(), st
}

func TestEndToEnd(t *testing.T) {
	out, diag, st := run(t, 4096)

	// 卷1 完成且同名异色在卷2 解析成不同全名。
	if !strings.Contains(out, "==== 卷 1 ====") || !strings.Contains(out, "A(本白棉纱)") {
		t.Fatalf("卷1 结果异常:\n%s", out)
	}
	if !strings.Contains(out, "A(漂白涤纶)") {
		t.Fatalf("卷2 同名异色未正确解析:\n%s", out)
	}
	// 换边重织 2 次：右行第一次仍右开工，第二次翻成左开工。
	if !strings.Contains(out, "织行 2 开工边=右 换边次数=0") ||
		!strings.Contains(out, "织行 3 开工边=左 换边次数=1") {
		t.Fatalf("换边翻转结果错误:\n%s", out)
	}
	// 卷3 宽度不符 -> 错误卷，不输出织行。
	if !strings.Contains(out, "==== 卷 3 ====") ||
		!strings.Contains(out, "状态: 错误") ||
		strings.Count(out, "==== 卷 3 ====") != 1 {
		t.Fatalf("卷3 应判错误:\n%s", out)
	}
	if strings.Contains(strings.Split(out, "==== 卷 3 ====")[1], "织行 1") {
		t.Fatalf("错误卷不应输出织行")
	}
	// 卷4 截断 -> 未完成。
	if !strings.Contains(out, "==== 卷 4 ====") || !strings.Contains(out, "状态: 未完成") {
		t.Fatalf("卷4 应报未完成:\n%s", out)
	}
	// 说明行原样保留，且未被“结束/色段”误导。
	if !strings.Contains(out, "说明: 含 结束 和 色段 字样的说明") {
		t.Fatalf("说明行处理错误:\n%s", out)
	}
	// 诊断带卷号与位置。
	if !strings.Contains(diag, "卷3") || !strings.Contains(diag, "宽度之和 60") {
		t.Fatalf("宽度诊断错误: %s", diag)
	}
	if !strings.Contains(diag, "卷4") || !strings.Contains(diag, "缺少 结束") {
		t.Fatalf("截断诊断错误: %s", diag)
	}
	if st.Completed != 2 || st.Failed != 1 || st.Unfinished != 1 || st.Rolls != 4 {
		t.Fatalf("汇总计数错误: %+v", st)
	}
	if st.TotalRows != 4 { // 卷1=3 织行，卷2=1，卷3/4 不计
		t.Fatalf("完成卷织行数错误: %d", st.TotalRows)
	}
}

// TestChunkDeterminism 要求清单字节在任意位置断开（chunk 1/2/3/7/64）
// 时，复核结果与诊断逐字节一致。
func TestChunkDeterminism(t *testing.T) {
	baseOut, baseDiag, baseSt := run(t, 4096)
	for _, chunk := range []int{1, 2, 3, 7, 64, 4095} {
		out, diag, st := run(t, chunk)
		if out != baseOut {
			t.Fatalf("chunk=%d 输出与基准不一致", chunk)
		}
		if diag != baseDiag {
			t.Fatalf("chunk=%d 诊断与基准不一致", chunk)
		}
		if st != baseSt {
			t.Fatalf("chunk=%d 汇总与基准不一致: %+v", chunk, st)
		}
	}
}

func TestIncrementalDelivery(t *testing.T) {
	// 只有卷1 + 卷尾：卷1 必须能单独得到完整结果，无需等待后续卷。
	in := "卷 1\n宽度 10\n色名 A 甲\n色段 左 A:10\n卷尾\n"
	var out bytes.Buffer
	st, err := app.Run(app.Config{
		Input: strings.NewReader(in), Output: &out, Diag: &bytes.Buffer{},
		ChunkSize: 1, SpoolDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if st.Completed != 1 || !strings.Contains(out.String(), "状态: 完成") ||
		!strings.Contains(out.String(), "织行数: 1") {
		t.Fatalf("单卷增量交付失败: %+v\n%s", st, out.String())
	}
}

func TestSummaryOnly(t *testing.T) {
	var out bytes.Buffer
	st, err := app.Run(app.Config{
		Input: strings.NewReader(manifest), Output: &out, Diag: &bytes.Buffer{},
		SummaryOnly: true, SpoolDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(out.String(), "色段 1 列") {
		t.Fatalf("summary 模式不应输出色段明细")
	}
	if st.TotalRows != 4 {
		t.Fatalf("summary 模式仍应展开全部织行计数，得到 %d", st.TotalRows)
	}
}

// TestSpoolPathMatchesMemory 强制所有节点走磁盘假脱机，复核结果必须与
// 内存路径逐字节一致（含换边翻转、宽度诊断、截断卷处理）。
func TestSpoolPathMatchesMemory(t *testing.T) {
	memOut, memDiag, _ := run(t, 7)

	store.SetMemThreshold(0)
	t.Cleanup(func() { store.SetMemThreshold(40000) })
	var out, diag bytes.Buffer
	st, err := app.Run(app.Config{
		Input: strings.NewReader(manifest), Output: &out, Diag: &diag,
		ChunkSize: 7, SpoolDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if out.String() != memOut {
		t.Fatalf("假脱机输出与内存路径不一致")
	}
	if diag.String() != memDiag {
		t.Fatalf("假脱机诊断与内存路径不一致")
	}
	if st.Completed != 2 || st.Failed != 1 || st.Unfinished != 1 || st.TotalRows != 4 {
		t.Fatalf("假脱机路径汇总错误: %+v", st)
	}
}

func TestMissingWidthIsFailed(t *testing.T) {
	in := "卷 5\n色名 A 甲\n色段 左 A:10\n卷尾\n"
	var out, diag bytes.Buffer
	st, err := app.Run(app.Config{
		Input: strings.NewReader(in), Output: &out, Diag: &diag,
		ChunkSize: 1, SpoolDir: t.TempDir(),
	})
	if err != nil {
		t.Fatal(err)
	}
	if st.Failed != 1 || st.Completed != 0 {
		t.Fatalf("缺宽度声明的卷应判错误: %+v", st)
	}
	if !strings.Contains(out.String(), "缺少“宽度”声明") ||
		!strings.Contains(out.String(), "卷5") {
		t.Fatalf("缺宽度诊断位置错误:\n%s", out.String())
	}
}

// TestLargeNestedCount 用紧凑清单展开 10 万织行，强制磁盘假脱机，
// 确认行数精确且内存路径/磁盘路径结果一致。
func TestLargeNestedCount(t *testing.T) {
	in := "卷 8\n宽度 10\n色名 A 甲\n换边重织 100\n重复 100\n换边重织 10\n色段 左 A:10\n结束\n结束\n结束\n卷尾\n"
	runOnce := func(thresh int64) (app.Stats, string) {
		store.SetMemThreshold(thresh)
		t.Cleanup(func() { store.SetMemThreshold(40000) })
		var out bytes.Buffer
		st, err := app.Run(app.Config{
			Input: strings.NewReader(in), Output: &out, Diag: &bytes.Buffer{},
			ChunkSize: 3, SpoolDir: t.TempDir(), SummaryOnly: true,
		})
		if err != nil {
			t.Fatal(err)
		}
		return st, out.String()
	}
	memSt, memOut := runOnce(40000)
	spoolSt, spoolOut := runOnce(0)
	want := int64(100 * 100 * 10)
	if memSt.TotalRows != want || spoolSt.TotalRows != want {
		t.Fatalf("织行数错误: mem=%d spool=%d want=%d", memSt.TotalRows, spoolSt.TotalRows, want)
	}
	if memOut != spoolOut {
		t.Fatalf("内存/磁盘路径输出不一致")
	}
	if !strings.Contains(memOut, "状态: 完成") {
		t.Fatalf("大清单应判完成:\n%s", memOut)
	}
}

// TestSpoolDeepNestedPerformance 在磁盘假脱机路径上展开“外层300 ×
// 中层300 × 内层30”共 270 万织行，节点数仍很小但块回跳非常频繁，
// 用来守住展开性能与行数精确性（不允许靠略过行达标）。
func TestSpoolDeepNestedPerformance(t *testing.T) {
	if testing.Short() {
		t.Skip("深度嵌套性能用例")
	}
	in := "卷 8\n宽度 10\n色名 A 甲\n换边重织 300\n重复 300\n换边重织 30\n色段 左 A:10\n结束\n结束\n结束\n卷尾\n"
	store.SetMemThreshold(0)
	t.Cleanup(func() { store.SetMemThreshold(40000) })
	var out bytes.Buffer
	st, err := app.Run(app.Config{
		Input: strings.NewReader(in), Output: &out, Diag: &bytes.Buffer{},
		ChunkSize: 5, SpoolDir: t.TempDir(), SummaryOnly: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	want := int64(300 * 300 * 30)
	if st.TotalRows != want || st.Completed != 1 {
		t.Fatalf("深度嵌套织行数错误: got=%d want=%d st=%+v", st.TotalRows, want, st)
	}
	if !strings.Contains(out.String(), "织行数: 2700000") {
		t.Fatalf("输出织行数缺失:\n%s", out.String())
	}
}
