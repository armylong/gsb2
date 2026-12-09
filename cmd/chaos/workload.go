package main

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"os/signal"
	"path/filepath"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	lsm "lsmcf"
)

type workerConfig struct {
	dir      string
	seed     int64
	duration time.Duration
	workers  int
	inc      uint64
}

func runWorkerCLI(args []string) int {
	cfg := workerConfig{workers: 6}
	fs := newFlagSet("worker")
	dir := fs.String("dir", "", "database directory (required)")
	seed := fs.Int64("seed", 1, "random seed")
	dur := fs.Duration("duration", 0, "run for this long then exit cleanly (0 = until killed)")
	nw := fs.Int("workers", 6, "concurrent writer goroutines")
	inc := fs.Uint64("inc", 0, "incarnation id (0 = derived from seed)")
	fs.Parse(args)
	if *dir == "" {
		fmt.Fprintln(os.Stderr, "worker: --dir is required")
		return 2
	}
	cfg.dir = *dir
	cfg.seed = *seed
	cfg.duration = *dur
	cfg.workers = *nw
	cfg.inc = *inc
	return runWorker(cfg)
}

func ensureCF(db *lsm.DB, name string) error {
	for _, n := range db.ListCFs() {
		if n == name {
			return nil
		}
	}
	_, err := db.CreateCF(name)
	if errors.Is(err, lsm.ErrCFExists) {
		return nil
	}
	return err
}

func runWorker(cfg workerConfig) int {
	rng := rand.New(rand.NewSource(cfg.seed))
	inc := cfg.inc
	if inc == 0 {
		inc = rng.Uint64()
		if inc == 0 {
			inc = 1
		}
	}

	db, err := lsm.Open(cfg.dir, chaosOptions())
	if err != nil {
		fmt.Fprintf(os.Stderr, "worker open: %v\n", err)
		return 2
	}
	for _, cf := range []string{sysCF, "orders", "ledger"} {
		if err := ensureCF(db, cf); err != nil {
			fmt.Fprintf(os.Stderr, "ensure cf %s: %v\n", cf, err)
			return 2
		}
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		select {
		case <-sigCh:
			cancel()
		case <-ctx.Done():
		}
	}()
	if cfg.duration > 0 {
		time.AfterFunc(cfg.duration, cancel)
	}

	var wg sync.WaitGroup
	var bid atomic.Int64
	var writes, cfMiss, drops, exports atomic.Int64
	var dynMu sync.Mutex
	var dynNames []string
	var dynCounter atomic.Int64

	wg.Add(4)
	go func() { defer wg.Done(); cfManager(ctx, db, inc, cfg.seed, &dynMu, &dynNames, &dynCounter, &drops) }()
	go func() { defer wg.Done(); maintenanceLoop(ctx, db) }()
	go func() { defer wg.Done(); snapshotHolder(ctx, db, cfg.seed) }()
	go func() { defer wg.Done(); exportLoop(ctx, db, cfg.dir, inc, &exports) }()

	for g := 0; g < cfg.workers; g++ {
		wg.Add(1)
		go writerLoop(ctx, &wg, db, inc, g, cfg.seed, &bid, &writes, &cfMiss, &dynMu, &dynNames)
	}
	wg.Wait()
	cancel()

	if err := db.Close(); err != nil {
		fmt.Fprintf(os.Stderr, "worker close: %v\n", err)
		return 2
	}
	fmt.Printf("WORKER DONE inc=%016x seed=%d writes=%d cfMiss=%d drops=%d exports=%d\n",
		inc, cfg.seed, writes.Load(), cfMiss.Load(), drops.Load(), exports.Load())
	return 0
}

