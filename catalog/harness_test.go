package catalog

import (
	"fmt"
	"os"
	"runtime"
	"strconv"
	"testing"
)

type memSample struct {
	HeapAlloc uint64
	HeapInuse uint64
	Sys       uint64
	Cache     int64
}

func sampleMem(e *Engine) memSample {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	return memSample{HeapAlloc: m.HeapAlloc, HeapInuse: m.HeapInuse, Sys: m.Sys, Cache: e.cache.residentBytes()}
}

func mio(b uint64) float64 { return float64(b) / (1 << 20) }

func TestMillionRecordSteadyPagingMemory(t *testing.T) {
	if os.Getenv("CATALOG_SKIP_LARGE") == "1" {
		t.Skip("large fixture disabled")
	}
	const total = 1_000_000
	const batchSize = 100_000
	const retained = 20

	dir := t.TempDir()
	e, err := Open(dir, Options{
		DisableFsync:      true,
		MaxReadVersions:   retained,
		MemoryBudgetBytes: 64 << 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer e.Close()

	code := func(b, i int) string { return fmt.Sprintf("c%04d-%06d", b, i) }
	for b := 0; b < total/batchSize; b++ {
		recs := make([]NewRecord, 0, batchSize)
		for i := 0; i < batchSize; i++ {
			recs = append(recs, NewRecord{Code: code(b, i), Payload: []byte("shelf A-" + strconv.Itoa(i%97))})
		}
		if _, err := e.CreateBatch(fmt.Sprintf("b%04d", b), "batch", recs); err != nil {
			t.Fatalf("create batch %d: %v", b, err)
		}
	}

	// Fill the retention window with twenty distinct versions by committing
	// twenty swaps, then pin all of them.
	for i := 0; i < retained; i++ {
		if _, err := e.SwapCodes("b0000", "b0001", []CodePair{{code(0, i*10), code(1, i*10)}}); err != nil {
			t.Fatalf("swap: %v", err)
		}
	}
	held := e.RetainedVersions()
	if len(held) != retained {
		t.Fatalf("retained %d versions, want %d", len(held), retained)
	}
	runtime.GC()
	base := sampleMem(e)
	runtime.GC()
	before := sampleMem(e)

	// Page through the whole catalog twice, forcing cache churn.
	for pass := 0; pass < 2; pass++ {
		var cursor *CursorToken
		n := 0
		for {
			p, err := e.List(ListOptions{Limit: 100, Cursor: cursor})
			if err != nil {
				t.Fatalf("list: %v", err)
			}
			n += len(p.Items)
			if p.Next == nil {
				break
			}
			cursor = p.Next
		}
		if n != total {
			t.Fatalf("pass %d walked %d records, want %d", pass, n, total)
		}
	}
	runtime.GC()
	after := sampleMem(e)

	extraHeap := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	extraSys := int64(after.Sys) - int64(before.Sys)
	t.Logf("retained versions=%d heap before=%.1fMB after=%.1fMB extra=%.1fMB sys extra=%.1fMB cache=%.1fMB",
		retained, mio(before.HeapAlloc), mio(after.HeapAlloc), mio(uint64(extraHeap)), mio(uint64(extraSys)), mio(uint64(after.Cache)))
	_ = base

	const budgetMB = 160
	if extraHeap > budgetMB<<20 {
		t.Fatalf("extra heap after paging = %.1fMB, budget %dMB", mio(uint64(extraHeap)), budgetMB)
	}
	if extraSys > budgetMB<<20 {
		t.Fatalf("extra system memory after paging = %.1fMB, budget %dMB", mio(uint64(extraSys)), budgetMB)
	}
	if after.Cache > 64<<20 {
		t.Fatalf("page cache resident = %.1fMB, budget 64MB", mio(uint64(after.Cache)))
	}

	// Every retained version must still be readable and stable.
	for i, v := range held {
		if v.Seq() == 0 {
			t.Fatalf("held version %d has sequence 0", i)
		}
		if _, ok := e.AtSeq(v.Seq()); !ok {
			t.Fatalf("held version %d (seq %d) retired while held", i, v.Seq())
		}
	}
}
