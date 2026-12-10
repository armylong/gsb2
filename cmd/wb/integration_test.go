package main_test

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

var (
	wbBinOnce  sync.Once
	wbBinPath  string
	wbBuildErr error
)

func wbBinary(t *testing.T) string {
	t.Helper()
	wbBinOnce.Do(func() {
		_, thisFile, _, _ := runtime.Caller(0)
		root := filepath.Clean(filepath.Join(filepath.Dir(thisFile), "..", ".."))
		bin := filepath.Join(os.TempDir(), fmt.Sprintf("weighbatch-wb-test-%d", os.Getpid()), "wb")
		if err := os.MkdirAll(filepath.Dir(bin), 0o755); err != nil {
			wbBuildErr = err
			return
		}
		cmd := exec.Command("go", "build", "-o", bin, "./cmd/wb")
		cmd.Dir = root
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0", "GO111MODULE=on")
		var log bytes.Buffer
		cmd.Stdout = &log
		cmd.Stderr = &log
		if err := cmd.Run(); err != nil {
			wbBuildErr = fmt.Errorf("go build ./cmd/wb: %w\n%s", err, log.String())
			return
		}
		wbBinPath = bin
	})
	if wbBuildErr != nil {
		t.Fatal(wbBuildErr)
	}
	return wbBinPath
}

type cliResult struct {
	code   int
	stdout string
	stderr string
}

func runWB(t *testing.T, args ...string) cliResult {
	t.Helper()
	bin := wbBinary(t)
	cmd := exec.Command(bin, args...)
	var out, errOut bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errOut
	err := cmd.Run()
	res := cliResult{stdout: out.String(), stderr: errOut.String()}
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			res.code = ee.ExitCode()
		} else {
			t.Fatalf("运行 wb %v 失败: %v\nstderr:\n%s", args, err, errOut.String())
		}
	}
	return res
}

func mustRun(t *testing.T, args ...string) cliResult {
	t.Helper()
	r := runWB(t, args...)
	if r.code != 0 {
		t.Fatalf("wb %v 退出码 %d\nstdout:\n%s\nstderr:\n%s", args, r.code, r.stdout, r.stderr)
	}
	return r
}

type sealJSON struct {
	Reused   bool `json:"reused"`
	Manifest struct {
		Header struct {
			Version      int    `json:"version"`
			BatchID      string `json:"batch_id"`
			Label        string `json:"label"`
			ItemCount    int    `json:"item_count"`
			ReadingCount int    `json:"reading_count"`
		} `json:"header"`
		Details []struct {
			SampleID string  `json:"sample_id"`
			Value    float64 `json:"value"`
		} `json:"details"`
	} `json:"manifest"`
}

func parseSeal(t *testing.T, r cliResult) sealJSON {
	t.Helper()
	var s sealJSON
	if err := json.Unmarshal([]byte(r.stdout), &s); err != nil {
		t.Fatalf("解析 seal JSON 失败: %v\nstdout=%s\nstderr=%s", err, r.stdout, r.stderr)
	}
	return s
}

