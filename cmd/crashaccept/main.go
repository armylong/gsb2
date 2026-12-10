// Command crashaccept is the crash-recovery acceptance driver for task 50120.
//
// It boots the real transferd binary, seeds locations and opens two persisted
// old snapshots, then runs two consecutive workload phases. In each phase a
// killer goroutine SIGKILLs the server process while a batch of HTTP
// operations is in flight (timed by counting HTTP attempts), the driver's
// clients keep retrying the SAME business ids against a restarted server, and
// the driver verifies:
//
//   - every transaction acknowledged before the kill still exists with the
//     exact sequence;
//   - a full idempotent re-sweep of every business id returns the same
//     sequence with replayed=true (retry takes effect at most once);
//   - committed count matches exactly the expected unique business count;
//   - the net-zero oracle holds at latest;
//   - the two pre-restart snapshot ids still answer full-table and every
//     single-location query consistently after two kills/restarts and
//     background compaction;
//   - a brand-new client/snapshot can still write after restart.
//
// The report is written as JSON; the process exits non-zero on any failure.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"math/rand/v2"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"gsb50120/internal/htclient"
	"gsb50120/internal/workload"
)

type Check struct {
	Name   string `json:"name"`
	OK     bool   `json:"ok"`
	Detail string `json:"detail,omitempty"`
}

type PhaseReport struct {
	Phase              int       `json:"phase"`
	Prefix             string    `json:"prefix"`
	Pairs              int       `json:"pairs"`
	TotalOps           int       `json:"total_ops"`
	StartedAt          time.Time `json:"started_at"`
	KillTargetRequests int64     `json:"kill_target_requests"`
	RequestsAtKill     int64     `json:"requests_at_kill"`
	KillFired          bool      `json:"kill_fired"`
	KillAt             time.Time `json:"kill_at,omitempty"`
	KillLatencyMS      int64     `json:"kill_latency_ms"`
	RestartedAt        time.Time `json:"restarted_at,omitempty"`
	WorkerFailures     int64     `json:"worker_failures"`
	AckedBeforeKill    int       `json:"acked_before_kill"`
	AckedVerified      int       `json:"acked_verified"`
	SweepChecked       int       `json:"idempotent_sweep_checked"`
	SweepFailures      int       `json:"idempotent_sweep_failures"`
	SnapshotChecks     int       `json:"snapshot_location_checks"`
	Checks             []Check   `json:"checks"`
	Pass               bool      `json:"pass"`
}

type CrashReport struct {
	StartedAt  time.Time     `json:"started_at"`
	FinishedAt time.Time     `json:"finished_at"`
	ServerBin  string        `json:"server_bin"`
	WorkDir    string        `json:"workdir"`
	Port       int           `json:"port"`
	Locations  int           `json:"locations"`
	Balance    int64         `json:"initial_balance"`
	Pairs      int           `json:"pairs_per_phase"`
	Workers    int           `json:"workers"`
	Snapshots  []SnapshotRef `json:"old_snapshots"`
	Phases     []PhaseReport `json:"phases"`
	Pass       bool          `json:"pass"`
	Failures   []string      `json:"failures,omitempty"`
}

type SnapshotRef struct {
	ID  uint64 `json:"id"`
	Seq uint64 `json:"seq"`
}

type serverProcess struct {
	bin          string
	dir          string
	addr         string
	port         int
	compactEvery uint64
	batchWaitMS  int
	logPath      string
	logFile      *os.File
	cmd          *exec.Cmd
}

func freePort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port, nil
}

func startServer(bin, dir string, port int, compactEvery uint64, batchWaitMS int) (*serverProcess, error) {
	storeDir := filepath.Join(dir, "store")
	if err := os.MkdirAll(storeDir, 0o755); err != nil {
		return nil, err
	}
	logPath := filepath.Join(dir, "server.log")
	lf, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	addr := fmt.Sprintf("127.0.0.1:%d", port)
	cmd := exec.Command(bin,
		"-dir", storeDir,
		"-addr", addr,
		"-compact-every", fmt.Sprintf("%d", compactEvery),
		"-batch-wait-ms", fmt.Sprintf("%d", batchWaitMS),
		"-max-batch", "256",
	)
	cmd.Stdout = lf
	cmd.Stderr = lf
	if err := cmd.Start(); err != nil {
		lf.Close()
		return nil, err
	}
	sp := &serverProcess{
		bin: bin, dir: dir, addr: addr, port: port,
		compactEvery: compactEvery, batchWaitMS: batchWaitMS,
		logPath: logPath, logFile: lf, cmd: cmd,
	}
	c := htclient.New("http://" + addr)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := c.WaitHealth(ctx, 15*time.Second); err != nil {
		_ = sp.Kill()
		return nil, fmt.Errorf("server at %s did not become healthy: %w (see %s)", addr, err, logPath)
	}
	return sp, nil
}

