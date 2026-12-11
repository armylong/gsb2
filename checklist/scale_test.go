package checklist

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"sort"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestScaleTwoMillionParallelPaging exercises requirement 5 at the stated
// scale: 2,000,000 frames, three interleaving writers and twelve pagers on a
// fixed version, 1000-row pages. It asserts the p95 page latency target and
// the steady-state heap budget, then walks the fixed snapshot end to end to
// prove no frame is missed or repeated.
//
// Set ASTROCHECK_SKIP_LARGE=1 to skip the multi-second fixture.
func TestScaleTwoMillionParallelPaging(t *testing.T) {
	if os.Getenv("ASTROCHECK_SKIP_LARGE") == "1" {
		t.Skip("large scale fixture disabled")
	}
	if raceEnabled {
		t.Skip("scale latency/memory fixture skipped under -race; concurrency correctness is covered by TestConcurrent* under race")
	}
	const total = 2_000_000
	const pageLimit = 1000
	const pagers = 12
	const writers = 3
	const pagesPerPager = 60

	ctx := context.Background()
	dir := t.TempDir()
	s, err := Open(dir, Options{
		DisableFsync:  true,
		MaxVersions:   32,
		CacheBytes:    40 << 20,
		MemFlushCells: 120_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = s.Close() }()

	// Populate 2M frames in 40 group adds of 50k.
	popStart := time.Now()
	const batch = 50_000
	for b := 0; b < total/batch; b++ {
		from := int64(b*batch + 1)
		to := int64((b + 1) * batch)
		r := FrameRange{Station: testStation, Date: testDate, From: from, To: to}
		if _, err := s.AddFrames(ctx, AddRequest{
			Group: "ingest", RequestID: fmt.Sprintf("pop-%03d", b),
			Range: &r, RangeFocus: &Focus{Score: 1, State: FocusSharp},
		}); err != nil {
			t.Fatalf("pop batch %d: %v", b, err)
		}
	}
	t.Logf("populated %d frames in %s (seq=%d)", total, time.Since(popStart).Round(time.Millisecond), s.Stats().DataSeq)

	// One compaction to settle the segment layout before the measured read.
	cs, err := s.Compact(ctx)
	if err != nil {
		t.Fatalf("compact: %v", err)
	}
	t.Logf("pre-read compact: before=%d after=%d kept=%d dropped=%d reclaimed=%.1fMB",
		cs.SegmentsBefore, cs.SegmentsAfter, cs.CellsKept, cs.CellsDropped, float64(cs.BytesReclaimed)/(1<<20))

	fixed, err := s.CreateVersion()
	if err != nil {
		t.Fatal(err)
	}

	// Warm the cache with a handful of pages.
	for i := 0; i < 5; i++ {
		q := PageQuery{VersionID: fixed.ID(), Limit: pageLimit, Start: &FrameKey{Station: testStation, Date: testDate, Frame: int64(1 + i*370_000)}}
		if _, err := s.Page(q); err != nil {
			t.Fatalf("warm page: %v", err)
		}
	}
	runtime.GC()
	var memBefore runtime.MemStats
	runtime.ReadMemStats(&memBefore)

	var (
		latMu    sync.Mutex
		lat      []time.Duration
		wg       sync.WaitGroup
		reqSeq   atomic.Uint64
		writeOK  atomic.Int64
		writeErr atomic.Int64
		stopW    = make(chan struct{})
	)

	// Three interleaving writers mutate random overlapping ranges while the
	// pagers measure. They run for the whole measurement window.
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(wid int) {
			defer wg.Done()
			rng := newTestRNG(int64(900 + wid))
			group := []string{"scale-wA", "scale-wB", "scale-wC"}[wid]
			for {
				select {
				case <-stopW:
					return
				default:
				}
				id := reqSeq.Add(1)
				from := int64(1 + rng.Intn(total-100))
				to := from + int64(rng.Intn(40))
				if to > total {
					to = total
				}
				r := FrameRange{Station: testStation, Date: testDate, From: from, To: to}
				reqID := fmt.Sprintf("sw%d-%d", wid, id)
				var werr error
				if rng.Intn(2) == 0 {
					_, werr = s.VoidRange(ctx, VoidRangeRequest{Group: group, RequestID: reqID, Range: r, Reason: "scale-dew"})
				} else {
					f := Focus{Score: rng.Float64() * 10, State: FocusCorrected}
					_, werr = s.CorrectFocus(ctx, CorrectFocusRequest{Group: group, RequestID: reqID, Range: &r, RangeFocus: &f})
				}
				if werr != nil {
					writeErr.Add(1)
				} else {
					writeOK.Add(1)
				}
			}
		}(w)
	}

	measureStart := time.Now()
	for p := 0; p < pagers; p++ {
		wg.Add(1)
		go func(pid int) {
			defer wg.Done()
			rng := newTestRNG(int64(1000 + pid))
			for i := 0; i < pagesPerPager; i++ {
				frame := int64(1 + rng.Int63n(total-pageLimit))
				q := PageQuery{
					VersionID: fixed.ID(),
					Limit:     pageLimit,
					Start:     &FrameKey{Station: testStation, Date: testDate, Frame: frame},
				}
				t0 := time.Now()
				pg, err := s.Page(q)
				d := time.Since(t0)
				if err != nil {
					t.Errorf("pager %d page %d: %v", pid, i, err)
					return
				}
				if len(pg.Items) > pageLimit {
					t.Errorf("pager %d returned %d items", pid, len(pg.Items))
					return
				}
				for j := 1; j < len(pg.Items); j++ {
					if pg.Items[j-1].Key.Canonical() >= pg.Items[j].Key.Canonical() {
						t.Errorf("pager %d page not strictly ordered at %d", pid, j)
						return
					}
				}
				latMu.Lock()
				lat = append(lat, d)
				latMu.Unlock()
			}
		}(p)
	}
	// Wait for pagers (they finish a fixed count); writers keep running until
	// the readers are done, then are stopped.
	deadline := time.Now().Add(30 * time.Second)
	for {
		latMu.Lock()
		n := len(lat)
		latMu.Unlock()
		if n >= pagers*pagesPerPager || time.Now().After(deadline) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	close(stopW)
	wg.Wait()
	measureDur := time.Since(measureStart)

	if writeErr.Load() != 0 {
		t.Fatalf("writers reported %d errors", writeErr.Load())
	}
	if len(lat) != pagers*pagesPerPager {
		t.Fatalf("measured samples=%d want %d", len(lat), pagers*pagesPerPager)
	}
	sort.Slice(lat, func(i, j int) bool { return lat[i] < lat[j] })
	pct := func(q float64) time.Duration {
		idx := int(float64(len(lat))*q) - 1
		if idx < 0 {
			idx = 0
		}
		if idx >= len(lat) {
			idx = len(lat) - 1
		}
		return lat[idx]
	}
	p50, p95, p99, max := pct(0.50), pct(0.95), pct(0.99), lat[len(lat)-1]
	t.Logf("PAGE LATENCY samples=%d wall=%s p50=%s p95=%s p99=%s max=%s", len(lat), measureDur.Round(time.Millisecond), p50, p95, p99, max)
	if p95 > 80*time.Millisecond {
		t.Fatalf("p95 page latency %s exceeds 80ms budget", p95)
	}

	// Memory: force GC and sample the live heap attributable to the library.
	runtime.GC()
	runtime.GC()
	var memAfter runtime.MemStats
	runtime.ReadMemStats(&memAfter)
	heapMB := float64(memAfter.HeapAlloc) / (1 << 20)
	cacheMB := float64(s.CacheBytes()) / (1 << 20)
	extraHeap := int64(memAfter.HeapAlloc) - int64(memBefore.HeapAlloc)
	t.Logf("MEMORY HeapAlloc=%.1fMB (before warm GC=%.1fMB) Sys=%.1fMB cache=%.1fMB extraDelta=%+.1fMB writersOK=%d",
		heapMB, float64(memBefore.HeapAlloc)/(1<<20), float64(memAfter.Sys)/(1<<20), cacheMB, float64(extraHeap)/(1<<20), writeOK.Load())
	if memAfter.HeapAlloc > 128<<20 {
		t.Fatalf("steady heap %.1fMB exceeds 128MB extra-memory budget", heapMB)
	}
	if s.CacheBytes() > 40<<20 {
		t.Fatalf("cache %d exceeds 40MB option", s.CacheBytes())
	}

	// End-to-end invariant on the fixed snapshot: exactly 2M frames, in order,
	// no duplicates, unaffected by the concurrent writers.
	walkStart := time.Now()
	var cursor string
	wantFrame := int64(1)
	walked := 0
	for {
		pg, err := fixed.Page(PageQuery{Limit: pageLimit, Cursor: cursor, Scope: &KeyScope{Station: testStation, Date: testDate}})
		if err != nil {
			t.Fatalf("full walk page: %v", err)
		}
		for _, it := range pg.Items {
			if it.Key.Frame != wantFrame {
				t.Fatalf("full walk: expected frame %d got %d (walked=%d)", wantFrame, it.Key.Frame, walked)
			}
			if it.Status != StatusActive {
				t.Fatalf("fixed snapshot contaminated at frame %d status=%s", it.Key.Frame, it.Status)
			}
			wantFrame++
			walked++
		}
		if !pg.HasMore {
			break
		}
		cursor = pg.NextCursor
	}
	if walked != total {
		t.Fatalf("full walk counted %d want %d", walked, total)
	}
	t.Logf("FULL WALK %d frames in %s (%.0f pages/s)", walked, time.Since(walkStart).Round(time.Millisecond), float64(walked)/time.Since(walkStart).Seconds())
}

// CacheBytes exposes the resident block-cache size for benchmarks/tests.
func (s *Store) CacheBytes() int64 { return s.cache.residentBytes() }
