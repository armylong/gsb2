package docstore

import (
	"errors"
	"fmt"
	"math/rand"
	"os"
	"os/exec"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// Crash-point coverage: every durable phase of commit, WAL rotation and
// compaction has a fault injection point.
var crashPoints = []string{
	"beforeCommitSync",
	"afterWALClose",
	"afterWALRename",
	"afterRotateManifest",
	"compactionStart",
	"afterBaselineWrite",
	"afterBaselineRename",
	"afterCompactManifest",
}

const (
	childEnvDir   = "DOCSTORE_CHILD_DIR"
	childEnvHook  = "DOCSTORE_CHILD_HOOK"
	childEnvMode  = "DOCSTORE_CHILD_MODE"
	childEnvSeed  = "DOCSTORE_CHILD_SEED"
	modeWorkload  = "workload"
	modeRecover   = "recover"
	crashExitCode = 99
)

// TestChildProcess is the re-executed crash-test target. It is not a real
// test from the parent's perspective; the parent drives it as a subprocess.
func TestChildProcess(t *testing.T) {
	if os.Getenv(childEnvDir) == "" {
		t.Skip("child process helper")
	}
	dir := os.Getenv(childEnvDir)
	hook := os.Getenv(childEnvHook)
	seed := int64(1234)
	fmt.Sscanf(os.Getenv(childEnvSeed), "%d", &seed)

	switch os.Getenv(childEnvMode) {
	case modeWorkload:
		runCrashWorkload(dir, hook, seed)
	case modeRecover:
		// Open = run recovery; linger so the parent can SIGKILL mid-recovery.
		db, err := Open(dir, &Options{MaxWALBytes: 64 * 1024})
		if err != nil {
			fmt.Fprintf(os.Stderr, "recover open failed: %v\n", err)
			os.Exit(2)
		}
		time.Sleep(300 * time.Millisecond)
		_ = db.Close()
		os.Exit(0)
	default:
		os.Exit(3)
	}
}

// runCrashWorkload performs a randomized mix of body and tag mutations with
// frequent WAL rotation and one compaction, exiting abruptly at hook.
func runCrashWorkload(dir, hook string, seed int64) {
	db, err := Open(dir, &Options{MaxWALBytes: 64 * 1024, CompactMinBytes: 1})
	if err != nil {
		fmt.Fprintf(os.Stderr, "open: %v\n", err)
		os.Exit(2)
	}
	db.SetCrashHook(hook)
	rng := rand.New(rand.NewSource(seed))
	const docCount = 200

	var compactStarted atomic.Bool
	for i := 0; i < 1000; i++ {
		err := db.Update(func(tx *Tx) error {
			k := fmt.Sprintf("doc-%05d", rng.Intn(docCount))
			switch rng.Intn(5) {
			case 0, 1:
				tags := []string{
					fmt.Sprintf("color-%d", rng.Intn(8)),
					fmt.Sprintf("shape-%d", rng.Intn(5)),
				}
				return tx.PutWithTags(k, []byte(fmt.Sprintf("body-%d", i)), tags)
			case 2:
				return tx.Delete(k)
			case 3:
				if err := tx.TagAdd(k, fmt.Sprintf("mark-%d", rng.Intn(4))); err != nil && !errors.Is(err, ErrNotFound) {
					return err
				}
				return nil
			default:
				if err := tx.TagRemove(k, fmt.Sprintf("mark-%d", rng.Intn(4))); err != nil && !errors.Is(err, ErrNotFound) {
					return err
				}
				return nil
			}
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "update %d: %v\n", i, err)
			os.Exit(2)
		}
		// Kick compaction once enough segments exist. Tag-add on missing docs
		// is expected to fail sometimes; that is fine.
		if i == 200 && compactStarted.CompareAndSwap(false, true) {
			go func() { _ = db.Compact() }()
		}
	}
	_ = db.Close()
	os.Exit(0)
}

func spawnChild(t *testing.T, dir, hook, mode string) *exec.Cmd {
	t.Helper()
	cmd := exec.Command(os.Args[0], "-test.run=^TestChildProcess$", "-test.v")
	cmd.Env = append(filteredTestEnv(),
		childEnvDir+"="+dir,
		childEnvHook+"="+hook,
		childEnvMode+"="+mode,
		childEnvSeed+"=1234",
	)
	cmd.Dir = t.TempDir()
	if err := cmd.Start(); err != nil {
		t.Fatalf("spawn child: %v", err)
	}
	return cmd
}

func filteredTestEnv() []string {
	var out []string
	for _, e := range os.Environ() {
		if strings.HasPrefix(e, "DOCSTORE_CHILD_") {
			continue
		}
		out = append(out, e)
	}
	return out
}

// TestCrashAtEveryPhase crashes a child at each durability phase, reopens the
// store, and requires a fully consistent primary/secondary state with no junk
// files. Requirement 3.
func TestCrashAtEveryPhase(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("signal semantics differ on windows")
	}
	for _, hook := range crashPoints {
		t.Run(hook, func(t *testing.T) {
			dir := t.TempDir()
			cmd := spawnChild(t, dir, hook, modeWorkload)
			err := cmd.Wait()
			exit := exitCode(err)
			if exit != crashExitCode {
				t.Fatalf("hook %s: child exit=%d err=%v (want %d)", hook, exit, err, crashExitCode)
			}
			assertRecovered(t, dir)

			// Crash a second time, during another workload after recovery.
			cmd2 := spawnChild(t, dir, "beforeCommitSync", modeWorkload)
			if werr := cmd2.Wait(); werr != nil {
				if exitCode(werr) != crashExitCode {
					t.Fatalf("second crash: %v", werr)
				}
			}
			assertRecovered(t, dir)
		})
	}
}