func (s *serverProcess) Kill() error {
	if s.cmd == nil || s.cmd.Process == nil {
		return nil
	}
	_ = s.cmd.Process.Kill() // SIGKILL: no graceful WAL flush, exactly the crash scenario
	_ = s.cmd.Wait()
	if s.logFile != nil {
		_ = s.logFile.Close()
		s.logFile = nil
	}
	return nil
}

func main() {
	serverBin := flag.String("server", "acceptance/bin/transferd", "path to transferd binary")
	workDir := flag.String("workdir", "acceptance/data/crash", "working/data directory")
	reportPath := flag.String("report", "acceptance/results/crash-report.json", "report JSON output")
	pairs := flag.Int("pairs", 3000, "transfer+reversal pairs per phase (records = 2*pairs)")
	locs := flag.Int("locs", 120, "seeded locations")
	balance := flag.Int64("balance", 10_000_000, "initial balance per location")
	workers := flag.Int("workers", 16, "client workers")
	compactEvery := flag.Uint64("compact-every", 200, "background compaction interval passed to transferd")
	portFlag := flag.Int("port", 0, "fixed port (0 = free port)")
	flag.Parse()

	report := &CrashReport{
		StartedAt: time.Now(), ServerBin: *serverBin, WorkDir: *workDir,
		Locations: *locs, Balance: *balance, Pairs: *pairs, Workers: *workers,
	}
	fail := func(format string, args ...any) {
		msg := fmt.Sprintf(format, args...)
		report.Failures = append(report.Failures, msg)
		fmt.Fprintln(os.Stderr, "FAIL:", msg)
	}

	if _, err := os.Stat(*serverBin); err != nil {
		fail("server binary not found (%s): %v — build it first", *serverBin, err)
		writeReport(*reportPath, report)
		os.Exit(2)
	}
	if err := os.RemoveAll(*workDir); err != nil {
		fail("clean workdir: %v", err)
	}
	if err := os.MkdirAll(*workDir, 0o755); err != nil {
		fail("mkdir workdir: %v", err)
		writeReport(*reportPath, report)
		os.Exit(2)
	}
	port := *portFlag
	if port == 0 {
		p, err := freePort()
		if err != nil {
			fail("free port: %v", err)
			writeReport(*reportPath, report)
			os.Exit(2)
		}
		port = p
	}
	report.Port = port

	ctx := context.Background()
	srv, err := startServer(*serverBin, *workDir, port, *compactEvery, 1)
	if err != nil {
		fail("first server start: %v", err)
		writeReport(*reportPath, report)
		os.Exit(2)
	}
	current := srv
	defer func() { _ = current.Kill() }() // clean up the final (post-restart) server

	c := htclient.New("http://" + srv.addr)
	locMap := make(map[string]int64, *locs)
	for i := 0; i < *locs; i++ {
		locMap[fmt.Sprintf("L%05d", i)] = *balance
	}
	if _, err := c.Seed(ctx, "seed", locMap); err != nil {
		fail("seed: %v", err)
		writeReport(*reportPath, report)
		os.Exit(2)
	}
	snapA, err := c.CreateSnapshot(ctx, "crash-old-view-A")
	if err != nil {
		fail("snapshot A: %v", err)
	}
	snapB, err := c.CreateSnapshot(ctx, "crash-old-view-B")
	if err != nil {
		fail("snapshot B: %v", err)
	}
	if snapA != nil {
		report.Snapshots = append(report.Snapshots, SnapshotRef{ID: snapA.ID, Seq: snapA.Seq})
	}
	if snapB != nil {
		report.Snapshots = append(report.Snapshots, SnapshotRef{ID: snapB.ID, Seq: snapB.Seq})
	}

	for phase := 1; phase <= 2; phase++ {
		plan := workload.Generate(workload.Config{
			Seed:       uint64(9000 + phase*7919),
			Locations:  *locs,
			InitialBal: *balance,
			Pairs:      *pairs,
			Prefix:     fmt.Sprintf("P%d-", phase),
			QtyMax:     200,
		})
		pr, next := runCrashPhase(ctx, phase, plan, c, current, *workers, report.Snapshots, locMap)
		report.Phases = append(report.Phases, pr)
		current = next
		if !pr.Pass {
			report.Failures = append(report.Failures, fmt.Sprintf("phase %d verification failed", phase))
		}
	}

	st, err := c.Stats(ctx)
	if err == nil {
		fmt.Printf("final stats: committed=%d seq=%d compactions=%d checkpointSeq=%d wal=%dB cp=%dB\n",
			st.CommittedTxns, st.AppliedSeq, st.Compactions, st.LastCheckpointSeq, st.WALBytes, st.CheckpointBytes)
	}
	report.FinishedAt = time.Now()
	report.Pass = len(report.Failures) == 0 && allPhasesPass(report.Phases)
	if err := writeReport(*reportPath, report); err != nil {
		fmt.Fprintln(os.Stderr, "write report:", err)
		os.Exit(2)
	}
	fmt.Printf("\ncrash acceptance PASS=%v report=%s\n", report.Pass, *reportPath)
	if !report.Pass {
		os.Exit(1)
	}
}

