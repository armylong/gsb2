// Command acceptbench runs the 500,000-record acceptance benchmark required by
// task 50120. It executes two identical deterministic workloads from fresh
// data directories:
//
//	A. no readers: pure write throughput baseline;
//	B. two readers each holding a pinned old snapshot, continuously exporting
//	   the full view and issuing single-location point queries while writes run.
//
// It checks the net-zero oracle (every transfer is paired with its reversal),
// full-vs-point agreement inside the pinned views, idempotent retries and the
// throughput ratio gate (reader phase >= 60% of the no-reader phase). Results
// are written as JSON for the reproducible acceptance report.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"gsb50120/internal/htclient"
	"gsb50120/internal/store"
	"gsb50120/internal/workload"
)

const gateThreshold = 0.60

// PhaseResult is one measured run.
type PhaseResult struct {
	Name               string                     `json:"name"`
	Driver             string                     `json:"driver"`
	DirOrAddr          string                     `json:"dir_or_addr"`
	Pairs              int                        `json:"pairs"`
	Records            int                        `json:"records"`
	Workers            int                        `json:"workers"`
	ElapsedMS          int64                      `json:"elapsed_ms"`
	RecordsPerSec      float64                    `json:"records_per_sec"`
	PairsPerSec        float64                    `json:"pairs_per_sec"`
	FailedPairs        int64                      `json:"failed_pairs"`
	ReaderCount        int                        `json:"reader_count,omitempty"`
	ReaderIterations   int64                      `json:"reader_iterations,omitempty"`
	ReaderPointChecks  int64                      `json:"reader_point_checks,omitempty"`
	ReaderMismatches   int                        `json:"reader_mismatches,omitempty"`
	ExhaustiveChecks   int                        `json:"exhaustive_location_checks,omitempty"`
	FinalMismatches    []workload.BalanceMismatch `json:"final_mismatches,omitempty"`
	ViewMismatches     []string                   `json:"view_mismatches,omitempty"`
	IdempotentRetries  int                        `json:"idempotent_retries"`
	IdempotentFailures int                        `json:"idempotent_failures"`
	CommittedTxns      uint64                     `json:"committed_txns"`
	Compactions        uint64                     `json:"compactions"`
	LastCheckpointSeq  uint64                     `json:"last_checkpoint_seq"`
	WALBytes           int64                      `json:"wal_bytes"`
	CheckpointBytes    int64                      `json:"checkpoint_bytes"`
	SnapshotSeqs       map[string]uint64          `json:"snapshot_seqs,omitempty"`
}

// RoundResult pairs the baseline and reader phases of one round.
type RoundResult struct {
	Round       int         `json:"round"`
	NoReader    PhaseResult `json:"no_reader"`
	WithReaders PhaseResult `json:"with_two_old_readers"`
	Ratio       float64     `json:"throughput_ratio_reader_over_baseline"`
	GatePass    bool        `json:"gate_pass"`
}

// BenchReport is the full reproducible result document.
type BenchReport struct {
	GeneratedAt    time.Time       `json:"generated_at"`
	GoVersion      string          `json:"go_version"`
	GOOS           string          `json:"goos"`
	GOARCH         string          `json:"goarch"`
	NumCPU         int             `json:"num_cpu"`
	HostNameHint   string          `json:"machine_hint,omitempty"`
	Threshold      float64         `json:"threshold"`
	Driver         string          `json:"driver"`
	Workers        int             `json:"workers"`
	BatchWaitMS    int             `json:"batch_wait_ms"`
	CompactEvery   uint64          `json:"compact_every"`
	ReaderPollMS   int             `json:"reader_poll_ms"`
	Rounds         int             `json:"round_count"`
	Workload       workload.Config `json:"workload_config"`
	WorkloadHash   string          `json:"workload_sha256"`
	RoundsResult   []RoundResult   `json:"rounds"`
	MedianRatio    float64         `json:"median_ratio"`
	Pass           bool            `json:"pass"`
	FailureReasons []string        `json:"failure_reasons,omitempty"`
}

type snapshotView interface {
	ExportSnapshotView(id uint64) (map[string]int64, uint64, error)
	BalanceSnapshotView(id uint64, loc string) (int64, error)
}