// TestCLIEndToEnd 用真实二进制走完整业务链并核对导出文件。
func TestCLIEndToEnd(t *testing.T) {
	root := t.TempDir()
	data := filepath.Join(root, "data")
	exp := filepath.Join(root, "exports")

	// 位置参数在前、--data 在后, 验证交错参数解析。
	mustRun(t, "batch", "create", "B1", "--name", "CLI 批次", "--data", data)
	for _, rd := range []struct {
		sample string
		value  string
	}{
		{"S1", "10.1"}, {"S2", "20.2"}, {"S3", "30.3"},
	} {
		mustRun(t, "reading", "add", "--batch", "B1", "--sample", rd.sample,
			"--value", rd.value, "--operator", "CLI", "--data", data)
	}

	r := mustRun(t, "seal", "B1", "--key", "k1", "--json", "--data", data)
	s1 := parseSeal(t, r)
	if s1.Reused || s1.Manifest.Header.Version != 1 {
		t.Fatalf("首次封存异常: %+v", s1)
	}
	// 同 key 重试。
	r = mustRun(t, "seal", "B1", "--key", "k1", "--json", "--data", data)
	s1r := parseSeal(t, r)
	if !s1r.Reused || s1r.Manifest.Header.Version != 1 {
		t.Fatalf("同 key 重试应幂等 V1: %+v", s1r)
	}

	v1Path := filepath.Join(exp, "B1-v1.json")
	mustRun(t, "export", "B1", "--version", "1", "--format", "json", "--out", v1Path, "--data", data)
	r = mustRun(t, "export-verify", "--file", v1Path)
	if !strings.Contains(r.stdout, "✅") {
		t.Fatalf("V1 export-verify 未通过: %s", r.stdout)
	}

	mustRun(t, "rework", "B1", "--reason", "复测", "--data", data)
	mustRun(t, "retest", "--batch", "B1", "--sample", "S2", "--value", "20.9", "--data", data)
	mustRun(t, "retest", "--batch", "B1", "--sample", "S1", "--value", "10.5", "--data", data)
	r = mustRun(t, "seal", "B1", "--key", "k2", "--json", "--data", data)
	s2 := parseSeal(t, r)
	if s2.Reused || s2.Manifest.Header.Version != 2 || len(s2.Manifest.Details) != 3 {
		t.Fatalf("V2 封存异常: %+v", s2)
	}
	values := map[string]float64{}
	for _, d := range s2.Manifest.Details {
		values[d.SampleID] = d.Value
	}
	if values["S1"] != 10.5 || values["S2"] != 20.9 || values["S3"] != 30.3 {
		t.Fatalf("V2 values wrong: %v", values)
	}

	v2Path := filepath.Join(exp, "B1-v2.json")
	mustRun(t, "export", "B1", "--version", "2", "--format", "json", "--out", v2Path, "--data", data)
	r = mustRun(t, "export-verify", "--file", v2Path, "--json")
	var vr struct {
		OK             bool `json:"ok"`
		HeaderVersion  int  `json:"header_version"`
		SummaryVersion int  `json:"summary_version"`
		ItemCount      int  `json:"item_count"`
	}
	if err := json.Unmarshal([]byte(r.stdout), &vr); err != nil || !vr.OK || vr.HeaderVersion != 2 || vr.SummaryVersion != 2 || vr.ItemCount != 3 {
		t.Fatalf("V2 verify json wrong: %v stdout=%s", err, r.stdout)
	}

	// 旧版 V1 文件内容仍是旧值。
	raw, _ := os.ReadFile(v1Path)
	var v1bundle struct {
		Details []struct {
			SampleID string  `json:"sample_id"`
			Value    float64 `json:"value"`
		} `json:"details"`
	}
	if err := json.Unmarshal(raw, &v1bundle); err != nil {
		t.Fatal(err)
	}
	v1vals := map[string]float64{}
	for _, d := range v1bundle.Details {
		v1vals[d.SampleID] = d.Value
	}
	if v1vals["S1"] != 10.1 || v1vals["S2"] != 20.2 {
		t.Fatalf("V1 must stay frozen: %v", v1vals)
	}

	// 版本列表恰好两个。
	r = mustRun(t, "versions", "B1", "--json", "--data", data)
	var vs struct {
		Versions []struct {
			Version int `json:"version"`
		} `json:"versions"`
	}
	if err := json.Unmarshal([]byte(r.stdout), &vs); err != nil || len(vs.Versions) != 2 {
		t.Fatalf("versions wrong: %v %s", err, r.stdout)
	}

	// 预览 JSON: 3 普通 + 2 复测 = 5 条, 每行带归属状态。
	r = mustRun(t, "preview", "B1", "--limit", "200", "--json", "--data", data)
	var pv struct {
		Total int `json:"total"`
		Rows  []struct {
			AttributionState string `json:"attribution_state"`
		} `json:"rows"`
	}
	if err := json.Unmarshal([]byte(r.stdout), &pv); err != nil || pv.Total != 5 || len(pv.Rows) != 5 {
		t.Fatalf("preview wrong: %v total=%d rows=%d", err, pv.Total, len(pv.Rows))
	}
	for i, row := range pv.Rows {
		if row.AttributionState == "" {
			t.Fatalf("preview row %d missing attribution", i)
		}
	}

	// bundle 目录导出(V1 台账冻结为封存时的 3 条称量)。
	bdir := filepath.Join(exp, "B1-v1-bundle")
	mustRun(t, "export", "B1", "--version", "1", "--format", "bundle", "--out", bdir, "--data", data)
	for _, name := range []string{"header.json", "details.json", "summary.json", "details.csv", "weighings.csv", "bundle.json", "SHA256SUMS"} {
		if _, err := os.Stat(filepath.Join(bdir, name)); err != nil {
			t.Fatalf("bundle missing %s: %v", name, err)
		}
	}
	ledger, _ := os.ReadFile(filepath.Join(bdir, "weighings.csv"))
	if strings.Count(string(ledger), "\n") != 4 { // V1 表头 + 3 行
		t.Fatalf("V1 ledger csv line count wrong:\n%s", ledger)
	}
	// V2 台账包含全部 5 条(3 普通 + 2 复测), 且旧版 V1 文件不受影响。
	bdir2 := filepath.Join(exp, "B1-v2-bundle")
	mustRun(t, "export", "B1", "--version", "2", "--format", "bundle", "--out", bdir2, "--data", data)
	ledger2, _ := os.ReadFile(filepath.Join(bdir2, "weighings.csv"))
	if strings.Count(string(ledger2), "\n") != 6 { // V2 表头 + 5 行
		t.Fatalf("V2 ledger csv line count wrong:\n%s", ledger2)
	}
	mustRun(t, "verify", "--data", data)
}

