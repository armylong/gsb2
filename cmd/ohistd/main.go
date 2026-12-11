package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"ohist/internal/archive"
	"ohist/internal/httpapi"
)

func main() {
	dir := flag.String("dir", "", "archive directory (required)")
	addr := flag.String("addr", "127.0.0.1:8420", "listen address")
	retain := flag.Int("retain", 8, "versions to retain")
	checkpoint := flag.Duration("checkpoint", 2*time.Second, "checkpoint interval")
	flag.Parse()
	if *dir == "" {
		fmt.Fprintln(os.Stderr, "ohistd: -dir is required")
		os.Exit(2)
	}
	log.SetFlags(log.LstdFlags | log.Lmsgprefix)
	log.SetPrefix("ohistd ")
	store, err := archive.Open(filepath.Clean(*dir), archive.Options{
		RetainVersions:  *retain,
		CheckpointEvery: *checkpoint,
	})
	if err != nil {
		log.Fatalf("open %s: %v", *dir, err)
	}
	defer store.Close()
	srv := &http.Server{
		Addr:              *addr,
		Handler:           httpapi.New(store),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      120 * time.Second,
	}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-stop
		log.Printf("shutting down")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()
	log.Printf("serving %s on http://%s", *dir, *addr)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatalf("serve: %v", err)
	}
	st := store.Stats()
	log.Printf("closed: versions=%d segments=%d retracted=%d", st.LatestVersion, st.Segments, st.Retracted)
}