func writerLoop(ctx context.Context, wg *sync.WaitGroup, db *lsm.DB, inc uint64, g int, seed int64,
	bid *atomic.Int64, writes, cfMiss *atomic.Int64, dynMu *sync.Mutex, dynNames *[]string) {
	defer wg.Done()
	rng := rand.New(rand.NewSource(seed*1_000_003 + int64(g)*9973 + 1))
	for ctx.Err() == nil {
		b := bid.Add(1)
		batch := lsm.NewBatch()
		var ops []specOp
		roll := rng.Intn(100)

		switch {
		case roll < 50:
			// Cross-CF order transaction: upsert/delete order in "orders"
			// plus append 1..3 flow records in "ledger" — one atomic batch.
			oi := rng.Intn(128)
			okey := fmt.Sprintf("ord-%04d", oi)
			if rng.Intn(100) < 8 {
				batch.Delete("orders", []byte(okey))
				ops = append(ops, specOp{CF: "orders", Key: []byte(okey), Del: true})
			} else {
				val := []byte(fmt.Sprintf(`{"ord":%04d,"rev":%d,"inc":%016x}`, oi, b, inc))
				batch.Put("orders", []byte(okey), val)
				ops = append(ops, specOp{CF: "orders", Key: []byte(okey), Val: val})
			}
			n := 1 + rng.Intn(3)
			for j := 0; j < n; j++ {
				lk := fmt.Sprintf("led/u/%016x-%06d-%d", inc, b, j)
				lv := []byte(fmt.Sprintf("ledger-%d-%d", b, j))
				batch.Put("ledger", []byte(lk), lv)
				ops = append(ops, specOp{CF: "ledger", Key: []byte(lk), Val: lv})
			}
			if rng.Intn(100) < 30 {
				pk := fmt.Sprintf("led/p/%03d", rng.Intn(32))
				if rng.Intn(2) == 0 {
					batch.Delete("ledger", []byte(pk))
					ops = append(ops, specOp{CF: "ledger", Key: []byte(pk), Del: true})
				} else {
					pv := []byte(fmt.Sprintf("pool-%d", b))
					batch.Put("ledger", []byte(pk), pv)
					ops = append(ops, specOp{CF: "ledger", Key: []byte(pk), Val: pv})
				}
			}
		case roll < 78:
			// Reusable-key churn with updates and deletes (drives compaction
			// and tombstone handling).
			if rng.Intn(2) == 0 {
				k := fmt.Sprintf("ord/pool-%03d", rng.Intn(64))
				batch.Put("orders", []byte(k), []byte(fmt.Sprintf("opool-%d", b)))
				ops = append(ops, specOp{CF: "orders", Key: []byte(k), Val: []byte(fmt.Sprintf("opool-%d", b))})
			} else {
				k := fmt.Sprintf("led/pool-%03d", rng.Intn(64))
				if rng.Intn(2) == 0 {
					batch.Delete("ledger", []byte(k))
					ops = append(ops, specOp{CF: "ledger", Key: []byte(k), Del: true})
				} else {
					v := []byte(fmt.Sprintf("lpool-%d", b))
					batch.Put("ledger", []byte(k), v)
					ops = append(ops, specOp{CF: "ledger", Key: []byte(k), Val: v})
				}
			}
		default:
			// Write into a currently-live dynamic CF; the CF manager may be
			// dropping it concurrently. A lost resolution is an expected,
			// non-committed attempt (the marker is in the same batch).
			dynMu.Lock()
			names := append([]string(nil), *dynNames...)
			dynMu.Unlock()
			if len(names) == 0 {
				continue
			}
			name := names[rng.Intn(len(names))]
			dk := fmt.Sprintf("d/%06d-%d", b, rng.Intn(1_000_000))
			dv := []byte(fmt.Sprintf("dynval-%d", b))
			batch.Put(name, []byte(dk), dv)
			ops = append(ops, specOp{CF: name, Key: []byte(dk), Val: dv})
		}

		spec := batchSpec{Inc: inc, Bid: b, Ops: ops}
		mj, err := encodeSpec(&spec)
		if err != nil {
			fmt.Fprintln(os.Stderr, "encode spec:", err)
			continue
		}
		batch.Put(sysCF, markerKey(inc, b), mj)

		if _, err := db.Write(batch); err != nil {
			if errors.Is(err, lsm.ErrCFNotFound) {
				cfMiss.Add(1)
				continue
			}
			fmt.Fprintf(os.Stderr, "worker write error: %v\n", err)
			time.Sleep(5 * time.Millisecond)
			continue
		}
		writes.Add(1)
	}
}

