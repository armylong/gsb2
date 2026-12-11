package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"pumprisk/internal/record"
	"pumprisk/internal/testsupport"
)

func repoPaths(t *testing.T) (root, params, batch, single string) {
	t.Helper()
	root = testsupport.RepoRoot(t)
	params = filepath.Join(root, "config", "model_params.json")
	batch = filepath.Join(root, "testdata", "small", "batch.jsonl")
	single = filepath.Join(root, "testdata", "small", "single_record.json")
	return
}

// runCLI 在进程内驱动 CLI，返回退出码与捕获的 stdout/stderr。
func runCLI(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errb bytes.Buffer
	code := run(args, strings.NewReader(""), &out, &errb)
	return code, out.String(), errb.String()
}

func parseJSONL(t *testing.T, text string) []*record.Result {
	t.Helper()
	var res []*record.Result
	dec := json.NewDecoder(strings.NewReader(text))
	for dec.More() {
		var r record.Result
		if err := dec.Decode(&r); err != nil {
			t.Fatalf("解析 CLI JSONL 输出失败: %v\n输出前 200 字: %s", err, text[:min(200, len(text))])
		}
		res = append(res, &r)
	}
	return res
}

func byID(rs []*record.Result) map[string]*record.Result {
	m := map[string]*record.Result{}
	for _, r := range rs {
		m[r.RecordID] = r
	}
	return m
}

func TestCLISingleEqualsBatch(t *testing.T) {
	_, params, batchPath, singlePath := repoPaths(t)

	code, out, errb := runCLI(t, "single", "--input", singlePath, "--params", params)
	if code != 0 {
		t.Fatalf("single 退出码 %d, stderr=%s", code, errb)
	}
	var singleRes record.Result
	if err := json.Unmarshal([]byte(out), &singleRes); err != nil {
		t.Fatalf("single 输出不是合法 JSON: %v\n%s", err, out[:min(300, len(out))])
	}

	code, bout, berr := runCLI(t, "batch", "--input", batchPath, "--params", params,
		"--concurrency", "1", "--segment-samples", "7")
	if code != 0 {
		t.Fatalf("batch 退出码 %d, stderr=%s", code, berr)
	}
	batchRes := parseJSONL(t, bout)
	m := byID(batchRes)
	decline, ok := m["R-PAIR-DECLINE"]
	if !ok {
		t.Fatalf("批量输出缺少 R-PAIR-DECLINE: %v", ids(batchRes))
	}
	if !reflect.DeepEqual(decline.Risks, singleRes.Risks) {
		t.Fatal("single 与 batch 对同一记录的风险结果不一致")
	}
}

func TestCLIBatchModesByteSemanticallyIdentical(t *testing.T) {
	_, params, batchPath, _ := repoPaths(t)
	modes := [][]string{
		{"--concurrency", "1", "--segment-samples", "4096"},
		{"--concurrency", "8", "--segment-samples", "4096"},
		{"--concurrency", "8", "--segment-samples", "13"},
		{"--concurrency", "2", "--segment-samples", "1"},
	}
	var baseline []*record.Result
	for _, m := range modes {
		args := append([]string{"batch", "--input", batchPath, "--params", params}, m...)
		code, out, errb := runCLI(t, args...)
		if code != 0 {
			t.Fatalf("模式 %v 退出码 %d: %s", m, code, errb)
		}
		got := parseJSONL(t, out)
		if len(got) != 8 {
			t.Fatalf("模式 %v 记录数 %d", m, len(got))
		}
		if baseline == nil {
			baseline = got
			continue
		}
		if !reflect.DeepEqual(got, baseline) {
			t.Fatalf("模式 %v 与基线结果不一致", m)
		}
	}
}

func TestCLIJSONArrayFormatAndOrder(t *testing.T) {
	_, params, batchPath, _ := repoPaths(t)
	code, out, errb := runCLI(t, "batch", "--input", batchPath, "--params", params,
		"--format", "json", "--concurrency", "8")
	if code != 0 {
		t.Fatalf("json 格式退出码 %d: %s", code, errb)
	}
	var arr []record.Result
	if err := json.Unmarshal([]byte(out), &arr); err != nil {
		t.Fatalf("JSON 数组输出解析失败: %v", err)
	}
	wantIDs := []string{"R-PAIR-STABLE", "R-PAIR-DECLINE", "R-CAUSAL-DEMO", "R-EMPTY-01",
		"R-ONE-01", "R-GAPS-01", "R-MIX-LONG", "R-MIX-SHORT"}
	if len(arr) != len(wantIDs) {
		t.Fatalf("数组记录数 %d", len(arr))
	}
	for i, want := range wantIDs {
		if arr[i].RecordID != want {
			t.Fatalf("位置 %d = %s, want %s", i, arr[i].RecordID, want)
		}
	}
	if len(arr[3].Risks) != 0 {
		t.Fatal("空记录在 JSON 数组中应为空 risks")
	}
}