func allPhasesPass(ps []PhaseReport) bool {
	for _, p := range ps {
		if !p.Pass {
			return false
		}
	}
	return len(ps) == 2
}

func writeReport(path string, r *CrashReport) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// runCrashPhase executes one kill-and-recovery phase and its verification.
// It returns the phase report and the server process that is alive at the end
// (the restarted one after the kill).
func runCrashPhase(ctx context.Context, phase int, plan *workload.Plan, c *htclient.Client, srv *serverProcess, workers int, oldSnaps []SnapshotRef, initial map[string]int64) (PhaseReport, *serverProcess) {
	rep := PhaseReport{
		Phase: phase, Prefix: plan.Config.Prefix, Pairs: len(plan.Pairs),
		TotalOps: plan.Records(), StartedAt: time.Now(),
	}
	pctx, cancel := context.WithTimeout(ctx, 20*time.Minute)
	defer cancel()

	var currentMu sync.Mutex
	current := srv
	killed := atomic.Bool{}
	var ackMu sync.Mutex
	ackedBeforeKill := make(map[string]uint64)
	var firstWorkerErr atomic.Pointer[string]
	var workerFailures atomic.Int64

	// Deterministic kill target: somewhere between 12% and 55% of all HTTP
	// operations, so the kill lands well inside the batch.
	rng := rand.New(rand.NewPCG(uint64(phase*104729+17), 0x50120))
	total := int64(plan.Records())
	lo := total * 12 / 100
	hi := total * 55 / 100
	target := lo + rng.Int64N(hi-lo+1)
	if target < 200 {
		target = 200
	}
	rep.KillTargetRequests = target
	// The client request counter is cumulative across phases; measure this
	// phase's own attempts against the baseline captured now.
	reqBase := c.Requests.Load()

	killerDone := make(chan struct{})
	go func() {
		defer close(killerDone)
		deadline := time.Now().Add(3 * time.Minute)
		for time.Now().Before(deadline) {
			if c.Requests.Load()-reqBase >= target {
				rep.RequestsAtKill = c.Requests.Load() - reqBase
				rep.KillFired = true
				rep.KillAt = time.Now()
				rep.KillLatencyMS = time.Since(rep.StartedAt).Milliseconds()
				currentMu.Lock()
				victim := current
				currentMu.Unlock()
				_ = victim.Kill() // SIGKILL mid-batch
				killed.Store(true)
				// Restart immediately so in-flight retries can converge.
				ns, err := startServer(victim.bin, victim.dir, victim.port, victim.compactEvery, victim.batchWaitMS)
				rep.RestartedAt = time.Now()
				if err != nil {
					msg := "restart server: " + err.Error()
					firstWorkerErr.CompareAndSwap(nil, &msg)
					return
				}
				currentMu.Lock()
				current = ns
				currentMu.Unlock()
				if err := c.WaitHealth(pctx, 30*time.Second); err != nil {
					msg := "wait restart health: " + err.Error()
					firstWorkerErr.CompareAndSwap(nil, &msg)
				}
				return
			}
			time.Sleep(2 * time.Millisecond)
		}
	}()

	jobs := make(chan int)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				if pctx.Err() != nil {
					return
				}
				pr := plan.Pairs[i]
				tr, err := c.TransferResult(pctx, pr.TransferBiz, pr.From, pr.To, pr.Quantity)
				if err != nil {
					workerFailures.Add(1)
					msg := fmt.Sprintf("transfer %s: %v", pr.TransferBiz, err)
					firstWorkerErr.CompareAndSwap(nil, &msg)
					return
				}
				if !killed.Load() {
					ackMu.Lock()
					ackedBeforeKill[pr.TransferBiz] = tr.Sequence
					ackMu.Unlock()
				}
				rr, err := c.ReverseResult(pctx, pr.ReversalBiz, pr.TransferBiz)
				if err != nil {
					workerFailures.Add(1)
					msg := fmt.Sprintf("reverse %s: %v", pr.ReversalBiz, err)
					firstWorkerErr.CompareAndSwap(nil, &msg)
					return
				}
				if !killed.Load() {
					ackMu.Lock()
					ackedBeforeKill[pr.ReversalBiz] = rr.Sequence
					ackMu.Unlock()
				}
			}
		}()
	}
	for i := range plan.Pairs {
		select {
		case jobs <- i:
		case <-pctx.Done():
		}
	}
	close(jobs)
	wg.Wait()
	<-killerDone

	rep.WorkerFailures = workerFailures.Load()
	rep.AckedBeforeKill = len(ackedBeforeKill)
	currentMu.Lock()
	alive := current
	currentMu.Unlock()

	// ---- verification ----
	addCheck := func(name string, ok bool, detail string) {
		rep.Checks = append(rep.Checks, Check{Name: name, OK: ok, Detail: detail})
		if !ok {
			fmt.Printf("  [phase %d] CHECK FAIL %s: %s\n", phase, name, detail)
		} else {
			fmt.Printf("  [phase %d] check ok: %s %s\n", phase, name, detail)
		}
	}

	if e := firstWorkerErr.Load(); e != nil {
		addCheck("workers-completed", false, *e)
	} else {
		addCheck("workers-completed", rep.WorkerFailures == 0, fmt.Sprintf("all %d pairs retried to success", len(plan.Pairs)))
	}
	addCheck("kill-landed-mid-batch", rep.KillFired,
		fmt.Sprintf("target=%d attemptsAtKill=%d killAfter=%dms", rep.KillTargetRequests, rep.RequestsAtKill, rep.KillLatencyMS))

	// 1. Exactly the expected number of distinct committed records. Each
	//    earlier phase also appended one extra fresh transfer+reversal pair
	//    in its "new write after restart" check (the current phase's own pair
	//    is added only after this count check).
	expectedTxns := uint64(1 + 2*phase*len(plan.Pairs) + 2*(phase-1))
	if st, err := c.Stats(pctx); err != nil {
		addCheck("committed-count", false, "stats: "+err.Error())
	} else {
		addCheck("committed-count", st.CommittedTxns == expectedTxns,
			fmt.Sprintf("committed=%d expected=%d compactions=%d", st.CommittedTxns, expectedTxns, st.Compactions))
	}

	// 2. Every transaction acknowledged before the kill survives with its seq.
	ackMu.Lock()
	acks := make([]ackPair, 0, len(ackedBeforeKill))
	for b, sq := range ackedBeforeKill {
		acks = append(acks, ackPair{biz: b, seq: sq})
	}
	ackMu.Unlock()
	sortAcks(acks)
	ackBad := 0
	for _, a := range acks {
		txn, err := c.GetTxn(pctx, a.biz)
		if err != nil || txn.Sequence != a.seq {
			ackBad++
			if ackBad <= 5 {
				addCheck("acked-durable", false, fmt.Sprintf("%s acked seq=%d lookup err=%v", a.biz, a.seq, err))
			}
		}
	}
	rep.AckedVerified = len(acks) - ackBad
	addCheck("acked-before-kill-durable", ackBad == 0,
		fmt.Sprintf("verified %d/%d acknowledged transactions with identical sequence", rep.AckedVerified, len(acks)))

	// 3. Full idempotent re-sweep of every business id: replay must return the
	//    same sequence and replayed=true, and create no new record.
	sweepChecked, sweepBad := sweepAll(pctx, c, plan, workers)
	rep.SweepChecked = sweepChecked
	rep.SweepFailures = int(sweepBad)
	addCheck("retry-at-most-once", sweepBad == 0,
		fmt.Sprintf("re-swept %d business operations; failures=%d", sweepChecked, sweepBad))
	if st, err := c.Stats(pctx); err == nil {
		addCheck("count-stable-after-sweep", st.CommittedTxns == expectedTxns,
			fmt.Sprintf("committed=%d expected=%d", st.CommittedTxns, expectedTxns))
	}

	// 4. Net-zero oracle at the latest view.
	inv, err := c.Inventory(pctx, 0, 0)
	if err != nil {
		addCheck("latest-export", false, err.Error())
	} else {
		mm := workload.CompareInitial(plan, inv.Balances)
		addCheck("latest-net-zero-oracle", len(mm) == 0,
			fmt.Sprintf("locations=%d total=%d mismatches=%d", len(inv.Balances), inv.Total, len(mm)))
		if len(mm) > 0 {
			addCheck("oracle-sample", false, fmt.Sprintf("first mismatch: %+v", mm[0]))
		}
	}

	// 5. Old snapshots from before the first kill still resolve, full table
	//    equals every single-location query, and both equal the seed oracle.
	snapChecks := 0
	snapBad := 0
	for _, sn := range oldSnaps {
		si, err := c.Inventory(pctx, sn.ID, 0)
		if err != nil {
			snapBad++
			addCheck(fmt.Sprintf("old-snapshot-%d-export", sn.ID), false, err.Error())
			continue
		}
		for _, id := range plan.LocationIDs {
			snapChecks++
			lb, err := c.LocationBalance(pctx, id, sn.ID, 0)
			if err != nil {
				snapBad++
				continue
			}
			if lb.Balance != si.Balances[id] || lb.Balance != initial[id] {
				snapBad++
				if snapBad <= 5 {
					addCheck("old-snapshot-full-vs-point", false,
						fmt.Sprintf("snap=%d loc=%s full=%d point=%d seed=%d seq=%d",
							sn.ID, id, si.Balances[id], lb.Balance, initial[id], lb.Seq))
				}
			}
		}
	}
	rep.SnapshotChecks = snapChecks
	addCheck("old-views-survive-restart-and-compaction", snapBad == 0,
		fmt.Sprintf("%d snapshot/location point checks across %d persisted old snapshots; bad=%d", snapChecks, len(oldSnaps), snapBad))

	// 6. A brand-new snapshot opened after restart is internally consistent.
	newSn, err := c.CreateSnapshot(pctx, fmt.Sprintf("after-phase-%d-new-reader", phase))
	if err != nil {
		addCheck("new-snapshot", false, err.Error())
	} else {
		ni, ierr := c.Inventory(pctx, newSn.ID, 0)
		if ierr != nil {
			addCheck("new-reader-view-parity", false, "inventory: "+ierr.Error())
		} else {
			bad := 0
			for _, id := range plan.LocationIDs {
				lb, err := c.LocationBalance(pctx, id, newSn.ID, 0)
				if err != nil || lb.Balance != ni.Balances[id] {
					bad++
				}
			}
			addCheck("new-reader-view-parity", bad == 0, fmt.Sprintf("new snapshot id=%d seq=%d location checks=%d bad=%d",
				newSn.ID, newSn.Seq, len(plan.LocationIDs), bad))
		}
	}

	// 7. New business can still be processed after restart (a fresh pair that
	//    is itself reversed, restoring the oracle).
	newBiz := fmt.Sprintf("%sNEW-T-0000000", plan.Config.Prefix)
	newRBiz := fmt.Sprintf("%sNEW-R-0000000", plan.Config.Prefix)
	tr, err := c.TransferResult(pctx, newBiz, "L00000", "L00001", 1)
	if err != nil || tr.Replayed {
		addCheck("new-write-after-restart", false, fmt.Sprintf("transfer result=%+v err=%v", tr, err))
	} else if _, err := c.ReverseResult(pctx, newRBiz, newBiz); err != nil {
		addCheck("new-write-after-restart", false, "reverse: "+err.Error())
	} else {
		l0, e0 := c.LocationBalance(pctx, "L00000", 0, 0)
		l1, e1 := c.LocationBalance(pctx, "L00001", 0, 0)
		// The fresh transfer was already reversed by newRBiz, so both
		// locations must be back at their seeded balances.
		ok := e0 == nil && e1 == nil &&
			l0.Balance == initial["L00000"] && l1.Balance == initial["L00001"]
		addCheck("new-write-after-restart", ok,
			fmt.Sprintf("fresh transfer+reversal settled; L00000=%d (seed %d), L00001=%d (seed %d)",
				balanceOrMinus(l0), initial["L00000"], balanceOrMinus(l1), initial["L00001"]))
	}

	// 8. Compaction actually ran (interval 500 against thousands of records).
	if st, err := c.Stats(pctx); err == nil {
		addCheck("background-compaction-ran", st.Compactions > 0,
			fmt.Sprintf("compactions=%d checkpointSeq=%d", st.Compactions, st.LastCheckpointSeq))
		if _, err := c.Compact(pctx); err != nil {
			addCheck("forced-compaction", false, err.Error())
		} else {
			addCheck("forced-compaction", true, "POST /v1/admin/compact ok")
		}
	}

	rep.Pass = rep.KillFired && rep.WorkerFailures == 0 && rep.SweepFailures == 0 &&
		rep.AckedVerified == len(ackedBeforeKill) && snapBad == 0 &&
		allChecksOK(rep.Checks)
	return rep, alive
}