type libView struct{ st *store.Store }

// libOperator adapts *store.Store to workload.Operator (results are ignored
// by the bulk runner; the idempotency sweep inspects results directly).
type libOperator struct{ st *store.Store }

func (o libOperator) Transfer(ctx context.Context, businessID, from, to string, quantity int64) error {
	_, err := o.st.Transfer(ctx, businessID, from, to, quantity)
	return err
}
func (o libOperator) Reverse(ctx context.Context, businessID, refBusinessID string) error {
	_, err := o.st.Reverse(ctx, businessID, refBusinessID)
	return err
}

func (v libView) ExportSnapshotView(id uint64) (map[string]int64, uint64, error) {
	b, sn, err := v.st.ExportSnapshot(id)
	if err != nil {
		return nil, 0, err
	}
	return b, sn.Seq, nil
}
func (v libView) BalanceSnapshotView(id uint64, loc string) (int64, error) {
	b, _, err := v.st.BalanceSnapshot(id, loc)
	return b, err
}

type httpView struct{ c *htclient.Client }

func (v httpView) ExportSnapshotView(id uint64) (map[string]int64, uint64, error) {
	inv, err := v.c.Inventory(context.Background(), id, 0)
	if err != nil {
		return nil, 0, err
	}
	return inv.Balances, inv.Seq, nil
}
func (v httpView) BalanceSnapshotView(id uint64, loc string) (int64, error) {
	lb, err := v.c.LocationBalance(context.Background(), loc, id, 0)
	if err != nil {
		return 0, err
	}
	return lb.Balance, nil
}

// oldReader continuously reads one pinned view and checks full-vs-seed and
// sampled point queries against the same view.
type oldReader struct {
	name  string
	id    uint64
	view  snapshotView
	plan  *workload.Plan
	poll  time.Duration
	stop  chan struct{}
	wg    sync.WaitGroup
	iters atomic.Int64
	point atomic.Int64
	mu    sync.Mutex
	mm    []string
}

func newOldReader(name string, id uint64, view snapshotView, plan *workload.Plan, poll time.Duration) *oldReader {
	return &oldReader{name: name, id: id, view: view, plan: plan, poll: poll, stop: make(chan struct{})}
}

func (r *oldReader) addMM(format string, args ...any) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.mm) < 32 {
		r.mm = append(r.mm, fmt.Sprintf(r.name+": "+format, args...))
	}
}

func (r *oldReader) start() {
	r.wg.Add(1)
	go r.loop()
}

func (r *oldReader) stopAndWait() {
	close(r.stop)
	r.wg.Wait()
}

func (r *oldReader) loop() {
	defer r.wg.Done()
	r.once()
	t := time.NewTicker(r.poll)
	defer t.Stop()
	for {
		select {
		case <-r.stop:
			return
		case <-t.C:
			r.once()
		}
	}
}

func (r *oldReader) once() {
	bal, _, err := r.view.ExportSnapshotView(r.id)
	if err != nil {
		r.addMM("export failed: %v", err)
		return
	}
	r.iters.Add(1)
	for id, want := range r.plan.Initial {
		got, ok := bal[id]
		if !ok || got != want {
			r.addMM("full-table location %s expected %d got %d", id, want, got)
		}
	}
	n := r.plan.Config.Locations
	base := uint64(r.iters.Load())
	for k := 0; k < 16; k++ {
		idx := int((base*17 + uint64(k)*53) % uint64(n))
		loc := r.plan.LocationIDs[idx]
		got, err := r.view.BalanceSnapshotView(r.id, loc)
		r.point.Add(1)
		if err != nil {
			r.addMM("point query %s failed: %v", loc, err)
			continue
		}
		if got != r.plan.Initial[loc] {
			r.addMM("point query %s expected %d got %d", loc, r.plan.Initial[loc], got)
		}
	}
}

