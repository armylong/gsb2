package main

import (
	"flag"
	"fmt"
	"math/rand"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

func newFlagSet(name string) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	return fs
}

func usage() {
	fmt.Fprint(os.Stderr, `chaos — multi-CF atomic LSM fault-injection harness

Usage:
  chaos all [--dir DIR] [--rounds N] [--quick] [--soak D]
      Run the full automated campaign: repeated SIGKILL crash/restart rounds
      with concurrent cross-CF writes, CF create/drop vs compaction, pinned
      snapshots and online export verification, plus a graceful soak phase.
  chaos worker --dir DIR [--seed S] [--duration D] [--workers N] [--inc H]
      Run the workload node (normally spawned by `+"`all`"+`).
  chaos verify --dir DIR
      Reopen DIR and compare every CF against the marker oracle (zero diff).
  chaos export-check --dir DIR [--dst DST]
      Online export DIR to DST, reopen the clone and compare contents.

`)
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	switch os.Args[1] {
	case "all":
		os.Exit(runAllCLI(os.Args[2:]))
	case "worker":
		os.Exit(runWorkerCLI(os.Args[2:]))
	case "verify":
		fs := newFlagSet("verify")
		dir := fs.String("dir", "", "database directory (required)")
		if err := fs.Parse(os.Args[2:]); err != nil {
			os.Exit(2)
		}
		if *dir == "" {
			fmt.Fprintln(os.Stderr, "verify: --dir is required")
			os.Exit(2)
		}
		os.Exit(runVerifyCLI(*dir))
	case "export-check":
		fs := newFlagSet("export-check")
		dir := fs.String("dir", "", "source database directory (required)")
		dst := fs.String("dst", "", "export destination")
		if err := fs.Parse(os.Args[2:]); err != nil {
			os.Exit(2)
		}
		if *dir == "" {
			fmt.Fprintln(os.Stderr, "export-check: --dir is required")
			os.Exit(2)
		}
		os.Exit(runExportCheckCLI(*dir, *dst))
	case "-h", "--help", "help":
		usage()
	default:
		fmt.Fprintf(os.Stderr, "unknown subcommand %q\n", os.Args[1])
		usage()
		os.Exit(2)
	}
}

