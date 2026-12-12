package milllog

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// 崩溃阶段标识，对应环境变量 MILLLOG_CRASH_STAGE。
const (
	stageBatch = "batch"
	stageGroup = "group"
)

// TestCrashRecoverySubprocess 是子进程入口：写入若干完整批次后，
// 在指定阶段被"杀掉"，留下撕裂尾部。
func TestCrashRecoverySubprocess(t *testing.T) {
	stage := os.Getenv("MILLLOG_CRASH_STAGE")
	if stage == "" {
		return // 父进程模式：什么都不做
	}
	dir := os.Getenv("MILLLOG_CRASH_DIR")
	l, err := Open(dir, Options{SegmentMaxBytes: 1 << 20, AutoCompact: false})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	// 先持久化 5 个完整批次 + 班组注册和部分确认。
	for i := 0; i < 5; i++ {
		if _, err := l.Append(sampleBatch(fmt.Sprintf("k%d", i), 3)); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
	if err := l.RegisterGroup("A"); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for s := uint64(1); s <= 3; s++ {
		if err := l.Confirm("A", s); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}

	switch stage {
	case stageBatch:
		// 第 6 批写到一半进程被杀。
		l.SetCrashHooks(func() { maybeCrash(stageBatch) }, nil)
		_, _ = l.Append(sampleBatch("torn-batch", 5))
	case stageGroup:
		// 第 6 批完整写入，但对它的确认事件写到一半被杀。
		if _, err := l.Append(sampleBatch("ok-batch", 5)); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		l.SetCrashHooks(nil, func() { maybeCrash(stageGroup) })
		_ = l.Confirm("A", 6)
	}
	// 正常走到这里说明钩子没触发（不应发生）。
	os.Exit(2)
}

// runCrashChild 派生子进程并验证它确实以崩溃码退出。
func runCrashChild(t *testing.T, stage, dir string) {
	t.Helper()
	bin := filepath.Join(t.TempDir(), "crash.test")
	// 编译当前测试包为独立二进制。
	build := exec.Command("go", "test", "-c", "-o", bin, ".")
	build.Stderr = os.Stderr
	if err := build.Run(); err != nil {
		t.Fatalf("build test binary: %v", err)
	}
	cmd := exec.Command(bin, "-test.run", "TestCrashRecoverySubprocess", "-test.v")
	cmd.Env = append(os.Environ(),
		"MILLLOG_CRASH_STAGE="+stage,
		"MILLLOG_CRASH_DIR="+dir,
	)
	out, err := cmd.CombinedOutput()
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ExitCode() != crashExit {
		t.Fatalf("child did not crash as expected, err=%v output=%s", err, out)
	}
}

func TestRecoveryAfterTornBatch(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "log")
	runCrashChild(t, stageBatch, dir)

	// 重开恢复：撕裂的第 6 批必须被截断，前 5 批完整可读。
	l, err := Open(dir, Options{AutoCompact: false})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer l.Close()

	if high := l.DurableHigh(); high != 5 {
		t.Fatalf("durable high after torn batch = %d, want 5", high)
	}
	for s := uint64(1); s <= 5; s++ {
		b, err := l.Read(s)
		if err != nil {
			t.Fatalf("read %d after recovery: %v", s, err)
		}
		if len(b.Records) != 3 {
			t.Fatalf("batch %d corrupted: %d records", s, len(b.Records))
		}
	}
	if _, err := l.Read(6); !errors.Is(err, ErrNotDelivered) {
		t.Fatalf("torn batch must not be readable: %v", err)
	}
	// 班组确认结果可恢复（1..3 连续，水位 3）。
	if wm, _ := l.Watermark("A"); wm != 3 {
		t.Fatalf("watermark after recovery = %d, want 3", wm)
	}

	// 恢复后日志继续正常工作：新批接在序号 6，且可确认。
	res, err := l.Append(sampleBatch("after-recovery", 2))
	if err != nil {
		t.Fatalf("append after recovery: %v", err)
	}
	if res.Seq != 6 {
		t.Fatalf("new batch seq = %d, want 6", res.Seq)
	}
	if err := l.Confirm("A", 4); err != nil {
		t.Fatalf("confirm after recovery: %v", err)
	}
	if err := l.Confirm("A", 5); err != nil {
		t.Fatalf("confirm after recovery: %v", err)
	}
	if err := l.Confirm("A", 6); err != nil {
		t.Fatalf("confirm after recovery: %v", err)
	}
	if wm, _ := l.Watermark("A"); wm != 6 {
		t.Fatalf("watermark = %d, want 6", wm)
	}
}

func TestRecoveryAfterTornGroupEvent(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "log")
	runCrashChild(t, stageGroup, dir)

	// 第 6 批完整持久化；对 6 的确认事件撕裂，必须被截断，
	// 水位停在 3，而批次 6 本身可读。
	l, err := Open(dir, Options{AutoCompact: false})
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer l.Close()

	if high := l.DurableHigh(); high != 6 {
		t.Fatalf("durable high = %d, want 6", high)
	}
	if _, err := l.Read(6); err != nil {
		t.Fatalf("complete batch 6 should survive: %v", err)
	}
	if wm, _ := l.Watermark("A"); wm != 3 {
		t.Fatalf("watermark after torn group event = %d, want 3", wm)
	}
	// 撕裂确认不算数：重新确认 4、5、6 应正常推进。
	for _, s := range []uint64{4, 5, 6} {
		if err := l.Confirm("A", s); err != nil {
			t.Fatalf("reconfirm %d: %v", s, err)
		}
	}
	if wm, _ := l.Watermark("A"); wm != 6 {
		t.Fatalf("watermark = %d, want 6", wm)
	}
}

// TestReopenNoCrash 验证干净关闭再打开，全部状态无损。
func TestReopenClean(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "log")
	l, err := Open(dir, Options{SegmentMaxBytes: 300, AutoCompact: false})
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 9; i++ {
		if _, err := l.Append(sampleBatch(fmt.Sprintf("k%d", i), 4)); err != nil {
			t.Fatal(err)
		}
	}
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	for s := uint64(1); s <= 9; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatal(err)
		}
	}
	if err := l.Close(); err != nil {
		t.Fatal(err)
	}

	l2, err := Open(dir, Options{AutoCompact: false})
	if err != nil {
		t.Fatal(err)
	}
	defer l2.Close()
	if l2.DurableHigh() != 9 {
		t.Fatalf("high = %d", l2.DurableHigh())
	}
	if wm, _ := l2.Watermark("A"); wm != 9 {
		t.Fatalf("watermark = %d", wm)
	}
	for s := uint64(1); s <= 9; s++ {
		b, err := l2.Read(s)
		if err != nil || len(b.Records) != 4 {
			t.Fatalf("read %d: %v records=%d", s, err, len(b.Records))
		}
	}
	// RecvOrder 保留：读出的批次带接收顺序。
	b, _ := l2.Read(7)
	if b.RecvOrder != 7 {
		t.Fatalf("recv order = %d, want 7", b.RecvOrder)
	}
}
