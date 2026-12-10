// Command transferd runs the warehouse transfer ledger as a local HTTP
// service. It is the same store package used directly by the benchmark and
// tests; the HTTP layer only adds JSON/CSV transport and the embedded console.
package main

import (
	"context"
	"flag"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"gsb50120/internal/httpapi"
	"gsb50120/internal/store"
)

func main() {
	addr := flag.String("addr", "127.0.0.1:18080", "listen address")
	dir := flag.String("dir", "./data", "data directory")
	compactEvery := flag.Uint64("compact-every", 20_000, "background compaction every N committed txns (0 disables)")
	batchWaitMS := flag.Int("batch-wait-ms", 2, "group-commit batch wait in milliseconds")
	maxBatch := flag.Int("max-batch", 256, "maximum transactions per WAL group commit")
	flag.Parse()

	log.SetFlags(log.LstdFlags | log.Lmicroseconds)
	cfg := store.DefaultConfig(*dir)
	cfg.CompactEvery = *compactEvery
	cfg.BatchWait = time.Duration(*batchWaitMS) * time.Millisecond
	cfg.MaxBatch = *maxBatch

	st, err := store.Open(cfg)
	if err != nil {
		log.Fatalf("open store: %v", err)
	}

	srv := &http.Server{
		Addr:              *addr,
		Handler:           httpapi.New(st).Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)

	go func() {
		log.Printf("transferd listening on http://%s (data=%s, compact-every=%d)", *addr, *dir, *compactEvery)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("http server: %v", err)
		}
	}()

	<-stop
	log.Printf("shutdown signal received; draining ...")
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	if err := srv.Shutdown(ctx); err != nil {
		log.Printf("http shutdown: %v", err)
	}
	if err := st.Close(); err != nil {
		log.Printf("store close: %v", err)
		os.Exit(1)
	}
	log.Printf("transferd stopped cleanly")
}
