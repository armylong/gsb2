package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"time"

	"github.com/armylong/gsb2/batchdb"
)

func usage() {
	fmt.Fprintf(os.Stderr, `batchbench - exercise the local batch database

usage:
  batchbench -dir DIR load     -batches N -samples M
  batchbench -dir DIR correct  -total N -workers W
  batchbench -dir DIR read     -batch ID [-paged]
  batchbench -dir DIR compact
  batchbench -dir DIR stats

flags:
`)
	flag.PrintDefaults()
}

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	// The subcommand comes first so that generation flags may follow it.
	cmd := os.Args[1]
	os.Args = append(os.Args[:1], os.Args[2:]...)
	dir := flag.String("dir", "batchdb-data", "database directory")
	memMB := flag.Int("mem", 8, "memtable size in MiB")
	cacheMB := flag.Int("cache", 16, "block cache size in MiB")
	batches := flag.Int("batches", 2000, "batches to load")
	samples := flag.Int("samples", 1000, "samples per batch")
	total := flag.Int("total", 1_000_000, "corrections to sign for")
	workers := flag.Int("workers", 32, "concurrent writers")
	batch := flag.Uint64("batch", 1, "batch id to read")
	paged := flag.Bool("paged", false, "page through samples instead of a lookup")
	flag.Usage = usage
	flag.Parse()

	db, err := batchdb.Open(*dir, batchdb.Options{
		MemtableBytes:   *memMB << 20,
		BlockCacheBytes: *cacheMB << 20,
	})
	if err != nil {
		fatal(err)
	}
	defer db.Close()

	switch cmd {
	case "load":
		load(db, *batches, *samples)
	case "correct":
		correct(db, *total, *workers)
	case "read":
		read(db, batchdb.BatchID(*batch), *paged)
	case "compact":
		if err := db.Compact(context.Background()); err != nil {
			fatal(err)
		}
		fmt.Println("compacted")
		fmt.Printf("%+v\n", db.Stats())
	case "stats":
		fmt.Printf("%+v\n", db.Stats())
	default:
		usage()
		os.Exit(2)
	}
}

func fatal(err error) {
	fmt.Fprintln(os.Stderr, "error:", err)
	os.Exit(1)
}

func load(db *batchdb.DB, batches, samples int) {
	start := time.Now()
	for b := 1; b <= batches; b++ {
		w := db.NewWriteBatch()
		w.CreateBatch(batchdb.BatchID(b))
		for s := 0; s < samples; s++ {
			w.PutOriginal(batchdb.BatchID(b), batchdb.SampleNo(s), float64(s%1000)/10)
		}
		if err := w.Commit().Wait(); err != nil {
			fatal(err)
		}
	}
	n := batches * samples
	el := time.Since(start)
	fmt.Printf("loaded %d samples in %v (%.0f samples/s)\n", n, el.Round(time.Millisecond), float64(n)/el.Seconds())
	fmt.Printf("%+v\n", db.Stats())
}

func correct(db *batchdb.DB, total, workers int) {
	start := time.Now()
	jobs := make(chan int, workers*4)
	var done int64
	errCh := make(chan error, workers)
	worker := func() {
		for i := range jobs {
			// Deterministic spread across batches 1..total/500.
			b := batchdb.BatchID(i%2000 + 1)
			no := batchdb.SampleNo((i / 2000) % 1000)
			w := db.NewWriteBatch()
			w.Correct(b, no, float64(i%1000)/10)
			if err := w.Commit().Wait(); err != nil {
				errCh <- err
				return
			}
			done++
		}
		errCh <- nil
	}
	for i := 0; i < workers; i++ {
		go worker()
	}
	for i := 0; i < total; i++ {
		jobs <- i
	}
	close(jobs)
	for i := 0; i < workers; i++ {
		if err := <-errCh; err != nil {
			fatal(err)
		}
	}
	el := time.Since(start)
	fmt.Printf("signed %d corrections in %v = %.0f/s (%d workers)\n",
		total, el.Round(time.Millisecond), float64(total)/el.Seconds(), workers)
	fmt.Printf("%+v\n", db.Stats())
}

func read(db *batchdb.DB, id batchdb.BatchID, paged bool) {
	sn, err := db.Snapshot()
	if err != nil {
		fatal(err)
	}
	defer sn.Close()
	start := time.Now()
	if paged {
		n := 0
		cur := sn.Samples(id)
		for {
			s, ok := cur.Next()
			if !ok {
				break
			}
			if n < 5 {
				fmt.Printf("sample %d: %.2f g (%s)\n", s.No, s.Weight, s.Kind)
			}
			n++
		}
		if err := cur.Err(); err != nil {
			fatal(err)
		}
		fmt.Printf("%d samples in batch %d, paged in %v\n", n, id, time.Since(start).Round(time.Microsecond))
		return
	}
	fmt.Println("usage: -paged is required for reads in this demo")
}