// TestCLICrashPoints 每个持久化屏障都用真实子进程退出模拟断电, 再恢复并重试。
func TestCLICrashPoints(t *testing.T) {
	preCommit := []string{
		"seal.after-begin",
		"seal.after-manifest-tmp",
		"seal.after-rename",
	}
	for _, point := range preCommit {
		t.Run(point, func(t *testing.T) {
			d := filepath.Join(t.TempDir(), "data")
			r := runWB(t, "crash-run", "--data", d, "--point", point)
			if r.code != 2 {
				t.Fatalf("crash-run code=%d want 2; stderr=%s", r.code, r.stderr)
			}
			if r = runWB(t, "verify", "--data", d); r.code != 0 {
				t.Fatalf("verify after crash code=%d stdout=%s stderr=%s", r.code, r.stdout, r.stderr)
			}
			// 未确认批次仍处于收集中。
			r = mustRun(t, "batch", "show", "CRASHB", "--json", "--data", d)
			var show struct {
				Batch struct {
					Status string `json:"status"`
				} `json:"batch"`
			}
			if err := json.Unmarshal([]byte(r.stdout), &show); err != nil || show.Batch.Status != "collecting" {
				t.Fatalf("batch status after %s: %s err=%v", point, r.stdout, err)
			}
			// 裸重试复用遗留意图的 V1, 不额外递增。
			r = mustRun(t, "seal", "CRASHB", "--json", "--data", d)
			s := parseSeal(t, r)
			if !s.Reused || s.Manifest.Header.Version != 1 {
				t.Fatalf("retry after %s reused=%v version=%d", point, s.Reused, s.Manifest.Header.Version)
			}
			r = mustRun(t, "versions", "CRASHB", "--json", "--data", d)
			var vs struct {
				Versions []struct{ Version int } `json:"versions"`
			}
			if err := json.Unmarshal([]byte(r.stdout), &vs); err != nil || len(vs.Versions) != 1 || vs.Versions[0].Version != 1 {
				t.Fatalf("versions after recovery retry: %s err=%v", r.stdout, err)
			}
			out := filepath.Join(t.TempDir(), "v1.json")
			mustRun(t, "export", "CRASHB", "--version", "1", "--out", out, "--data", d)
			r = mustRun(t, "export-verify", "--file", out)
			if !strings.Contains(r.stdout, "✅") {
				t.Fatalf("recovered export verify failed: %s", r.stdout)
			}
		})
	}

	t.Run("seal.after-commit", func(t *testing.T) {
		d := filepath.Join(t.TempDir(), "data")
		r := runWB(t, "crash-run", "--data", d, "--point", "seal.after-commit")
		if r.code != 2 {
			t.Fatalf("crash code=%d", r.code)
		}
		r = mustRun(t, "batch", "show", "CRASHB", "--json", "--data", d)
		var show struct {
			Batch struct {
				Status string `json:"status"`
			} `json:"batch"`
		}
		if err := json.Unmarshal([]byte(r.stdout), &show); err != nil || show.Batch.Status != "sealed" {
			t.Fatalf("committed seal must survive: %s", r.stdout)
		}
		// 用原 key 重试 -> 幂等 V1。
		r = mustRun(t, "seal", "CRASHB", "--key", "crash-key-1", "--json", "--data", d)
		s := parseSeal(t, r)
		if !s.Reused || s.Manifest.Header.Version != 1 {
			t.Fatalf("commit-retry: %+v", s)
		}
		r = mustRun(t, "versions", "CRASHB", "--json", "--data", d)
		var vs struct {
			Versions []struct{ Version int } `json:"versions"`
		}
		_ = json.Unmarshal([]byte(r.stdout), &vs)
		if len(vs.Versions) != 1 {
			t.Fatalf("committed crash produced extra versions: %s", r.stdout)
		}
	})

	t.Run("wal-torn", func(t *testing.T) {
		d := filepath.Join(t.TempDir(), "data")
		r := runWB(t, "crash-run", "--data", d, "--point", "wal-torn")
		if r.code != 2 {
			t.Fatalf("torn crash code=%d", r.code)
		}
		r = mustRun(t, "verify", "--data", d)
		if !strings.Contains(r.stdout, "截断撕裂") && !strings.Contains(r.stdout, "全部检查通过") {
			t.Fatalf("verify output unexpected: %s", r.stdout)
		}
		r = mustRun(t, "readings", "TORNB", "--json", "--data", d)
		var pv struct {
			Total int `json:"total"`
		}
		if err := json.Unmarshal([]byte(r.stdout), &pv); err != nil || pv.Total != 4 {
			t.Fatalf("torn recovery readings=%d err=%v", pv.Total, err)
		}
		r = mustRun(t, "seal", "TORNB", "--json", "--data", d)
		s := parseSeal(t, r)
		if s.Manifest.Header.Version != 1 || len(s.Manifest.Details) != 4 {
			t.Fatalf("seal after torn recovery: %+v", s.Manifest.Header)
		}
	})
}

