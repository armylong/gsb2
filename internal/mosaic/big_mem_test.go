//go:build darwin || linux

package mosaic

import (
	"bytes"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strconv"
	"syscall"
	"testing"
)

// memoryBudget is the requirement's extra peak RSS ceiling for the tool
// process (output files live on disk and are not part of the process RSS).
const memoryBudgetBytes int64 = 80 << 20 // 80 MiB

type measuredRun struct {
	exitCode int
	rssBytes int64
	stdout   string
	stderr   string
}

// runMeasured starts bin with args and reaps it via Wait4 so the returned
// Rusage is specific to this child (unlike RUSAGE_CHILDREN aggregation,
// which would also include the `go build` child).
func runMeasured(t *testing.T, bin string, args ...string) measuredRun {
	t.Helper()
	work := t.TempDir()
	outF, err := os.CreateTemp(work, "stdout-*.txt")
	if err != nil {
		t.Fatal(err)
	}
	errF, err := os.CreateTemp(work, "stderr-*.txt")
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, args...)
	cmd.Stdout = outF
	cmd.Stderr = errF
	if err := cmd.Start(); err != nil {
		t.Fatalf("start %s %v: %v", bin, args, err)
	}
	var ws syscall.WaitStatus
	var ru syscall.Rusage
	if _, err := syscall.Wait4(cmd.Process.Pid, &ws, 0, &ru); err != nil {
		t.Fatalf("Wait4: %v", err)
	}
	_ = outF.Close()
	_ = errF.Close()
	outBytes, _ := os.ReadFile(outF.Name())
	errBytes, _ := os.ReadFile(errF.Name())

	rss := ru.Maxrss
	if runtime.GOOS == "linux" {
		rss *= 1024 // Linux ru_maxrss is KiB; Darwin reports bytes
	}
	res := measuredRun{rssBytes: rss, stdout: string(outBytes), stderr: string(errBytes)}
	switch {
	case ws.Exited():
		res.exitCode = ws.ExitStatus()
	case ws.Signaled():
		res.exitCode = -int(ws.Signal())
	}
	return res
}

func assertWithinBudget(t *testing.T, name string, r measuredRun) {
	t.Helper()
	t.Logf("RSS %-28s peak=%6.2f MiB exit=%d", name, float64(r.rssBytes)/1048576.0, r.exitCode)
	if r.exitCode != 0 {
		t.Fatalf("%s 退出码 %d；stderr:\n%s", name, r.exitCode, r.stderr)
	}
	if r.rssBytes > memoryBudgetBytes {
		t.Fatalf("%s 进程额外峰值 RSS=%.1f MiB 超过 80 MiB 预算",
			name, float64(r.rssBytes)/1048576.0)
	}
}

func repoRootFromTest(t *testing.T) string {
	t.Helper()
	_, thisFile, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot locate test file")
	}
	// internal/mosaic/big_mem_test.go -> repo root is ../../..
	return filepath.Clean(filepath.Join(filepath.Dir(thisFile), "..", ".."))
}