// verifyExhaustive compares the full export with a point query for EVERY
// location in the pinned view, and checks both against the seed oracle.
func (r *oldReader) verifyExhaustive() (checks int, mismatches []string) {
	bal, seq, err := r.view.ExportSnapshotView(r.id)
	if err != nil {
		return 0, []string{fmt.Sprintf("%s: exhaustive export failed: %v", r.name, err)}
	}
	for _, id := range r.plan.LocationIDs {
		checks++
		p, err := r.view.BalanceSnapshotView(r.id, id)
		if err != nil {
			mismatches = append(mismatches, fmt.Sprintf("%s: point %s error: %v", r.name, id, err))
			continue
		}
		if p != bal[id] {
			mismatches = append(mismatches, fmt.Sprintf("%s: full/point mismatch at %s: full=%d point=%d (seq=%d)",
				r.name, id, bal[id], p, seq))
		}
		if p != r.plan.Initial[id] {
			mismatches = append(mismatches, fmt.Sprintf("%s: pinned view %s drifted: seed=%d view=%d",
				r.name, id, r.plan.Initial[id], p))
		}
	}
	return checks, mismatches
}

func readerMismatches(rs []*oldReader) int {
	total := 0
	for _, r := range rs {
		r.mu.Lock()
		total += len(r.mm)
		r.mu.Unlock()
	}
	return total
}

func collectReaderMM(rs []*oldReader) []string {
	var out []string
	for _, r := range rs {
		r.mu.Lock()
		out = append(out, r.mm...)
		r.mu.Unlock()
	}
	return out
}

// idempotencySweep re-submits a deterministic sample of transfer business
// ids and requires the same sequence with replayed=true and no balance change.
func idempotencySweepLib(ctx context.Context, st *store.Store, plan *workload.Plan, sample int) (ok, fail int) {
	step := len(plan.Pairs) / sample
	if step < 1 {
		step = 1
	}
	for i := 0; i < len(plan.Pairs); i += step {
		if ok+fail >= sample {
			break
		}
		pr := plan.Pairs[i]
		before, _ := st.BalanceAt(st.LatestSeq(), pr.From)
		res, err := st.Transfer(ctx, pr.TransferBiz, pr.From, pr.To, pr.Quantity)
		if err != nil || !res.Replayed {
			fail++
			continue
		}
		rec, exists := st.GetTxn(pr.TransferBiz)
		if !exists || rec.Seq != res.Sequence {
			fail++
			continue
		}
		after, _ := st.BalanceAt(st.LatestSeq(), pr.From)
		if after != before {
			fail++ // retry must not move balances
			continue
		}
		ok++
	}
	return ok, fail
}

func idempotencySweepHTTP(ctx context.Context, c *htclient.Client, plan *workload.Plan, sample int) (ok, fail int) {
	step := len(plan.Pairs) / sample
	if step < 1 {
		step = 1
	}
	for i := 0; i < len(plan.Pairs); i += step {
		if ok+fail >= sample {
			break
		}
		pr := plan.Pairs[i]
		res, err := c.TransferResult(ctx, pr.TransferBiz, pr.From, pr.To, pr.Quantity)
		if err != nil || !res.Replayed {
			fail++
			continue
		}
		txn, err := c.GetTxn(ctx, pr.TransferBiz)
		if err != nil || txn.Sequence != res.Sequence {
			fail++
			continue
		}
		ok++
	}
	return ok, fail
}

func seedOps(plan *workload.Plan) []store.Op {
	ops := make([]store.Op, 0, len(plan.LocationIDs))
	for _, id := range plan.LocationIDs {
		ops = append(ops, store.Op{Loc: id, Delta: plan.Initial[id]})
	}
	return ops
}