func TestCLIChaosRetryAndLateDuplicate(t *testing.T) {
	_, params, batchPath, _ := repoPaths(t)
	reportPath := filepath.Join(t.TempDir(), "chaos_report.json")

	// 无故障基线（同样 20 采样分段）。
	code, baseOut, errb := runCLI(t, "batch", "--input", batchPath, "--params", params,
		"--concurrency", "1", "--segment-samples", "20")
	if code != 0 {
		t.Fatalf("基线 batch 失败: %s", errb)
	}
	base := byID(parseJSONL(t, baseOut))["R-MIX-LONG"]

	// 注入：R-MIX-LONG 第 1 段首次尝试失败且迟到旧结果也回来。
	code, chaosOut, errb := runCLI(t, "chaos", "--input", batchPath, "--params", params,
		"--concurrency", "1", "--segment-samples", "20",
		"--fail-record", "R-MIX-LONG", "--fail-segment", "1",
		"--report", reportPath)
	if code != 0 {
		t.Fatalf("chaos 退出码 %d: %s", code, errb)
	}
	chaos := byID(parseJSONL(t, chaosOut))["R-MIX-LONG"]
	if !reflect.DeepEqual(chaos.Risks, base.Risks) {
		t.Fatal("故障重算+迟到去重后 R-MIX-LONG 与基线不一致")
	}

	var report struct {
		Stats struct {
			LateArrivals            int64 `json:"late_result_arrivals"`
			Retries                 int64 `json:"segment_retries"`
			DuplicateSegmentArrival int64 `json:"duplicate_segment_arrivals"`
			DuplicateSampleHits     int64 `json:"duplicate_sample_hits"`
			RisksUnique             int64 `json:"risks_unique"`
		} `json:"stats"`
		Fault map[string]any `json:"fault"`
	}
	data, err := os.ReadFile(reportPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &report); err != nil {
		t.Fatal(err)
	}
	if report.Stats.LateArrivals != 1 || report.Stats.Retries < 1 ||
		report.Stats.DuplicateSegmentArrival != 1 || report.Stats.DuplicateSampleHits != 20 ||
		report.Stats.RisksUnique != 151 {
		t.Fatalf("chaos 报告计数异常: %+v fault=%v", report.Stats, report.Fault)
	}
}

func TestCLISelftest(t *testing.T) {
	_, params, _, _ := repoPaths(t)
	code, out, errb := runCLI(t, "selftest", "--params", params)
	if code != 0 {
		t.Fatalf("selftest 退出码 %d: %s\nstdout=%s", code, errb, out)
	}
	var rep struct {
		OK     bool `json:"ok"`
		Checks []struct {
			Name string `json:"name"`
			OK   bool   `json:"ok"`
		} `json:"checks"`
	}
	if err := json.Unmarshal([]byte(out), &rep); err != nil {
		t.Fatalf("selftest 输出解析失败: %v", err)
	}
	if !rep.OK || len(rep.Checks) < 4 {
		t.Fatalf("selftest 未全部通过: %+v", rep)
	}
	for _, c := range rep.Checks {
		if !c.OK {
			t.Errorf("检查 %s 未通过", c.Name)
		}
	}
}

func TestCLIBadPathsAndFlags(t *testing.T) {
	_, params, _, _ := repoPaths(t)
	if code, _, _ := runCLI(t, "batch", "--input", "/no/such/file.jsonl", "--params", params); code == 0 {
		t.Fatal("不存在的输入应返回非零退出码")
	}
	if code, _, _ := runCLI(t, "batch", "--input", "testdata", "--params", params, "--concurrency", "0"); code == 0 {
		t.Fatal("concurrency=0 应报错")
	}
	if code, _, _ := runCLI(t, "single", "--input", "testdata/small/batch.jsonl", "--params", params); code == 0 {
		// batch.jsonl 是 JSONL 多对象，ReadSingle 整体 Unmarshal 会失败。
		t.Fatal("把 JSONL 当单条记录应报错")
	}
	if code, _, _ := runCLI(t, "nope"); code == 0 {
		t.Fatal("未知子命令应返回 2")
	}
}

func ids(rs []*record.Result) []string {
	out := make([]string, len(rs))
	for i, r := range rs {
		out[i] = r.RecordID
	}
	return out
}