// TestBigPackageMemoryBudget builds an 81,000,000-cell package (>80M), then
// repeatedly extracts small regions and runs a full read+rewrite
// verification in fresh CLI processes. Every child's peak RSS must stay at
// or below 80 MiB and all results must be correct.
//
// Opt in with MOSAIC_RUN_BIG=1. MOSAIC_BIN may point at a prebuilt binary
// (the acceptance script builds bin/mosaic and passes it); otherwise the
// test builds the CLI itself.
func TestBigPackageMemoryBudget(t *testing.T) {
	if os.Getenv("MOSAIC_RUN_BIG") == "" {
		t.Skip("skip 81M-cell memory budget test; set MOSAIC_RUN_BIG=1 to run")
	}
	bin := os.Getenv("MOSAIC_BIN")
	if bin == "" {
		root := repoRootFromTest(t)
		bin = filepath.Join(t.TempDir(), "mosaic")
		build := exec.Command("go", "build", "-o", bin, "./cmd/mosaic")
		build.Dir = root
		if out, err := build.CombinedOutput(); err != nil {
			t.Fatalf("go build: %v\n%s", err, out)
		}
	}
	if _, err := os.Stat(bin); err != nil {
		t.Fatalf("MOSAIC_BIN=%s 不存在: %v", bin, err)
	}

	dir := t.TempDir()
	pkg := filepath.Join(dir, "big.mpk")
	rewrite := filepath.Join(dir, "big.rewrite.mpk")
	spec := "20000x2000:seed=1:patches=2000,10000x4100:seed=2:patches=3000"
	const totalCells = 20000*2000 + 10000*4100 // 81,000,000

	r := runMeasured(t, bin, "gen", "-o", pkg, "--spec", spec)
	assertWithinBudget(t, "gen 81M cells", r)
	if fi, err := os.Stat(pkg); err != nil || fi.Size() < 80_000_000 {
		t.Fatalf("big package missing or too small: %v", err)
	}
	t.Logf("big package size = %.1f MiB", float64(mustStatSize(t, pkg))/1048576.0)

	r = runMeasured(t, bin, "list", "-f", pkg, "--json")
	assertWithinBudget(t, "list 81M", r)
	var listRep listJSONShim
	if err := json.Unmarshal([]byte(r.stdout), &listRep); err != nil {
		t.Fatalf("list json: %v\n%s", err, r.stdout)
	}
	if !listRep.OK || len(listRep.Images) != 2 {
		t.Fatalf("list 报告异常: %+v", listRep)
	}
	var cellsSeen uint64
	for _, im := range listRep.Images {
		cellsSeen += uint64(im.Width) * uint64(im.Height)
	}
	if cellsSeen != totalCells {
		t.Fatalf("总图面 %d != %d", cellsSeen, totalCells)
	}

	// Repeated local extraction: corners, centers, a full-width strip.
	regions := []struct {
		image        int
		x0, y0, w, h int64
	}{
		{1, 0, 0, 1, 1},
		{1, 19999, 1999, 1, 1},
		{1, 10000, 1000, 256, 128},
		{1, 0, 1900, 20000, 100},
		{2, 0, 0, 64, 64},
		{2, 9999, 4099, 1, 1},
		{2, 5000, 2050, 512, 256},
		{2, 100, 3000, 200, 200},
	}
	var firstRaw [][]byte
	for round := 0; round < 2; round++ {
		for i, rg := range regions {
			out := filepath.Join(dir, "reg-"+itoa(i)+".raw")
			args := []string{"extract", "-f", pkg, "-i", itoa(rg.image),
				"-x0", itoa64(rg.x0), "-y0", itoa64(rg.y0),
				"-w", itoa64(rg.w), "-h", itoa64(rg.h),
				"--format", "raw", "-o", out}
			r := runMeasured(t, bin, args...)
			assertWithinBudget(t, "extract region", r)
			data, err := os.ReadFile(out)
			if err != nil {
				t.Fatal(err)
			}
			wantBytes := int(rg.w * rg.h * 4)
			if len(data) != wantBytes {
				t.Fatalf("region %d 输出 %d 字节，期望仅含请求图面 %d", i, len(data), wantBytes)
			}
			if round == 0 {
				firstRaw = append(firstRaw, append([]byte(nil), data...))
			} else if !bytes.Equal(data, firstRaw[i]) {
				t.Fatalf("同一区域重复提取结果不稳定 (region %d)", i)
			}
			// Extract the same region from the rewritten package later.
		}
	}

	// Full read + canonical rewrite + readback comparison, measured.
	r = runMeasured(t, bin, "verify", "-f", pkg, "--rewrite", rewrite, "--json")
	assertWithinBudget(t, "verify+rewrite 81M", r)
	var vr VerifyReport
	if err := json.Unmarshal([]byte(r.stdout), &vr); err != nil {
		t.Fatalf("verify json: %v\n%s", err, r.stdout)
	}
	if !vr.OK || len(vr.Images) != 2 {
		t.Fatalf("完整读写校对未通过: ok=%v images=%d", vr.OK, len(vr.Images))
	}
	for _, ir := range vr.Images {
		if ir.Status != "ok" || !ir.Match {
			t.Fatalf("第%d幅校对失败: %+v", ir.Ordinal, ir)
		}
	}

	// Every requested region from source and rewrite must be byte-identical.
	for i, rg := range regions {
		outA := filepath.Join(dir, "a.raw")
		outB := filepath.Join(dir, "b.raw")
		common := []string{"extract", "--format", "raw"}
		argsA := append(append([]string{}, common...), "-f", pkg, "-i", itoa(rg.image),
			"-x0", itoa64(rg.x0), "-y0", itoa64(rg.y0), "-w", itoa64(rg.w), "-h", itoa64(rg.h), "-o", outA)
		argsB := append(append([]string{}, common...), "-f", rewrite, "-i", itoa(rg.image),
			"-x0", itoa64(rg.x0), "-y0", itoa64(rg.y0), "-w", itoa64(rg.w), "-h", itoa64(rg.h), "-o", outB)
		if r := runMeasured(t, bin, argsA...); r.exitCode != 0 {
			t.Fatalf("source extract: %s", r.stderr)
		}
		if r := runMeasured(t, bin, argsB...); r.exitCode != 0 {
			t.Fatalf("rewrite extract: %s", r.stderr)
		}
		a, _ := os.ReadFile(outA)
		b, _ := os.ReadFile(outB)
		if !bytes.Equal(a, b) {
			t.Fatalf("区域 %d 在原包与重写包之间不一致", i)
		}
	}

	// Full text export to /dev/null is another full-stream pass.
	r = runMeasured(t, bin, "export", "-f", pkg, "--mode", "final", "-o", "/dev/null")
	assertWithinBudget(t, "export final 81M -> /dev/null", r)

	// Batch scan of the directory containing the big package stays low.
	r = runMeasured(t, bin, "batch", "-d", dir)
	assertWithinBudget(t, "batch scan dir", r)
	if r.exitCode != 0 {
		t.Fatalf("batch 退出码 %d: %s", r.exitCode, r.stderr)
	}

	// Repeated extraction inside ONE long-lived library process must not
	// accumulate buffers or grow past the budget either.
	var selfRu syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &selfRu); err != nil {
		t.Fatal(err)
	}
	selfRSS := func() int64 {
		v := selfRu.Maxrss
		if runtime.GOOS == "linux" {
			v *= 1024
		}
		return v
	}
	t.Logf("library process self RSS before repeated extracts = %.2f MiB",
		float64(selfRSS())/1048576.0)
	for i := 0; i < 10; i++ {
		rg := regions[i%len(regions)]
		var sink bytes.Buffer
		if _, err := ExtractPath(pkg, rg.image,
			Region{X0: rg.x0, Y0: rg.y0, W: rg.w, H: rg.h}, FormatRaw, &sink); err != nil {
			t.Fatalf("in-process extract %d: %v", i, err)
		}
		if sink.Len() != int(rg.w*rg.h*4) {
			t.Fatalf("in-process region %d size %d", i, sink.Len())
		}
	}
	debug.FreeOSMemory()
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &selfRu); err != nil {
		t.Fatal(err)
	}
	t.Logf("library process self peak RSS after 10 repeated extracts = %.2f MiB",
		float64(selfRSS())/1048576.0)
	if selfRSS() > memoryBudgetBytes {
		t.Fatalf("同进程反复局部取图后 RSS=%.1f MiB 超过 80 MiB",
			float64(selfRSS())/1048576.0)
	}

	t.Logf("PASS: 81,000,000-cell package; all measured child peaks <= 80 MiB")
}

// listJSONShim matches the CLI list --json DTO subset used here.
type listJSONShim struct {
	OK     bool `json:"ok"`
	Images []struct {
		Ordinal int    `json:"ordinal"`
		Width   uint32 `json:"width"`
		Height  uint32 `json:"height"`
	} `json:"images"`
}

func mustStatSize(t *testing.T, p string) int64 {
	t.Helper()
	fi, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	return fi.Size()
}

func itoa64(v int64) string {
	return strconv.FormatInt(v, 10)
}