func runLibPhase(ctx context.Context, name, dir string, cfg BenchFlags, plan *workload.Plan, withReaders bool) PhaseResult {
	res := PhaseResult{Name: name, Driver: "lib", DirOrAddr: dir, Pairs: len(plan.Pairs), Records: plan.Records(), Workers: cfg.Workers}
	sc := store.DefaultConfig(dir)
	sc.CompactEvery = cfg.CompactEvery
	sc.BatchWait = time.Duration(cfg.BatchWaitMS) * time.Millisecond
	sc.Logger = nil // quiet during benchmark; errors still returned
	st, err := store.Open(sc)
	if err != nil {
		res.FinalMismatches = []workload.BalanceMismatch{{Location: "__open__", Expected: 0, Actual: 0}}
		fmt.Fprintf(os.Stderr, "open store %s: %v\n", dir, err)
		return res
	}
	defer st.Close()

	if _, err := st.SeedLocations(ctx, "seed", seedOps(plan)); err != nil {
		fmt.Fprintf(os.Stderr, "seed: %v\n", err)
		return res
	}

	var readers []*oldReader
	view := libView{st: st}
	if withReaders {
		res.ReaderCount = 2
		seqs := map[string]uint64{}
		for i, label := range []string{"bench-reader-A", "bench-reader-B"} {
			sn, err := st.OpenSnapshot(label)
			if err != nil {
				fmt.Fprintf(os.Stderr, "open snapshot: %v\n", err)
				return res
			}
			seqs[label] = sn.Seq
			r := newOldReader(label, sn.ID, view, plan, time.Duration(cfg.ReaderPollMS)*time.Millisecond)
			r.start()
			readers = append(readers, r)
			_ = i
		}
		res.SnapshotSeqs = seqs
	}

	rep, err := workload.RunPairs(ctx, plan, cfg.Workers, libOperator{st: st}, func(done, total int) {
		if done%25000 == 0 || done == total {
			fmt.Printf("  [%s] pairs %d/%d\n", name, done, total)
		}
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "run pairs: %v\n", err)
		return res
	}
	res.FailedPairs = rep.FailedPairs
	res.ElapsedMS = rep.Elapsed.Milliseconds()
	res.RecordsPerSec = rep.RecordsPerSec
	res.PairsPerSec = float64(len(plan.Pairs)) / rep.Elapsed.Seconds()

	if withReaders {
		for _, r := range readers {
			r.stopAndWait()
			res.ReaderIterations += r.iters.Load()
			res.ReaderPointChecks += r.point.Load()
		}
		var checks int
		var mm []string
		for _, r := range readers {
			c, m := r.verifyExhaustive()
			checks += c
			mm = append(mm, m...)
			mm = append(mm, collectReaderMM([]*oldReader{r})...)
		}
		res.ExhaustiveChecks = checks
		res.ViewMismatches = mm
		res.ReaderMismatches = readerMismatches(readers)
	}

	latest, err := st.ExportAt(st.LatestSeq())
	if err == nil {
		res.FinalMismatches = workload.CompareInitial(plan, latest)
	}
	res.IdempotentRetries, res.IdempotentFailures = idempotencySweepLib(ctx, st, plan, 256)

	st2 := st.Stats()
	res.CommittedTxns = st2.CommittedTxns
	res.Compactions = st2.Compactions
	res.LastCheckpointSeq = st2.LastCheckpointSeq
	res.WALBytes = st2.WALBytes
	res.CheckpointBytes = st2.CheckpointBytes
	return res
}