func runAllCLI(args []string) int {
	fs := newFlagSet("all")
	dir := fs.String("dir", "chaos-data", "working data directory")
	rounds := fs.Int("rounds", 12, "SIGKILL crash/restart rounds")
	quick := fs.Bool("quick", false, "short campaign (4 rounds, short windows)")
	soak := fs.Duration("soak", 12*time.Second, "graceful concurrent soak duration")
	injectTails := fs.Bool("inject-tails", true,
		"after each kill append torn-tail garbage to WAL.log and MANIFEST to exercise truncation recovery")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *quick {
		*rounds = 4
		*soak = 4 * time.Second
	}

	abs, err := filepath.Abs(*dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	if err := os.RemoveAll(abs); err != nil {
		fmt.Fprintln(os.Stderr, "clean dir:", err)
		return 2
	}
	if err := os.MkdirAll(filepath.Join(abs, "exports"), 0o755); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}

	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, "executable:", err)
		return 2
	}
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))
	started := time.Now()
	fmt.Printf("CHAOS campaign starting: dir=%s rounds=%d quick=%v soak=%s exe=%s\n",
		abs, *rounds, *quick, *soak, exe)

	for r := 0; r < *rounds; r++ {
		seed := int64(20240101 + r*104729)
		logPath := filepath.Join(abs, fmt.Sprintf("worker-round-%02d.log", r))
		logf, err := os.Create(logPath)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 2
		}
		cmd := exec.Command(exe, "worker", "--dir", abs, "--seed", fmt.Sprint(seed), "--workers", "6")
		cmd.Stdout = logf
		cmd.Stderr = logf
		if err := cmd.Start(); err != nil {
			logf.Close()
			fmt.Fprintf(os.Stderr, "round %d start worker: %v\n", r, err)
			return 2
		}
		window := 1500 + rng.Intn(2500) // ms
		if *quick {
			window = 700 + rng.Intn(900)
		}
		time.Sleep(time.Duration(window) * time.Millisecond)

		_ = cmd.Process.Kill() // SIGKILL: no cleanup, exactly a hard crash
		waitErr := cmd.Wait()
		logf.Close()

		if cmd.ProcessState != nil {
			code := cmd.ProcessState.ExitCode()
			// SIGKILL yields exit code -1; any other early exit is a worker
			// invariant failure (e.g. export self-check os.Exit(3)).
			if code != -1 && code != 0 {
				fmt.Printf("round %d: worker exited early with code %d (wait=%v); tail of %s:\n",
					r, code, waitErr, logPath)
				dumpLogTail(logPath, 40)
				return 1
			}
		}

		fmt.Printf("[%6s] crash round %2d/%d killed after %dms; restart+verify...\n",
			time.Since(started).Round(time.Millisecond), r+1, *rounds, window)

		if *injectTails {
			injectTornTail(abs, r)
			fmt.Printf("[%6s] round %2d injected torn-tail bytes into WAL/MANIFEST\n",
				time.Since(started).Round(time.Millisecond), r+1)
		}

		if code := runSubProcess(exe, abs, "verify"); code != 0 {
			fmt.Printf("round %d verify FAILED (code=%d); worker log tail:\n", r, code)
			dumpLogTail(logPath, 60)
			return code
		}
		if r%3 == 2 {
			fmt.Printf("[%6s] running online export-check after round %d...\n",
				time.Since(started).Round(time.Millisecond), r+1)
			if code := runSubProcess(exe, abs, "export-check"); code != 0 {
				return code
			}
		}
	}

	// Graceful soak: worker exits on its own after --soak, exercising clean
	// Close while all subsystems run at full concurrency.
	soakLog := filepath.Join(abs, "worker-soak.log")
	logf, _ := os.Create(soakLog)
	cmd := exec.Command(exe, "worker", "--dir", abs, "--seed", "99887766",
		"--workers", "8", "--duration", soak.String())
	cmd.Stdout = logf
	cmd.Stderr = logf
	if err := cmd.Start(); err != nil {
		logf.Close()
		fmt.Fprintln(os.Stderr, "soak start:", err)
		return 2
	}
	waitErr := cmd.Wait()
	logf.Close()
	if waitErr != nil {
		fmt.Printf("soak worker failed: %v; log tail:\n", waitErr)
		dumpLogTail(soakLog, 80)
		return 1
	}
	fmt.Printf("[%6s] soak phase finished; final verify + export-check...\n",
		time.Since(started).Round(time.Millisecond))
	if code := runSubProcess(exe, abs, "verify"); code != 0 {
		dumpLogTail(soakLog, 60)
		return code
	}
	if code := runSubProcess(exe, abs, "export-check"); code != 0 {
		return code
	}

	fmt.Printf("CHAOS OK: %d SIGKILL rounds + %s concurrent soak, all states zero-diff (elapsed %s)\n",
		*rounds, *soak, time.Since(started).Round(time.Millisecond))
	return 0
}

// injectTornTail appends a short garbage suffix to the commit log and
// manifest, simulating a crash that left a half-written frame tail. The
// frame scanner must stop at the suffix and recovery truncate it; every
// complete committed batch before it must remain visible.
func injectTornTail(dir string, round int) {
	garbage := []byte{0xff, 0xfe, 0xfd, 0xfc, 0x00, 0x00, 0x00, 0x28,
		0x01, 0x02, 0x03, 0x04, 0x09, 0x09, 0x09, byte(round & 0xff)}
	for _, name := range []string{"WAL.log", "MANIFEST"} {
		p := filepath.Join(dir, name)
		f, err := os.OpenFile(p, os.O_WRONLY|os.O_APPEND, 0o644)
		if err != nil {
			continue
		}
		_, _ = f.Write(garbage)
		_ = f.Sync()
		_ = f.Close()
	}
}

// runSubProcess runs a chaos subcommand with inherited stdio and returns its
// exit code (2 for launch failures).
func runSubProcess(exe, dir, sub string) int {
	cmd := exec.Command(exe, sub, "--dir", dir)
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	err := cmd.Run()
	if err == nil {
		return 0
	}
	if ee, ok := err.(*exec.ExitError); ok {
		return ee.ExitCode()
	}
	fmt.Fprintf(os.Stderr, "run %s: %v\n", sub, err)
	return 2
}

func dumpLogTail(path string, n int) {
	data, err := os.ReadFile(path)
	if err != nil {
		fmt.Fprintf(os.Stderr, "(cannot read %s: %v)\n", path, err)
		return
	}
	lines := splitLines(string(data))
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	for _, l := range lines {
		fmt.Println(l)
	}
}

func splitLines(s string) []string {
	var out []string
	cur := ""
	for _, r := range s {
		if r == '\n' {
			out = append(out, cur)
			cur = ""
			continue
		}
		if r == '\r' {
			continue
		}
		cur += string(r)
	}
	if cur != "" {
		out = append(out, cur)
	}
	return out
}
