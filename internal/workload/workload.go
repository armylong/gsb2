// Package workload generates the deterministic acceptance workload:
// transfer/reversal pairs over a fixed set of locations with a seeded PRNG.
// Every pair is a transfer followed by its exact reversal, so after all pairs
// settle every location returns to its initial balance — a strong, cheap
// oracle for crash recovery and throughput runs.
package workload

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"sort"
	"sync"
	"sync/atomic"
	"time"
)

// Config describes a reproducible workload plan.
type Config struct {
	// Seed drives the PCG PRNG. Same seed + same fields => identical plan.
	Seed uint64
	// Locations is the number of location ids L00000.. .
	Locations int
	// InitialBal is the seeded balance of every location (large enough that
	// the generated debit stream can never hit the non-negative guard).
	InitialBal int64
	// Pairs is the number of transfer+reversal pairs. The number of committed
	// business records is 2*Pairs (plus the single seed transaction).
	Pairs int
	// Prefix is prepended to every business id (used to separate crash
	// phases / benchmark runs).
	Prefix string
	// QtyMax is the maximum transfer quantity (quantities are 1..QtyMax).
	QtyMax int64
}

// Pair is one transfer and the reversal that cancels it.
type Pair struct {
	Index       int    `json:"index"`
	TransferBiz string `json:"transfer_biz"`
	ReversalBiz string `json:"reversal_biz"`
	From        string `json:"from"`
	To          string `json:"to"`
	Quantity    int64  `json:"quantity"`
}

// Plan is the fully generated, deterministic operation stream.
type Plan struct {
	Config      Config           `json:"config"`
	LocationIDs []string         `json:"location_ids"`
	Initial     map[string]int64 `json:"initial"`
	Pairs       []Pair           `json:"pairs"`
}

// DefaultBenchConfig is the 500,000-record acceptance profile: 250k pairs.
func DefaultBenchConfig() Config {
	return Config{
		Seed:       50120,
		Locations:  1000,
		InitialBal: 1_000_000_000,
		Pairs:      250_000,
		Prefix:     "",
		QtyMax:     100,
	}
}

// Generate builds the plan. Invalid/zero fields are filled with defaults.
func Generate(cfg Config) *Plan {
	if cfg.Locations <= 0 {
		cfg.Locations = 1000
	}
	if cfg.InitialBal <= 0 {
		cfg.InitialBal = 1_000_000_000
	}
	if cfg.Pairs <= 0 {
		cfg.Pairs = 1000
	}
	if cfg.QtyMax <= 0 {
		cfg.QtyMax = 100
	}
	rng := rand.New(rand.NewPCG(cfg.Seed, cfg.Seed^0x9e3779b97f4a7c15))

	ids := make([]string, cfg.Locations)
	for i := range ids {
		ids[i] = fmt.Sprintf("L%05d", i)
	}
	initial := make(map[string]int64, cfg.Locations)
	for _, id := range ids {
		initial[id] = cfg.InitialBal
	}

	pairs := make([]Pair, cfg.Pairs)
	for i := 0; i < cfg.Pairs; i++ {
		a := rng.IntN(cfg.Locations)
		b := rng.IntN(cfg.Locations - 1)
		if b >= a {
			b++ // pick a different location deterministically
		}
		qty := int64(1 + rng.Int64N(cfg.QtyMax))
		pairs[i] = Pair{
			Index:       i,
			TransferBiz: fmt.Sprintf("%sT-%07d", cfg.Prefix, i),
			ReversalBiz: fmt.Sprintf("%sR-%07d", cfg.Prefix, i),
			From:        ids[a],
			To:          ids[b],
			Quantity:    qty,
		}
	}
	return &Plan{Config: cfg, LocationIDs: ids, Initial: initial, Pairs: pairs}
}

