package relib

import (
	"fmt"
	"runtime"
	"sort"
	"sync"
	"testing"
	"time"

	"relib/internal/codes"
)

// TestScaleMillionLocations verifies requirement 5: one million multi-version
// locations, six concurrent writers and eight concurrent querying readers,
// resident heap bounded and range-read p95 under the latency budget.
func TestScaleMillionLocations(t *testing.T) {
	if testing.Short() {
		t.Skip("scale test skipped in -short mode")
	}
	const (
		locations  = 1_000_000
		writers    = 6
		readers    = 8
		versions   = 2
		cacheBytes = 32 << 20
	)
	dir := t.TempDir()
	s, _, err := Open(dir, Options{
		SyncCommit:         false, // throughput mode; durability path covered elsewhere
		MemtableFlushBytes: 64 << 20,
		CacheBytes:         cacheBytes,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	// Two versions per location, spread across writers. Locations are laid
	// out contiguously over (book, volume, page) so range scans hit data.
	const (
		books = 10
		vols  = 10
		pages = locations / (books * vols) // 10_000 pages each
	)
	perWriter := locations / writers
	var wg sync.WaitGroup
	t0 := time.Now()
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			base := uint64(worker * perWriter)
			for v := 0; v < versions; v++ {
				for i := 0; i < perWriter; i++ {
					id := base + uint64(i)
					tx, err := s.Begin(uint64(worker + 1))
					if err != nil {
						t.Error(err)
						return
					}
					book := id/(vols*pages) + 1
					rem := id % (vols * pages)
					vol := uint32(rem/pages) + 1
					page := uint32(rem % pages)
					loc := Location{BookID: book, VolumeID: vol, Page: page, Slot: uint32(v), Kind: codes.KindText}
					if err := s.Put(tx, Revision{Loc: loc, Text: fmt.Sprintf("t%d-%d-v%d", worker, i, v), Revision: uint64(v + 1)}); err != nil {
						t.Error(err)
						return
					}
					if _, err := s.Commit(tx); err != nil {
						t.Error(err)
						return
					}
				}
			}
		}(w)
	}
	wg.Wait()
	t.Logf("loaded %d versions in %s", locations*versions, time.Since(t0).Round(time.Millisecond))
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CollectGarbage(); err != nil {
		t.Fatal(err)
	}

	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	t.Logf("resident heap after load: %.1f MiB (Alloc), %d tables, stats=%+v",
		float64(ms.HeapAlloc)/(1<<20), s.Stats().Tables, s.Stats())
	// Requirement ceiling is 144 MiB resident. Leave headroom for the Go
	// runtime and test harness by asserting heap Alloc stays well under it.
	if ms.HeapAlloc > 120<<20 {
		t.Fatalf("heap %d bytes exceeds 120MiB budget", ms.HeapAlloc)
	}

	// Eight concurrent readers doing bounded range reads; measure p95.
	stop := make(chan struct{})
	var readerWg sync.WaitGroup
	var latMu sync.Mutex
	var latencies []time.Duration
	for r := 0; r < readers; r++ {
		readerWg.Add(1)
		go func(worker int) {
			defer readerWg.Done()
			rng := uint64(worker*7919 + 1)
			for {
				select {
				case <-stop:
					return
				default:
				}
				rng = rng*6364136223846793005 + 1442695040888963407
				book := (rng % books) + 1
				vol := uint32((rng>>16)%vols) + 1
				page := uint32((rng >> 32) % (pages - 4))
				start := Location{BookID: book, VolumeID: vol, Page: page, Slot: 0, Kind: codes.KindText}
				end := Location{BookID: book, VolumeID: vol, Page: page + 3, Slot: ^uint32(0), Kind: codes.KindText}
				startQ := time.Now()
				got, err := s.Range(start, end)
				lat := time.Since(startQ)
				if err != nil {
					t.Error(err)
					return
				}
				if len(got) == 0 {
					t.Error("empty range on populated dataset")
					return
				}
				latMu.Lock()
				latencies = append(latencies, lat)
				latMu.Unlock()
			}
		}(r)
	}
	time.Sleep(5 * time.Second)
	close(stop)
	readerWg.Wait()

	if len(latencies) == 0 {
		t.Fatal("no range samples collected")
	}
	sort.Slice(latencies, func(i, j int) bool { return latencies[i] < latencies[j] })
	p95 := latencies[int(float64(len(latencies))*0.95)]
	var sum time.Duration
	for _, d := range latencies {
		sum += d
	}
	t.Logf("range reads: n=%d p50=%s p95=%s p99=%s avg=%s",
		len(latencies), latencies[len(latencies)/2], p95,
		latencies[int(float64(len(latencies))*0.99)], sum/time.Duration(len(latencies)))
	if p95 >= 80*time.Millisecond {
		t.Fatalf("p95 %s exceeds 80ms budget", p95)
	}

	runtime.GC()
	runtime.ReadMemStats(&ms)
	t.Logf("resident heap after query phase: %.1f MiB", float64(ms.HeapAlloc)/(1<<20))
	if ms.HeapAlloc > 120<<20 {
		t.Fatalf("heap %d bytes exceeds 120MiB budget after queries", ms.HeapAlloc)
	}
}
