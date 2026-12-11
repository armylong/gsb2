// Command astrobench runs the requirement-5 scale harness: N frames, three
// interleaving writers and twelve fixed-version pagers reading 1000-row
// pages, reporting latency percentiles and memory. It is the repeatable
// counterpart of TestScaleTwoMillionParallelPaging and writes a plain-text
// report when -out is given.
package main

import (
	"context"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"astrocheck/checklist"
)

func main() {
	dir := flag.String("dir", "", "data directory (default: a temp dir removed at exit unless -keep)")
	frames := flag.Int("frames", 2_000_000, "total frames")
	batch := flag.Int("batch", 50_000, "add batch size")
	writers := flag.Int("writers", 3, "concurrent writers")
	readers := flag.Int("readers", 12, "concurrent pagers")
	pages := flag.Int("pages", 60, "measured pages per pager")
	limit := flag.Int("limit", 1000, "page size")
	cacheMB := flag.Int("cache-mb", 48, "block cache budget in MiB")
	fsync := flag.Bool("fsync", false, "enable fsync barriers during populate/writes")
	keep := flag.Bool("keep", false, "keep the data directory")
	out := flag.String("out", "", "write the report to this file as well as stdout")
	flag.Parse()

	rep, err := run(*dir, *frames, *batch, *writers, *readers, *pages, *limit, *cacheMB, *fsync, *keep)
	if err != nil {
		fmt.Fprintln(os.Stderr, "astrobench:", err)
		os.Exit(1)
	}
	fmt.Print(rep.text)
	if *out != "" {
		if err := os.WriteFile(*out, []byte(rep.text), 0o644); err != nil {
			fmt.Fprintln(os.Stderr, "write report:", err)
			os.Exit(1)
		}
	}
	if rep.p95 > 80*time.Millisecond || rep.heapMB > 128 {
		os.Exit(2)
	}
}

type benchReport struct {
	text   string
	p95    time.Duration
	heapMB float64
}

