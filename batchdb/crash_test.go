package batchdb

import (
	"bufio"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestKillDuringWrites simulates a power cut with SIGKILL on a child process
// that is signing for batches. Every batch the child reported as signed for
// must be recovered completely; a batch that was not signed for is either
// entirely present or entirely absent, never partial.
func TestKillDuringWrites(t *testing.T) {
	if os.Getenv("BATCHDB_CRASH_CHILD") != "" {
		crashChild()
		return
	}
	for round := 0; round < 3; round++ {
		dir := t.TempDir()
		cmd := exec.Command(os.Args[0], "-test.run=TestKillDuringWrites")
		cmd.Env = append(os.Environ(),
			"BATCHDB_CRASH_CHILD=1",
			"BATCHDB_CRASH_DIR="+dir,
			"BATCHDB_CRASH_ROUND="+strconv.Itoa(round),
		)
		out, err := cmd.StdoutPipe()
		if err != nil {
			t.Fatal(err)
		}
		if err := cmd.Start(); err != nil {
			t.Fatal(err)
		}
		acked := map[BatchID]bool{}
		sc := bufio.NewScanner(out)
		deadline := time.After(10 * time.Second)
		readerDone := make(chan struct{})
		go func() {
			defer close(readerDone)
			for sc.Scan() {
				line := strings.TrimSpace(sc.Text())
				if !strings.HasPrefix(line, "ACK ") {
					continue
				}
				id, err := strconv.ParseUint(strings.TrimPrefix(line, "ACK "), 10, 64)
				if err == nil {
					acked[BatchID(id)] = true
				}
			}
		}()
		select {
		case <-deadline:
		case <-readerDone:
		}
		// Kill -9 the child: no deferred cleanup runs.
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		<-readerDone

		db, err := Open(dir, Options{})
		if err != nil {
			t.Fatalf("round %d: reopen after kill: %v", round, err)
		}
		sn, err := db.Snapshot()
		if err != nil {
			db.Close()
			t.Fatal(err)
		}
		// Every signed-for batch must be complete.
		for id := range acked {
			for no := SampleNo(0); no < 5; no++ {
				if _, ok, _ := sn.GetSample(id, no); !ok {
					t.Fatalf("round %d: signed batch %d lost sample %d", round, id, no)
				}
			}
		}
		// Every batch present must be complete: no partial batch anywhere.
		cur := sn.AllSamples()
		perBatch := map[BatchID]int{}
		for {
			s, ok := cur.Next()
			if !ok {
				break
			}
			perBatch[s.Batch]++
		}
		sn.Close()
		if n := len(perBatch); n < len(acked) {
			t.Fatalf("round %d: %d batches recovered, %d were signed for", round, n, len(acked))
		}
		for id, n := range perBatch {
			if n != 5 {
				t.Fatalf("round %d: batch %d recovered partial (%d/5 samples)", round, id, n)
			}
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
		t.Logf("round %d: %d batches signed before kill, %d recovered, all complete",
			round, len(acked), len(perBatch))
	}
}

// crashChild writes five-sample batches and prints ACK for each one whose
// Receipt.Wait returned. The parent SIGKILLs it at an arbitrary point.
func crashChild() {
	dir := os.Getenv("BATCHDB_CRASH_DIR")
	round, _ := strconv.Atoi(os.Getenv("BATCHDB_CRASH_ROUND"))
	db, err := Open(dir, Options{MemtableBytes: 4 << 10, DisableBackgroundCompaction: round%2 == 0})
	if err != nil {
		fmt.Println("ERR", err)
		os.Exit(1)
	}
	w := bufio.NewWriter(os.Stdout)
	defer w.Flush()
	for id := 1; ; id++ {
		wb := db.NewWriteBatch()
		wb.CreateBatch(BatchID(id))
		for no := 0; no < 5; no++ {
			wb.PutOriginal(BatchID(id), SampleNo(no), float64(id*10+no))
		}
		if err := wb.Commit().Wait(); err != nil {
			fmt.Println("ERR", err)
			os.Exit(1)
		}
		fmt.Fprintf(w, "ACK %d\n", id)
		// Flush every 7th batch so a flush is in flight when we get killed.
		if id%7 == 0 {
			w.Flush()
			go db.Flush()
		}
	}
}

// TestConcurrentSnapshotsDifferentAges opens two reports at different
// sequences, compacts, and checks both still see exactly their own view.
func TestConcurrentSnapshotsDifferentAges(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 4 << 10, DisableBackgroundCompaction: true})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	for b := 1; b <= 20; b++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(b))
		w.PutOriginal(BatchID(b), 1, float64(b))
		mustWait(t, w.Commit())
	}
	oldSnap, _ := db.Snapshot()
	defer oldSnap.Close()

	for b := 1; b <= 20; b++ {
		for k := 0; k < 30; k++ {
			w := db.NewWriteBatch()
			w.Correct(BatchID(b), 1, float64(b*100+k))
			mustWait(t, w.Commit())
		}
	}
	newSnap, _ := db.Snapshot()
	defer newSnap.Close()
	if err := db.Flush(); err != nil {
		t.Fatal(err)
	}
	if err := db.Compact(t.Context()); err != nil {
		t.Fatal(err)
	}

	for b := 1; b <= 20; b++ {
		s, ok, err := oldSnap.GetSample(BatchID(b), 1)
		if err != nil || !ok {
			t.Fatalf("old snapshot lost batch %d: %v", b, err)
		}
		if s.Weight != float64(b) {
			t.Fatalf("old snapshot batch %d = %v, want %v", b, s.Weight, float64(b))
		}
		s2, ok, err := newSnap.GetSample(BatchID(b), 1)
		if err != nil || !ok {
			t.Fatalf("new snapshot lost batch %d: %v", b, err)
		}
		if want := float64(b*100 + 29); s2.Weight != want {
			t.Fatalf("new snapshot batch %d = %v, want %v", b, s2.Weight, want)
		}
	}
	// The old snapshot must see exactly one sample per batch, none of the
	// corrections duplicated.
	cur := oldSnap.AllSamples()
	n := 0
	for {
		if _, ok := cur.Next(); !ok {
			break
		}
		n++
	}
	if n != 20 {
		t.Fatalf("old snapshot saw %d samples, want 20", n)
	}
}

