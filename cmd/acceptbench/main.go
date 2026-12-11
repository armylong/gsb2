package main

// acceptbench measures the required operating point: 4,000,000 excerpts, 8
// retained versions, 8 concurrent paginating readers, and continuous publish
// plus retraction in the background. It reports peak resident memory of the
// whole process tree (the store process) and the 200ms success rate for
// continuation requests of up to 50 items.
//
// The dataset is generated deterministically from a seed and published in
// batches of --batch excerpts. Page latency is measured through the in-process
// store API, which is the same path the HTTP server serves.

import (
	"encoding/json"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"ohist/internal/archive"
)

type result struct {
	Seed           int64   `json:"seed"`
	Total          int64   `json:"total_excerpts"`
	Versions       int     `json:"retained_versions"`
	Readers        int     `json:"readers"`
	BackgroundOps  int     `json:"background_ops"`
	PeakRSSBytes   int64   `json:"peak_rss_bytes"`
	PeakRSSMB      float64 `json:"peak_rss_mb"`
	PageRequests   int64   `json:"page_requests"`
	PageUnder200ms int64   `json:"page_under_200ms"`
	PageRate       float64 `json:"page_under_200ms_rate"`
	LatencyP50ms   float64 `json:"latency_p50_ms"`
	LatencyP95ms   float64 `json:"latency_p95_ms"`
	LatencyMaxms   float64 `json:"latency_max_ms"`
	PublishErrors  int64   `json:"publish_errors"`
	RetractErrors  int64   `json:"retract_errors"`
	PageErrors     int64   `json:"page_errors"`
	DirectoryBytes int64   `json:"directory_bytes"`
	Pass           bool    `json:"pass"`
	Notes          string  `json:"notes"`
}