func run(dir string, total, batch, nW, nR, pagesPer, limit, cacheMB int, fsync, keep bool) (*benchReport, error) {
	ctx := context.Background()
	if dir == "" {
		d, err := os.MkdirTemp("", "astrobench-*")
		if err != nil {
			return nil, err
		}
		dir = d
		if !keep {
			defer os.RemoveAll(dir)
		}
	}
	s, err := checklist.Open(dir, checklist.Options{
		DisableFsync:  !fsync,
		MaxVersions:   32,
		CacheBytes:    int64(cacheMB) << 20,
		MemFlushCells: 120_000,
	})
	if err != nil {
		return nil, err
	}
	defer s.Close()

	var b strings.Builder
	log := func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	log("astrobench report — %s", time.Now().Format(time.RFC3339))
	log("dir=%s frames=%d writers=%d readers=%d pages/reader=%d limit=%d cache=%dMiB fsync=%v",
		dir, total, nW, nR, pagesPer, limit, cacheMB, fsync)

	const st, date = "AST", "2026-12-11"
	t0 := time.Now()
	for from := 1; from <= total; from += batch {
		to := from + batch - 1
		if to > total {
			to = total
		}
		r := checklist.FrameRange{Station: st, Date: date, From: int64(from), To: int64(to)}
		if _, err := s.AddFrames(ctx, checklist.AddRequest{
			Group: "ingest", RequestID: fmt.Sprintf("pop-%d", from),
			Range: &r, RangeFocus: &checklist.Focus{Score: 1, State: checklist.FocusSharp},
		}); err != nil {
			return nil, err
		}
	}
	popDur := time.Since(t0)
	cs, err := s.Compact(ctx)
	if err != nil {
		return nil, err
	}
	fixed, err := s.CreateVersion()
	if err != nil {
		return nil, err
	}
	for i := 0; i < 5; i++ {
		_, _ = s.Page(checklist.PageQuery{VersionID: fixed.ID(), Limit: limit,
			Start: &checklist.FrameKey{Station: st, Date: date, Frame: int64(1 + i*(total/6))}})
	}
	runtime.GC()
	var mem0 runtime.MemStats
	runtime.ReadMemStats(&mem0)

	var (
		latMu sync.Mutex
		lats  []time.Duration
		wg    sync.WaitGroup
		reqID atomic.Uint64
		wOK   atomic.Int64
		wErr  atomic.Int64
		stop  = make(chan struct{})
	)
	for w := 0; w < nW; w++ {
		wg.Add(1)
		go func(wid int) {
			defer wg.Done()
			rng := rand.New(rand.NewSource(int64(900 + wid)))
			group := []string{"wA", "wB", "wC", "wD"}[wid%4]
			for {
				select {
				case <-stop:
					return
				default:
				}
				id := reqID.Add(1)
				from := int64(1 + rng.Intn(total-100))
				to := from + int64(rng.Intn(40))
				if to > int64(total) {
					to = int64(total)
				}
				r := checklist.FrameRange{Station: st, Date: date, From: from, To: to}
				req := fmt.Sprintf("bw%d-%d", wid, id)
				var werr error
				if rng.Intn(2) == 0 {
					_, werr = s.VoidRange(ctx, checklist.VoidRangeRequest{Group: group, RequestID: req, Range: r, Reason: "dew"})
				} else {
					f := checklist.Focus{Score: rng.Float64() * 10, State: checklist.FocusCorrected}
					_, werr = s.CorrectFocus(ctx, checklist.CorrectFocusRequest{Group: group, RequestID: req, Range: &r, RangeFocus: &f})
				}
				if werr != nil {
					wErr.Add(1)
				} else {
					wOK.Add(1)
				}
			}
		}(w)
	}

	measureStart := time.Now()
	for p := 0; p < nR; p++ {
		wg.Add(1)
		go func(pid int) {
			defer wg.Done()
			rng := rand.New(rand.NewSource(int64(1000 + pid)))
			for i := 0; i < pagesPer; i++ {
				frame := int64(1 + rng.Int63n(int64(total-limit)))
				q := checklist.PageQuery{VersionID: fixed.ID(), Limit: limit,
					Start: &checklist.FrameKey{Station: st, Date: date, Frame: frame}}
				t1 := time.Now()
				pg, err := s.Page(q)
				d := time.Since(t1)
				if err != nil || len(pg.Items) > limit {
					continue
				}
				latMu.Lock()
				lats = append(lats, d)
				latMu.Unlock()
			}
		}(p)
	}
	deadline := time.Now().Add(60 * time.Second)
	for {
		latMu.Lock()
		n := len(lats)
		latMu.Unlock()
		if n >= nR*pagesPer || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	close(stop)
	wg.Wait()
	measureDur := time.Since(measureStart)

	sort.Slice(lats, func(i, j int) bool { return lats[i] < lats[j] })
	pct := func(q float64) time.Duration {
		idx := int(float64(len(lats))*q) - 1
		if idx < 0 {
			idx = 0
		}
		if idx >= len(lats) {
			idx = len(lats) - 1
		}
		return lats[idx]
	}
	p50, p95, p99, maxLat := pct(0.5), pct(0.95), pct(0.99), lats[len(lats)-1]

	runtime.GC()
	runtime.GC()
	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)
	heapMB := float64(mem.HeapAlloc) / (1 << 20)

	// Full fixed-snapshot walk.
	walkStart := time.Now()
	var cursor string
	want := int64(1)
	walked := 0
	for {
		pg, err := fixed.Page(checklist.PageQuery{Limit: limit, Cursor: cursor, Scope: &checklist.KeyScope{Station: st, Date: date}})
		if err != nil {
			return nil, err
		}
		for _, it := range pg.Items {
			if it.Key.Frame != want || it.Status != checklist.StatusActive {
				return nil, fmt.Errorf("full walk invariant broken at frame %d (want %d, status %s)", it.Key.Frame, want, it.Status)
			}
			want++
			walked++
		}
		if !pg.HasMore {
			break
		}
		cursor = pg.NextCursor
	}
	walkDur := time.Since(walkStart)

	log("populate: %s (%.0f frames/s)", popDur.Round(time.Millisecond), float64(total)/popDur.Seconds())
	log("compact: segments %d -> %d, kept=%d dropped=%d reclaimed=%.1fMB",
		cs.SegmentsBefore, cs.SegmentsAfter, cs.CellsKept, cs.CellsDropped, float64(cs.BytesReclaimed)/(1<<20))
	log("measurement wall: %s for %d pages (%d samples)", measureDur.Round(time.Millisecond), nR*pagesPer, len(lats))
	log("page latency: p50=%s p95=%s p99=%s max=%s  (budget p95<80ms: %v)",
		p50.Round(time.Microsecond), p95.Round(time.Microsecond), p99.Round(time.Microsecond), maxLat.Round(time.Microsecond), p95 <= 80*time.Millisecond)
	log("writers: ok=%d errors=%d", wOK.Load(), wErr.Load())
	log("memory: HeapAlloc=%.1fMiB Sys=%.1fMiB cache=%.1fMiB (budget heap<128MiB: %v)",
		heapMB, float64(mem.Sys)/(1<<20), float64(s.Stats().CacheBytes)/(1<<20), heapMB <= 128)
	log("full fixed-version walk: %d frames in %s", walked, walkDur.Round(time.Millisecond))
	ok := p95 <= 80*time.Millisecond && heapMB <= 128 && walked == total && wErr.Load() == 0 && len(lats) == nR*pagesPer
	log("VERDICT: %s", map[bool]string{true: "PASS", false: "FAIL"}[ok])

	return &benchReport{text: b.String(), p95: p95, heapMB: heapMB}, nil
}