func cfManager(ctx context.Context, db *lsm.DB, inc uint64, seed int64,
	dynMu *sync.Mutex, dynNames *[]string, dynCounter *atomic.Int64, drops *atomic.Int64) {
	rng := rand.New(rand.NewSource(seed + 424_242))
	t := time.NewTicker(250 * time.Millisecond)
	defer t.Stop()

	createDyn := func() {
		n := dynCounter.Add(1)
		name := fmt.Sprintf("dyn%016x-%06d", inc, n)
		if _, err := db.CreateCF(name); err != nil {
			return
		}
		dynMu.Lock()
		*dynNames = append(*dynNames, name)
		dynMu.Unlock()
	}
	createDyn()
	createDyn()

	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			dynMu.Lock()
			n := len(*dynNames)
			dynMu.Unlock()
			if n < 4 && rng.Intn(100) < 70 {
				createDyn()
				continue
			}
			if n > 0 && rng.Intn(100) < 80 {
				dynMu.Lock()
				idx := rng.Intn(len(*dynNames))
				name := (*dynNames)[idx]
				*dynNames = append((*dynNames)[:idx], (*dynNames)[idx+1:]...)
				dynMu.Unlock()
				if err := db.DropCF(name); err == nil {
					drops.Add(1)
				}
			}
		}
	}
}

// maintenanceLoop drives explicit compactions on the stable CFs concurrently
// with the CFs' own background loops and with CF drops.
func maintenanceLoop(ctx context.Context, db *lsm.DB) {
	t := time.NewTicker(700 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			_ = db.CompactCF("orders")
			_ = db.CompactCF("ledger")
		}
	}
}

// snapshotHolder repeatedly takes a global snapshot and holds it while CFs are
// dropped and compactions run, then reads through the pinned view.
func snapshotHolder(ctx context.Context, db *lsm.DB, seed int64) {
	rng := rand.New(rand.NewSource(seed + 99))
	t := time.NewTicker(400 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			snap, err := db.NewSnapshot()
			if err != nil {
				return
			}
			time.Sleep(600 * time.Millisecond)
			k := fmt.Sprintf("ord-%04d", rng.Intn(128))
			if _, _, err := snap.Get("orders", []byte(k)); err != nil {
				fmt.Fprintf(os.Stderr, "holder get: %v\n", err)
			}
			if it, err := snap.NewIterator("ledger"); err == nil {
				it.SeekFirst()
				if it.Valid() {
					_ = it.Key()
				}
				it.Close()
			}
			snap.Close()
		}
	}
}

// exportLoop periodically produces an online consistent export, opens the
// clone and compares every CF against the source snapshot.
func exportLoop(ctx context.Context, db *lsm.DB, dir string, inc uint64, exports *atomic.Int64) {
	t := time.NewTicker(1500 * time.Millisecond)
	defer t.Stop()
	var n int64
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			n++
			dst := filepath.Join(dir, "exports", fmt.Sprintf("self-%016x-%06d", inc, n))
			if err := selfExportCheck(db, dst); err != nil {
				fmt.Fprintf(os.Stderr, "export self-check FAILED: %v\n", err)
				os.Exit(3)
			}
			exports.Add(1)
		}
	}
}

func selfExportCheck(db *lsm.DB, dst string) error {
	snap, err := db.NewSnapshot()
	if err != nil {
		return err
	}
	expected := map[string]map[string][]byte{}
	for _, cf := range db.ListCFs() {
		m, err := scanCFMap(snap, cf)
		if err != nil {
			snap.Close()
			return err
		}
		expected[cf] = m
	}
	_ = os.RemoveAll(dst)
	if err := db.ExportSnapshotTo(dst, snap); err != nil {
		snap.Close()
		return err
	}
	snap.Close()

	exp, err := lsm.Open(dst, chaosOptions())
	if err != nil {
		return fmt.Errorf("open export: %w", err)
	}
	defer exp.Close()
	esnap, err := exp.NewSnapshot()
	if err != nil {
		return err
	}
	defer esnap.Close()
	for cf, want := range expected {
		got, err := scanCFMap(esnap, cf)
		if err != nil {
			return fmt.Errorf("scan export cf %s: %w", cf, err)
		}
		if !mapsEqualBytes(got, want) {
			return fmt.Errorf("export clone mismatch in cf %s (export=%d source=%d)", cf, len(got), len(want))
		}
	}
	_ = os.RemoveAll(dst)
	return nil
}

func mapsEqualBytes(a, b map[string][]byte) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		w, ok := b[k]
		if !ok || string(v) != string(w) {
			return false
		}
	}
	return true
}