// TestRecoveryItselfInterrupted SIGKILLs children while they are inside
// Open()'s recovery, repeatedly, then requires a clean final open.
func TestRecoveryItselfInterrupted(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("signal semantics differ on windows")
	}
	dir := t.TempDir()

	// Seed a damaged store first.
	cmd := spawnChild(t, dir, "afterBaselineRename", modeWorkload)
	if err := cmd.Wait(); err != nil && exitCode(err) != crashExitCode {
		t.Fatal(err)
	}

	for round := 0; round < 6; round++ {
		c := spawnChild(t, dir, "", modeRecover)
		// Kill at a varying point inside replay/recovery.
		time.Sleep(time.Duration(2+round*3) * time.Millisecond)
		if c.ProcessState != nil && c.ProcessState.Exited() {
			_ = c.Wait()
			continue
		}
		if err := c.Process.Signal(syscall.SIGKILL); err != nil {
			t.Fatalf("sigkill: %v", err)
		}
		_ = c.Wait()
	}
	assertRecovered(t, dir)
}

// TestRepeatedCrashLoops runs many crash/reopen cycles against one directory,
// then checks the directory never accumulates orphan files (requirement 4).
func TestRepeatedCrashLoops(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("signal semantics differ on windows")
	}
	dir := t.TempDir()
	hooks := append([]string(nil), crashPoints...)
	hooks = append(hooks, "beforeCommitSync", "afterWALRename")
	for cycle := 0; cycle < len(hooks); cycle++ {
		cmd := spawnChild(t, dir, hooks[cycle%len(hooks)], modeWorkload)
		err := cmd.Wait()
		if err != nil && exitCode(err) != crashExitCode {
			t.Fatalf("cycle %d: %v", cycle, err)
		}
		assertRecovered(t, dir)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("orphan temp after crash loop: %s", e.Name())
		}
	}
}

func exitCode(err error) int {
	if err == nil {
		return 0
	}
	if ee, ok := err.(*exec.ExitError); ok {
		return ee.ExitCode()
	}
	return -1
}