// startSoak 启动持续写入子进程, 通过 stderr 进度行返回已写入计数。
func startSoak(t *testing.T, d string) (*exec.Cmd, <-chan int) {
	t.Helper()
	bin := wbBinary(t)
	cmd := exec.Command(bin, "soak", "--data", d, "--batch", "KILLB",
		"--count", "1000000", "--interval", "1ms")
	stderr, err := cmd.StderrPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	ch := make(chan int, 32)
	go func() {
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			line := sc.Text()
			if strings.Contains(line, "已写入") {
				var n int
				if _, err := fmt.Sscanf(line, "[soak] 已写入 %d 条", &n); err == nil {
					select {
					case ch <- n:
					default:
					}
				}
			}
		}
		close(ch)
	}()
	t.Cleanup(func() {
		if cmd.ProcessState == nil && cmd.Process != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	return cmd, ch
}

func waitSoakProgress(t *testing.T, ch <-chan int, want int) {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case n, ok := <-ch:
			if !ok {
				t.Fatal("soak 进程在达到进度前退出")
			}
			if n >= want {
				return
			}
		case <-time.After(50 * time.Millisecond):
		}
	}
	t.Fatalf("等待 soak 进度 %d 超时", want)
}

// TestCLISIGKILLSoak 真实 SIGKILL 持续写入进程两轮, 验证任意时刻断电后可恢复、可封存。
func TestCLISIGKILLSoak(t *testing.T) {
	d := filepath.Join(t.TempDir(), "data")

	killRound := func(wantProgress int) int {
		cmd, ch := startSoak(t, d)
		waitSoakProgress(t, ch, wantProgress)
		if err := cmd.Process.Kill(); err != nil {
			t.Fatalf("kill soak: %v", err)
		}
		_ = cmd.Wait()
		// 等管道扫描协程收尾。
		time.Sleep(50 * time.Millisecond)
		r := mustRun(t, "readings", "KILLB", "--json", "--data", d)
		var pv struct {
			Total int `json:"total"`
		}
		if err := json.Unmarshal([]byte(r.stdout), &pv); err != nil || pv.Total <= 0 {
			t.Fatalf("after kill readings: %s err=%v", r.stdout, err)
		}
		return pv.Total
	}

	total1 := killRound(200)
	if r := runWB(t, "verify", "--data", d); r.code != 0 {
		t.Fatalf("verify after first SIGKILL: %s", r.stdout)
	}
	total2 := killRound(200)
	if total2 <= total1 {
		t.Fatalf("second round should append more: %d -> %d", total1, total2)
	}
	if r := runWB(t, "verify", "--data", d); r.code != 0 {
		t.Fatalf("verify after second SIGKILL: %s", r.stdout)
	}
	r := mustRun(t, "seal", "KILLB", "--json", "--data", d)
	s := parseSeal(t, r)
	if s.Manifest.Header.Version != 1 || s.Manifest.Header.ReadingCount != total2 {
		t.Fatalf("seal after kills version=%d readingCount=%d want %d",
			s.Manifest.Header.Version, s.Manifest.Header.ReadingCount, total2)
	}
	if len(s.Manifest.Details) == 0 || len(s.Manifest.Details) > 500 {
		t.Fatalf("kill-batch samples=%d unexpected", len(s.Manifest.Details))
	}
}

// TestCLIDemo 运行内置端到端演示(含并发导出), 必须全部断言通过。
func TestCLIDemo(t *testing.T) {
	d := filepath.Join(t.TempDir(), "demo-data")
	r := mustRun(t, "demo", "--data", d)
	if !strings.Contains(r.stdout, "全部场景断言通过") {
		t.Fatalf("demo 未全部通过:\n%s\nstderr:\n%s", r.stdout, r.stderr)
	}
}