// Hash returns the SHA-256 of the canonical JSON encoding of the plan pairs
// and configuration, so a run can prove it used the intended dataset.
func (p *Plan) Hash() string {
	canon := struct {
		Config      Config   `json:"config"`
		LocationIDs []string `json:"location_ids"`
		Pairs       []Pair   `json:"pairs"`
	}{p.Config, p.LocationIDs, p.Pairs}
	raw, _ := json.Marshal(canon)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// Records returns the number of business records the plan commits (two per
// pair; the seed transaction is counted separately by callers).
func (p *Plan) Records() int { return 2 * len(p.Pairs) }

// Operator is the write surface the runner needs; *store.Store and the HTTP
// client both implement it.
type Operator interface {
	Transfer(ctx context.Context, businessID, from, to string, quantity int64) error
	Reverse(ctx context.Context, businessID, refBusinessID string) error
}

// RunReport summarises a parallel plan execution.
type RunReport struct {
	Pairs         int           `json:"pairs"`
	Records       int           `json:"records"`
	Workers       int           `json:"workers"`
	Elapsed       time.Duration `json:"elapsed_ns"`
	RecordsPerSec float64       `json:"records_per_sec"`
	FailedPairs   int64         `json:"failed_pairs"`
}

// RunPairs executes the plan with workers goroutines. Each pair is processed
// sequentially (transfer acknowledged before its reversal is sent), which is
// also the natural warehouse workflow. A failed pair is counted and stops
// that worker's shard; callers decide whether to retry the whole run with the
// same business ids (idempotency makes that safe).
func RunPairs(ctx context.Context, plan *Plan, workers int, op Operator, onProgress func(done, total int)) (*RunReport, error) {
	if workers <= 0 {
		workers = 1
	}
	jobs := make(chan int)
	var failed atomic.Int64
	var done atomic.Int64
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				if ctx.Err() != nil {
					return
				}
				pr := plan.Pairs[i]
				if err := op.Transfer(ctx, pr.TransferBiz, pr.From, pr.To, pr.Quantity); err != nil {
					failed.Add(1)
					return
				}
				if err := op.Reverse(ctx, pr.ReversalBiz, pr.TransferBiz); err != nil {
					failed.Add(1)
					return
				}
				d := done.Add(1)
				if onProgress != nil && d%1000 == 0 {
					onProgress(int(d), len(plan.Pairs))
				}
			}
		}()
	}
	start := time.Now()
	for i := range plan.Pairs {
		select {
		case jobs <- i:
		case <-ctx.Done():
			close(jobs)
			wg.Wait()
			return nil, ctx.Err()
		}
	}
	close(jobs)
	wg.Wait()
	elapsed := time.Since(start)
	rep := &RunReport{
		Pairs:         len(plan.Pairs),
		Records:       plan.Records(),
		Workers:       workers,
		Elapsed:       elapsed,
		RecordsPerSec: float64(plan.Records()) / elapsed.Seconds(),
		FailedPairs:   failed.Load(),
	}
	if onProgress != nil {
		onProgress(len(plan.Pairs), len(plan.Pairs))
	}
	return rep, nil
}

// BalanceMismatch describes one oracle disagreement.
type BalanceMismatch struct {
	Location string `json:"location"`
	Expected int64  `json:"expected"`
	Actual   int64  `json:"actual"`
}

// CompareInitial checks an exported inventory against the plan's seed
// balances (valid after every pair has settled).
func CompareInitial(plan *Plan, got map[string]int64) []BalanceMismatch {
	var mm []BalanceMismatch
	for _, id := range plan.LocationIDs {
		want := plan.Initial[id]
		actual, ok := got[id]
		if !ok || actual != want {
			mm = append(mm, BalanceMismatch{Location: id, Expected: want, Actual: actual})
		}
	}
	sort.Slice(mm, func(i, j int) bool { return mm[i].Location < mm[j].Location })
	return mm
}

// Total returns the sum of the initial balances.
func (p *Plan) InitialTotal() int64 {
	var total int64
	for _, v := range p.Initial {
		total += v
	}
	return total
}