func main() {
	dir := flag.String("dir", "", "directory (required, will be created fresh)")
	seed := flag.Int64("seed", 49458, "deterministic seed")
	total := flag.Int64("total", 4_000_000, "excerpt count")
	batch := flag.Int("batch", 20_000, "publish batch size")
	readers := flag.Int("readers", 8, "concurrent paginating readers")
	retain := flag.Int("retain", 8, "retained versions")
	dur := flag.Duration("duration", 30*time.Second, "background publish/retract duration after seeding")
	out := flag.String("o", "", "result JSON path")
	flag.Parse()
	if *dir == "" {
		fmt.Fprintln(os.Stderr, "-dir is required")
		os.Exit(2)
	}
	if err := os.RemoveAll(*dir); err != nil {
		fmt.Fprintf(os.Stderr, "clean dir: %v\n", err)
		os.Exit(1)
	}
	store, err := archive.Open(*dir, archive.Options{
		RetainVersions:       *retain,
		CheckpointEvery:      2 * time.Second,
		CompactAfterSegments: 64,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "open: %v\n", err)
		os.Exit(1)
	}
	rnd := rand.New(rand.NewSource(*seed))
	groupNames := []string{"童年", "迁徙", "劳作", "家庭", "口音", "手艺"}
	start := time.Now()
	var published int64
	for published < *total {
		n := *batch
		if int64(n) > *total-published {
			n = int(*total - published)
		}
		items := make([]archive.Excerpt, n)
		for i := 0; i < n; i++ {
			id := published + int64(i) + 1
			items[i] = archive.Excerpt{
				ID:              id,
				IntervieweeID:   int64(rnd.Intn(200_000)) + 1,
				IntervieweeName: fmt.Sprintf("受访者-%d", rnd.Intn(50_000)),
				Group:           groupNames[rnd.Intn(len(groupNames))],
				Text:            fmt.Sprintf("第%d条摘录，讲述者回忆了当年的场景。", id),
			}
		}
		if _, err := store.Publish(fmt.Sprintf("seed-%d", published), items); err != nil {
			fmt.Fprintf(os.Stderr, "seed publish: %v\n", err)
			os.Exit(1)
		}
		published += int64(n)
	}
	seedDur := time.Since(start)
	fmt.Printf("seeded %d excerpts in %s (%.0f/s), segments=%d\n",
		published, seedDur, float64(published)/seedDur.Seconds(), store.Stats().Segments)

	var rssPeak atomic.Int64
	var stop atomic.Bool
	var pageRequests, pageUnder200, pageErrors, pubErrs, retErrs atomic.Int64
	var latMu sync.Mutex
	var latencies []float64
	var pageErrSamples []string
	recordLat := func(ms float64) {
		latMu.Lock()
		latencies = append(latencies, ms)
		latMu.Unlock()
	}
	// RSS sampler: peak resident set of this process, sampled frequently.
	rssDone := make(chan struct{})
	go func() {
		defer close(rssDone)
		for !stop.Load() {
			if ms, ok := currentRSSBytes(); ok {
				for {
					cur := rssPeak.Load()
					if ms <= cur || rssPeak.CompareAndSwap(cur, ms) {
						break
					}
				}
			}
			time.Sleep(20 * time.Millisecond)
		}
	}()

	var wg sync.WaitGroup
	// Readers: each holds its own cursor on the latest retained-visible
	// version and requests pages of up to 50, restarting at the head when a
	// version is exhausted or has expired.
	for i := 0; i < *readers; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			cursor := ""
			version := uint64(0)
			for !stop.Load() {
				t0 := time.Now()
				pg, err := store.Page(version, cursor, 50)
				ms := float64(time.Since(t0).Microseconds()) / 1000.0
				pageRequests.Add(1)
				if ms <= 200 {
					pageUnder200.Add(1)
				}
				recordLat(ms)
				if err != nil {
					pageErrors.Add(1)
					if len(pageErrSamples) < 8 {
						pageErrSamples = append(pageErrSamples, err.Error())
					}
					cursor = ""
					version = 0
					time.Sleep(2 * time.Millisecond)
					continue
				}
				if pg.Version != version || version == 0 {
					version = pg.Version
				}
				if !pg.HasMore {
					cursor = ""
					time.Sleep(1 * time.Millisecond)
					continue
				}
				cursor = pg.NextCursor
				// Occasionally jump to the newest catalog version, as a
				// reviewer opening a newer report would.
				if rnd.Intn(200) == 0 {
					cursor = ""
					version = 0
				}
			}
		}(i)
	}
	// Background publisher + retractor.
	wg.Add(1)
	go func() {
		defer wg.Done()
		var op int64
		deadline := time.Now().Add(*dur)
		for !stop.Load() && time.Now().Before(deadline) {
			op++
			base := 7_000_000 + op*100
			items := make([]archive.Excerpt, 100)
			for i := range items {
				items[i] = archive.Excerpt{
					ID:              base + int64(i) + 1,
					IntervieweeID:   int64(op%500_000) + 1,
					IntervieweeName: fmt.Sprintf("受访者-%d", (op*7)%50_000),
					Group:           groupNames[i%len(groupNames)],
					Text:            fmt.Sprintf("后台摘录 %d-%d。", op, i),
				}
			}
			if _, err := store.Publish(fmt.Sprintf("bg-%d", op), items); err != nil {
				pubErrs.Add(1)
			}
			if op%3 == 0 {
				if _, err := store.Retract(fmt.Sprintf("bg-ret-%d", op), []int64{int64(op%200_000) + 1}); err != nil {
					retErrs.Add(1)
				}
			}
			time.Sleep(15 * time.Millisecond)
		}
	}()
	// Run readers for a fixed window after seeding.
	time.Sleep(*dur)
	stop.Store(true)
	wg.Wait()
	<-rssDone

	latMu.Lock()
	sort.Float64s(latencies)
	res := result{
		Seed: *seed, Total: published, Versions: *retain, Readers: *readers,
		PeakRSSBytes: rssPeak.Load(), PageRequests: pageRequests.Load(),
		PageUnder200ms: pageUnder200.Load(), PageErrors: pageErrors.Load(),
		PublishErrors: pubErrs.Load(), RetractErrors: retErrs.Load(),
	}
	if len(latencies) > 0 {
		res.LatencyP50ms = latencies[len(latencies)*50/100]
		res.LatencyP95ms = latencies[len(latencies)*95/100]
		res.LatencyMaxms = latencies[len(latencies)-1]
	}
	latMu.Unlock()
	if res.PageRequests > 0 {
		res.PageRate = float64(res.PageUnder200ms) / float64(res.PageRequests)
	}
	res.PeakRSSMB = float64(res.PeakRSSBytes) / (1024 * 1024)
	res.DirectoryBytes = dirSize(*dir)
	stats := store.Stats()
	res.Pass = res.PeakRSSMB <= 192 && res.PageRate >= 0.95 && res.PageErrors == 0 &&
		res.PublishErrors == 0 && res.RetractErrors == 0
	res.Notes = fmt.Sprintf("segments=%d wal_bytes=%d orders=%d retracted=%d latest=%d page_errors=%v",
		stats.Segments, stats.WALBytes, stats.Orders, stats.Retracted, stats.LatestVersion, pageErrSamples)
	if err := store.Close(); err != nil {
		// A close error after a successful run is still a failure to report.
		res.Pass = false
		res.Notes += fmt.Sprintf(" close_error=%v", err)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(res)
	if *out != "" {
		b, _ := json.MarshalIndent(res, "", "  ")
		_ = os.WriteFile(*out, b, 0o644)
	}
	if !res.Pass {
		os.Exit(1)
	}
	_ = runtime.MemStats{}
}

var _ = runtime.NumCPU