// sweepAll re-issues every pair's transfer and reversal with the same ids.
// Each call must be an idempotent replay of the exact same sequence.
func sweepAll(ctx context.Context, c *htclient.Client, plan *workload.Plan, workers int) (checked int, failures int64) {
	type job struct {
		biz, kind, ref, from, to string
		qty                      int64
		seq                      uint64
	}
	var jobs []job
	for _, p := range plan.Pairs {
		txn, err := c.GetTxn(ctx, p.TransferBiz)
		if err == nil {
			jobs = append(jobs, job{biz: p.TransferBiz, kind: "T", from: p.From, to: p.To, qty: p.Quantity, seq: txn.Sequence})
		}
		rtxn, err := c.GetTxn(ctx, p.ReversalBiz)
		if err == nil {
			jobs = append(jobs, job{biz: p.ReversalBiz, kind: "R", ref: p.TransferBiz, seq: rtxn.Sequence})
		}
	}
	jch := make(chan job)
	var wg sync.WaitGroup
	var f atomic.Int64
	var chk atomic.Int64
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jch {
				var res *htclient.Result
				var err error
				if j.kind == "T" {
					res, err = c.TransferResult(ctx, j.biz, j.from, j.to, j.qty)
				} else {
					res, err = c.ReverseResult(ctx, j.biz, j.ref)
				}
				chk.Add(1)
				if err != nil || res == nil || !res.Replayed || res.Sequence != j.seq {
					f.Add(1)
					if f.Load() <= 5 {
						fmt.Printf("  sweep failure biz=%s err=%v res=%+v expectedSeq=%d\n", j.biz, err, res, j.seq)
					}
				}
			}
		}()
	}
	for _, j := range jobs {
		jch <- j
	}
	close(jch)
	wg.Wait()
	return int(chk.Load()), f.Load()
}

func allChecksOK(cs []Check) bool {
	for _, c := range cs {
		if !c.OK {
			return false
		}
	}
	return true
}

type ackPair struct {
	biz string
	seq uint64
}

func balanceOrMinus(lb *htclient.LocationBalance) int64 {
	if lb == nil {
		return -1
	}
	return lb.Balance
}

func sortAcks(a []ackPair) {
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j-1].biz > a[j].biz; j-- {
			a[j-1], a[j] = a[j], a[j-1]
		}
	}
}