func runHTTPPhase(ctx context.Context, name, addr string, cfg BenchFlags, plan *workload.Plan, withReaders bool) PhaseResult {
	res := PhaseResult{Name: name, Driver: "http", DirOrAddr: addr, Pairs: len(plan.Pairs), Records: plan.Records(), Workers: cfg.Workers}
	c := htclient.New("http://" + addr)
	if err := c.WaitHealth(ctx, 10*time.Second); err != nil {
		fmt.Fprintf(os.Stderr, "server not reachable: %v\n", err)
		return res
	}
	if _, err := c.Seed(ctx, "seed", plan.Initial); err != nil {
		fmt.Fprintf(os.Stderr, "seed: %v\n", err)
		return res
	}
	var readers []*oldReader
	view := httpView{c: c}
	if withReaders {
		res.ReaderCount = 2
		seqs := map[string]uint64{}
		for _, label := range []string{"http-reader-A", "http-reader-B"} {
			sn, err := c.CreateSnapshot(ctx, label)
			if err != nil {
				fmt.Fprintf(os.Stderr, "snapshot: %v\n", err)
				return res
			}
			seqs[label] = sn.Seq
			r := newOldReader(label, sn.ID, view, plan, time.Duration(cfg.ReaderPollMS)*time.Millisecond)
			r.start()
			readers = append(readers, r)
		}
		res.SnapshotSeqs = seqs
	}
	rep, err := workload.RunPairs(ctx, plan, cfg.Workers, c, func(done, total int) {
		if done%25000 == 0 || done == total {
			fmt.Printf("  [%s] pairs %d/%d\n", name, done, total)
		}
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "run pairs: %v\n", err)
		return res
	}
	res.FailedPairs = rep.FailedPairs
	res.ElapsedMS = rep.Elapsed.Milliseconds()
	res.RecordsPerSec = rep.RecordsPerSec
	res.PairsPerSec = float64(len(plan.Pairs)) / rep.Elapsed.Seconds()
	if withReaders {
		for _, r := range readers {
			r.stopAndWait()
			res.ReaderIterations += r.iters.Load()
			res.ReaderPointChecks += r.point.Load()
		}
		var checks int
		var mm []string
		for _, r := range readers {
			cc, m := r.verifyExhaustive()
			checks += cc
			mm = append(mm, m...)
			mm = append(mm, collectReaderMM([]*oldReader{r})...)
		}
		res.ExhaustiveChecks = checks
		res.ViewMismatches = mm
		res.ReaderMismatches = readerMismatches(readers)
	}
	inv, err := c.Inventory(ctx, 0, 0)
	if err == nil {
		res.FinalMismatches = workload.CompareInitial(plan, inv.Balances)
	}
	res.IdempotentRetries, res.IdempotentFailures = idempotencySweepHTTP(ctx, c, plan, 256)
	st, err := c.Stats(ctx)
	if err == nil {
		res.CommittedTxns = st.CommittedTxns
		res.Compactions = st.Compactions
		res.LastCheckpointSeq = st.LastCheckpointSeq
		res.WALBytes = st.WALBytes
		res.CheckpointBytes = st.CheckpointBytes
	}
	return res
}

// BenchFlags holds command-line tuning.
type BenchFlags struct {
	Dir          string
	Out          string
	Driver       string
	Addr         string
	Pairs        int
	Locs         int
	Workers      int
	Rounds       int
	CompactEvery uint64
	BatchWaitMS  int
	ReaderPollMS int
	Seed         uint64
}