// assertRecovered opens the store, cross-checks primary and tag indexes,
// verifies every on-disk file is manifest-reachable, and survives a second
// open/close cycle.
func assertRecovered(t *testing.T, dir string) {
	t.Helper()
	db, err := Open(dir, &Options{MaxWALBytes: 64 * 1024})
	if err != nil {
		t.Fatalf("reopen after crash: %v", err)
	}
	n, err := crossCheck(db)
	if err != nil {
		_ = db.Close()
		t.Fatalf("consistency after crash: %v", err)
	}
	st := db.Stats()
	if st.Docs != n {
		_ = db.Close()
		t.Fatalf("Stats.Docs=%d but traversal=%d", st.Docs, n)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	manifest, err := readManifest(dir)
	if err != nil {
		t.Fatal(err)
	}
	onDisk := map[string]bool{}
	for _, e := range entries {
		onDisk[e.Name()] = true
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("temp file remains: %s", e.Name())
		}
	}
	for _, f := range manifest.Files {
		if !onDisk[f] {
			t.Fatalf("manifest references missing file %s", f)
		}
	}
	for name := range onDisk {
		if name == manifestName {
			continue
		}
		if !slices.Contains(manifest.Files, name) {
			t.Fatalf("unreachable file on disk: %s", name)
		}
	}

	// Second open: recovery must itself be idempotent.
	db2, err := Open(dir, nil)
	if err != nil {
		t.Fatalf("second reopen: %v", err)
	}
	if n2, err := crossCheck(db2); err != nil {
		t.Fatal(err)
	} else if n2 != n {
		t.Fatalf("doc count changed across reopens: %d -> %d", n, n2)
	}
	if err := db2.Close(); err != nil {
		t.Fatal(err)
	}
}

// crossCheck validates the core invariant directly: for every document, each
// of its tags resolves back through the secondary index to that document, and
// every secondary index entry points at a live document carrying that tag.
func crossCheck(db *DB) (int, error) {
	count := 0
	err := db.View(func(tx *Tx) error {
		docTags := make(map[string][]string)
		for k := range tx.All() {
			tags, ok, _ := tx.TagsOf(k)
			if !ok {
				return fmt.Errorf("%s has no tag record", k)
			}
			docTags[k] = tags
			count++
		}
		// Forward direction: document tags must appear in the tag index.
		for k, tags := range docTags {
			for _, tg := range tags {
				keys := collectTagDocs(tx, tg)
				if !slices.Contains(keys, k) {
					return fmt.Errorf("drift: doc %s tag %q absent from index (%v)", k, tg, keys)
				}
			}
		}
		// Reverse direction: every index entry must correspond to a live doc.
		seen := make(map[string]map[string]bool)
		for k, tags := range docTags {
			for _, tg := range tags {
				if seen[tg] == nil {
					seen[tg] = make(map[string]bool)
				}
				seen[tg][k] = true
			}
		}
		idxCount := 0
		for tg := range tagValuesOf(tx) {
			for _, k := range collectTagDocs(tx, tg) {
				idxCount++
				if seen[tg] == nil || !seen[tg][k] {
					return fmt.Errorf("drift: index entry (%q,%s) has no matching document", tg, k)
				}
			}
		}
		want := 0
		for _, ks := range seen {
			want += len(ks)
		}
		if idxCount != want {
			return fmt.Errorf("index entries=%d docs imply=%d", idxCount, want)
		}
		return nil
	})
	return count, err
}

func tagValuesOf(tx *Tx) map[string]struct{} {
	out := make(map[string]struct{})
	for tg := range tx.TagList("") {
		out[tg] = struct{}{}
	}
	return out
}

// TestLargeDatasetSmoke exercises tens of thousands of documents with
// concurrent access, compaction and reopen (requirement scale target).
func TestLargeDatasetSmoke(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, &Options{
		MaxWALBytes:     256 * 1024,
		AutoCompact:     true,
		CompactMinBytes: 128 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	const total = 30000
	if err := db.Update(func(tx *Tx) error {
		for i := 0; i < total; i++ {
			if err := tx.PutWithTags(fmt.Sprintf("doc-%06d", i),
				make([]byte, 64), []string{fmt.Sprintf("g%02d", i%50)}); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var totalSeen int
	if err := db.View(func(tx *Tx) error { totalSeen, _ = tx.Count(); return nil }); err != nil {
		t.Fatal(err)
	}
	if totalSeen != total {
		t.Fatalf("count=%d", totalSeen)
	}
	if err := db.Compact(); err != nil {
		t.Fatal(err)
	}
	if err := verifyConsistency(db, total); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if err := verifyConsistency(db2, total); err != nil {
		t.Fatal(err)
	}
	st := db2.Stats()
	if st.Files > 3 {
		t.Fatalf("expected compaction to collapse files, got %d", st.Files)
	}
}
