package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"gsb2/tasks/repo/catalog"
)

// cataloggen fills a store with a deterministic fixture.
//
//	go run ./cmd/cataloggen -dir /tmp/store -records 1000000 -batch 100000
//
// Codes are "c<batch>-<index>"; payloads are a fixed shelf string. The
// fixture is independent of the engine's internal ordering, so two runs with
// the same flags produce stores with identical logical contents.
func main() {
	dir := flag.String("dir", "", "store directory")
	records := flag.Int("records", 1000000, "total records")
	batch := flag.Int("batch", 100000, "records per batch")
	payloadLen := flag.Int("payload", 12, "payload bytes per record")
	flag.Parse()
	if *dir == "" || *records <= 0 || *batch <= 0 || *batch > *records {
		fmt.Fprintln(os.Stderr, "usage: cataloggen -dir DIR [-records N] [-batch M] [-payload L]")
		os.Exit(2)
	}
	if err := os.MkdirAll(*dir, 0o755); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	e, err := catalog.Open(*dir, catalog.Options{MemoryBudgetBytes: 64 << 20, MaxReadVersions: 20})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	defer func() {
		if err := e.Close(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}()

	batchCount := (*records + *batch - 1) / *batch
	for b := 0; b < batchCount; b++ {
		lo := b * *batch
		hi := lo + *batch
		if hi > *records {
			hi = *records
		}
		recs := make([]catalog.NewRecord, 0, hi-lo)
		for i := lo; i < hi; i++ {
			recs = append(recs, catalog.NewRecord{
				Code:    fmt.Sprintf("c%02d-%06d", b, i-lo),
				Payload: payload(*payloadLen, i),
			})
		}
		id := fmt.Sprintf("b%02d", b)
		if _, err := e.CreateBatch(id, "batch "+id, recs); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
	st := e.Stats()
	fmt.Printf("records=%d batches=%d pages=%d seq=%d file=%s\n",
		st.Records, st.Batches, st.Pages, st.Seq,
		filepath.Join(*dir, fmt.Sprintf("catalog-%d.dat", st.Generation)))
}

func payload(n, seed int) []byte {
	if n <= 0 {
		return nil
	}
	const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
	out := make([]byte, n)
	x := seed + 1
	for i := range out {
		x = (x*1103515245 + 12345) & 0x7fffffff
		out[i] = alphabet[x%len(alphabet)]
	}
	return out
}