func main() {
	var f BenchFlags
	flag.StringVar(&f.Dir, "dir", "acceptance/data/bench", "root directory for phase data (lib driver)")
	flag.StringVar(&f.Out, "out", "acceptance/results/bench-result.json", "report JSON path")
	flag.StringVar(&f.Driver, "driver", "lib", "driver: lib (in-process store) or http")
	flag.StringVar(&f.Addr, "addr", "127.0.0.1:18080", "server address for http driver")
	flag.IntVar(&f.Pairs, "pairs", 250_000, "transfer+reversal pairs (records = 2*pairs; default 500000)")
	flag.IntVar(&f.Locs, "locs", 1000, "number of locations")
	flag.IntVar(&f.Workers, "workers", 16, "concurrent pair workers")
	flag.IntVar(&f.Rounds, "rounds", 1, "A/B comparison rounds (median ratio reported)")
	flag.Uint64Var(&f.CompactEvery, "compact-every", 50_000, "compaction interval in committed txns")
	flag.IntVar(&f.BatchWaitMS, "batch-wait-ms", 1, "group commit wait")
	flag.IntVar(&f.ReaderPollMS, "reader-poll-ms", 5, "old-reader poll interval")
	flag.Uint64Var(&f.Seed, "seed", workload.DefaultBenchConfig().Seed, "workload PRNG seed")
	flag.Parse()

	ctx := context.Background()
	wcfg := workload.Config{
		Seed:       f.Seed,
		Locations:  f.Locs,
		InitialBal: 1_000_000_000,
		Pairs:      f.Pairs,
		QtyMax:     100,
	}
	plan := workload.Generate(wcfg)
	fmt.Printf("workload: %d locations, %d pairs = %d records, sha256=%s\n",
		f.Locs, f.Pairs, plan.Records(), plan.Hash())

	rep := BenchReport{
		GeneratedAt:  time.Now(),
		GoVersion:    runtime.Version(),
		GOOS:         runtime.GOOS,
		GOARCH:       runtime.GOARCH,
		NumCPU:       runtime.NumCPU(),
		Threshold:    gateThreshold,
		Driver:       f.Driver,
		Workers:      f.Workers,
		BatchWaitMS:  f.BatchWaitMS,
		CompactEvery: f.CompactEvery,
		ReaderPollMS: f.ReaderPollMS,
		Rounds:       f.Rounds,
		Workload:     wcfg,
		WorkloadHash: plan.Hash(),
	}

	var ratios []float64
	allPass := true
	var reasons []string
	for r := 1; r <= f.Rounds; r++ {
		fmt.Printf("=== round %d/%d : baseline (no readers) ===\n", r, f.Rounds)
		var base PhaseResult
		var read PhaseResult
		if f.Driver == "http" {
			base = runHTTPPhase(ctx, fmt.Sprintf("round%d-no-readers", r), f.Addr, f, plan, false)
			fmt.Printf("=== round %d/%d : two old readers ===\n", r, f.Rounds)
			read = runHTTPPhase(ctx, fmt.Sprintf("round%d-two-readers", r), f.Addr, f, plan, true)
		} else {
			baseDir := filepath.Join(f.Dir, fmt.Sprintf("round%d-no-reader", r))
			readDir := filepath.Join(f.Dir, fmt.Sprintf("round%d-two-readers", r))
			_ = os.RemoveAll(baseDir)
			_ = os.RemoveAll(readDir)
			base = runLibPhase(ctx, fmt.Sprintf("round%d-no-readers", r), baseDir, f, plan, false)
			fmt.Printf("=== round %d/%d : two old readers ===\n", r, f.Rounds)
			read = runLibPhase(ctx, fmt.Sprintf("round%d-two-readers", r), readDir, f, plan, true)
		}
		ratio := 0.0
		if base.RecordsPerSec > 0 {
			ratio = read.RecordsPerSec / base.RecordsPerSec
		}
		gate := ratio >= gateThreshold && phaseHealthy(base) && phaseHealthy(read)
		rr := RoundResult{Round: r, NoReader: base, WithReaders: read, Ratio: ratio, GatePass: gate}
		rep.RoundsResult = append(rep.RoundsResult, rr)
		ratios = append(ratios, ratio)
		if !gate {
			allPass = false
			reasons = append(reasons, fmt.Sprintf("round %d gate failed: ratio=%.3f (need >= %.2f); base healthy=%v reader healthy=%v",
				r, ratio, gateThreshold, phaseHealthy(base), phaseHealthy(read)))
		}
		fmt.Printf("round %d: baseline %.0f rec/s (%d ms), readers %.0f rec/s (%d ms), ratio=%.3f gate=%v\n",
			r, base.RecordsPerSec, base.ElapsedMS, read.RecordsPerSec, read.ElapsedMS, ratio, gate)
		if len(read.ViewMismatches) > 0 || read.ReaderMismatches > 0 || len(read.FinalMismatches) > 0 {
			fmt.Printf("  READER/ORACLE ISSUES: viewMM=%d readerMM=%d finalMM=%d\n",
				len(read.ViewMismatches), read.ReaderMismatches, len(read.FinalMismatches))
		}
	}
	rep.MedianRatio = median(ratios)
	rep.Pass = allPass && median(ratios) >= gateThreshold
	rep.FailureReasons = reasons

	if err := os.MkdirAll(filepath.Dir(f.Out), 0o755); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	raw, _ := json.MarshalIndent(rep, "", "  ")
	if err := os.WriteFile(f.Out, raw, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
	fmt.Printf("\nRESULT median_ratio=%.4f threshold=%.2f pass=%v\nreport: %s\n",
		rep.MedianRatio, gateThreshold, rep.Pass, f.Out)
	if !rep.Pass {
		os.Exit(1)
	}
}

func phaseHealthy(p PhaseResult) bool {
	return p.FailedPairs == 0 &&
		len(p.FinalMismatches) == 0 &&
		p.IdempotentFailures == 0 &&
		p.ReaderMismatches == 0 &&
		len(p.ViewMismatches) == 0 &&
		p.RecordsPerSec > 0
}

func median(xs []float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	cp := append([]float64(nil), xs...)
	sort.Float64s(cp)
	n := len(cp)
	if n%2 == 1 {
		return cp[n/2]
	}
	return (cp[n/2-1] + cp[n/2]) / 2
}