// TestFlushWhileSnapshotPages flushes and compacts repeatedly while a reader
// pages through a snapshot, checking the page count never changes.
func TestFlushWhileSnapshotPages(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, Options{MemtableBytes: 8 << 10, DisableBackgroundCompaction: false})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for b := 0; b < 40; b++ {
		w := db.NewWriteBatch()
		w.CreateBatch(BatchID(b))
		for s := 0; s < 20; s++ {
			w.PutOriginal(BatchID(b), SampleNo(s), float64(s))
		}
		mustWait(t, w.Commit())
	}
	sn, _ := db.Snapshot()
	defer sn.Close()

	var wg sync.WaitGroup
	stop := make(chan struct{})
	wg.Add(1)
	go func() {
		defer wg.Done()
		id := BatchID(1000)
		for {
			select {
			case <-stop:
				return
			default:
			}
			w := db.NewWriteBatch()
			w.CreateBatch(id)
			w.PutOriginal(id, 0, 1)
			if err := w.Commit().Wait(); err != nil {
				t.Error(err)
				return
			}
			id++
		}
	}()
	total := 0
	from := SampleKey{}
	for {
		page, more, err := sn.ScanSamples(from, 37)
		if err != nil {
			t.Fatal(err)
		}
		total += len(page)
		_ = db.Flush()
		_ = db.Compact(t.Context())
		if !more {
			break
		}
		last := page[len(page)-1]
		from = SampleKey{Batch: last.Batch, No: last.No + 1}
	}
	close(stop)
	wg.Wait()
	if total != 40*20 {
		t.Fatalf("snapshot paged %d samples, want %d", total, 40*20)
	}
}

var _ = filepath.Join
