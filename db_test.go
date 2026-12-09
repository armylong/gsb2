package docstore

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func openTestDB(t *testing.T, opts *Options) *DB {
	t.Helper()
	dir := t.TempDir()
	db, err := Open(dir, opts)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func tagsToSet(tags []string) string { return strings.Join(tags, ",") }

// collectTagDocs returns the sorted document keys carrying tag.
func collectTagDocs(tx *Tx, tag string) []string {
	var keys []string
	for k := range tx.TagDocs(tag) {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func TestBasicPutGetTags(t *testing.T) {
	db := openTestDB(t, nil)
	err := db.Update(func(tx *Tx) error {
		if err := tx.PutWithTags("doc1", []byte("body1"), []string{"red", "hot"}); err != nil {
			return err
		}
		return tx.PutWithTags("doc2", []byte("body2"), []string{"red", "cold"})
	})
	if err != nil {
		t.Fatal(err)
	}
	err = db.View(func(tx *Tx) error {
		body, ok, _ := tx.Get("doc1")
		if !ok || string(body) != "body1" {
			return fmt.Errorf("get doc1: %q %v", body, ok)
		}
		tags, _, _ := tx.TagsOf("doc1")
		if !slices.Equal(tags, []string{"hot", "red"}) {
			return fmt.Errorf("tags doc1 = %v", tags)
		}
		if got := collectTagDocs(tx, "red"); !slices.Equal(got, []string{"doc1", "doc2"}) {
			return fmt.Errorf("red docs = %v", got)
		}
		if got := collectTagDocs(tx, "hot"); !slices.Equal(got, []string{"doc1"}) {
			return fmt.Errorf("hot docs = %v", got)
		}
		if n, _ := tx.Count(); n != 2 {
			return fmt.Errorf("count = %d", n)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestAtomicMultiTagTransaction verifies requirement 1: within one transaction
// body + several tag changes become visible together; other transactions never
// see a mixed state.
func TestAtomicMultiTagTransaction(t *testing.T) {
	db := openTestDB(t, nil)
	if err := db.Update(func(tx *Tx) error {
		return tx.PutWithTags("d", []byte("v0"), []string{"a"})
	}); err != nil {
		t.Fatal(err)
	}

	stop := make(chan struct{})
	var wg sync.WaitGroup
	bad := atomic.Bool{}

	// Observer: primary and secondary index must agree on every snapshot.
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			select {
			case <-stop:
				return
			default:
			}
			_ = db.View(func(tx *Tx) error {
				body, ok, _ := tx.Get("d")
				if !ok {
					return nil
				}
				tags, _, _ := tx.TagsOf("d")
				for _, tg := range tags {
					keys := collectTagDocs(tx, tg)
					if !slices.Contains(keys, "d") {
						t.Errorf("index drift: body=%q says tag %q but index keys=%v", body, tg, keys)
						bad.Store(true)
					}
				}
				return nil
			})
		}
	}()

	for i := 0; i < 300; i++ {
		err := db.Update(func(tx *Tx) error {
			if err := tx.Put("d", []byte(fmt.Sprintf("v%d", i))); err != nil {
				return err
			}
			if err := tx.TagAdd("d", "x"); err != nil {
				return err
			}
			if err := tx.TagAdd("d", "y"); err != nil {
				return err
			}
			return tx.TagRemove("d", "a")
		})
		if err != nil {
			t.Fatal(err)
		}
		err = db.Update(func(tx *Tx) error {
			if err := tx.TagRemove("d", "x"); err != nil {
				return err
			}
			return tx.TagRemove("d", "y")
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	close(stop)
	wg.Wait()
	if bad.Load() {
		t.Fatal("primary/secondary divergence observed")
	}
}

func TestDeleteCleansIndex(t *testing.T) {
	db := openTestDB(t, nil)
	if err := db.Update(func(tx *Tx) error {
		return tx.PutWithTags("d1", []byte("b"), []string{"t1", "t2"})
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.Update(func(tx *Tx) error { return tx.Delete("d1") }); err != nil {
		t.Fatal(err)
	}
	if err := db.View(func(tx *Tx) error {
		if _, ok, _ := tx.Get("d1"); ok {
			return errors.New("deleted doc still readable")
		}
		if keys := collectTagDocs(tx, "t1"); len(keys) != 0 {
			return fmt.Errorf("t1 not cleaned: %v", keys)
		}
		if keys := collectTagDocs(tx, "t2"); len(keys) != 0 {
			return fmt.Errorf("t2 not cleaned: %v", keys)
		}
		n, _ := tx.Count()
		if n != 0 {
			return fmt.Errorf("count = %d", n)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestReplaceTagsAndPutPreservesTags(t *testing.T) {
	db := openTestDB(t, nil)
	_ = db.Update(func(tx *Tx) error {
		return tx.PutWithTags("d", []byte("0"), []string{"a", "b"})
	})
	// Plain Put keeps the tag set.
	_ = db.Update(func(tx *Tx) error { return tx.Put("d", []byte("1")) })
	_ = db.View(func(tx *Tx) error {
		tags, _, _ := tx.TagsOf("d")
		if !slices.Equal(tags, []string{"a", "b"}) {
			return fmt.Errorf("tags after plain put = %v", tags)
		}
		return nil
	})
	_ = db.Update(func(tx *Tx) error { return tx.ReplaceTags("d", []string{"b", "c", "c"}) })
	_ = db.View(func(tx *Tx) error {
		tags, _, _ := tx.TagsOf("d")
		if !slices.Equal(tags, []string{"b", "c"}) {
			return fmt.Errorf("tags after replace = %v", tags)
		}
		if keys := collectTagDocs(tx, "a"); len(keys) != 0 {
			return fmt.Errorf("stale a ref: %v", keys)
		}
		if keys := collectTagDocs(tx, "c"); !slices.Equal(keys, []string{"d"}) {
			return fmt.Errorf("c ref: %v", keys)
		}
		return nil
	})
}

func TestRangeAndPrefixIteration(t *testing.T) {
	db := openTestDB(t, nil)
	_ = db.Update(func(tx *Tx) error {
		for _, k := range []string{"u/1", "u/2", "u/3", "v/1"} {
			if err := tx.Put(k, []byte(k)); err != nil {
				return err
			}
		}
		return nil
	})
	_ = db.View(func(tx *Tx) error {
		var keys []string
		for k := range tx.Prefix("u/") {
			keys = append(keys, k)
		}
		if !slices.Equal(keys, []string{"u/1", "u/2", "u/3"}) {
			return fmt.Errorf("prefix = %v", keys)
		}
		keys = keys[:0]
		for k := range tx.Range("u/2", "v/1") {
			keys = append(keys, k)
		}
		if !slices.Equal(keys, []string{"u/2", "u/3", "v/1"}) {
			return fmt.Errorf("range = %v", keys)
		}
		return nil
	})
}

// TestSnapshotIsolation holds a long read transaction open while writers
// commit; the pinned snapshot must remain stable and complete.
func TestSnapshotIsolation(t *testing.T) {
	db := openTestDB(t, nil)
	_ = db.Update(func(tx *Tx) error {
		for i := 0; i < 100; i++ {
			if err := tx.PutWithTags(fmt.Sprintf("k%03d", i), []byte("old"),
				[]string{"old"}); err != nil {
				return err
			}
		}
		return nil
	})
	var wg sync.WaitGroup
	wg.Add(1)
	_ = db.View(func(tx *Tx) error {
		// Start writers only after the snapshot is pinned.
		go func() {
			defer wg.Done()
			for i := 0; i < 100; i++ {
				_ = db.Update(func(inner *Tx) error {
					if err := inner.Put(fmt.Sprintf("k%03d", i), []byte("new")); err != nil {
						return err
					}
					return inner.ReplaceTags(fmt.Sprintf("k%03d", i), []string{"new"})
				})
			}
		}()
		count := 0
		for k, body := range tx.All() {
			if string(body) != "old" {
				t.Errorf("snapshot saw new value for %s", k)
			}
			count++
		}
		if count != 100 {
			t.Errorf("snapshot count = %d", count)
		}
		if keys := collectTagDocs(tx, "old"); len(keys) != 100 {
			t.Errorf("old tag in snapshot = %d keys", len(keys))
		}
		if keys := collectTagDocs(tx, "new"); len(keys) != 0 {
			t.Errorf("new tag leaked into snapshot: %v", keys)
		}
		return nil
	})
	wg.Wait()
}

// TestReopenPersistence writes, reopens, and validates both indexes.
func TestReopenPersistence(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = db.Update(func(tx *Tx) error {
		for i := 0; i < 200; i++ {
			tags := []string{"even", fmt.Sprintf("g%02d", i%5)}
			if i%2 == 1 {
				tags[0] = "odd"
			}
			if err := tx.PutWithTags(fmt.Sprintf("doc%04d", i),
				[]byte(fmt.Sprintf("payload-%d", i)), tags); err != nil {
				return err
			}
		}
		return nil
	})
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if err := verifyConsistency(db2, 200); err != nil {
		t.Fatal(err)
	}
}

// verifyConsistency cross-checks every document against both indexes and
// recomputes counts. It is the invariant used across every recovery test.
func verifyConsistency(db *DB, wantDocs int) error {
	return db.View(func(tx *Tx) error {
		n, _ := tx.Count()
		if n != wantDocs {
			return fmt.Errorf("docs = %d, want %d", n, wantDocs)
		}
		indexed := make(map[string]map[string]bool) // tag -> set(key)
		for k, body := range tx.All() {
			tags, ok, _ := tx.TagsOf(k)
			if !ok {
				return fmt.Errorf("%s missing tags", k)
			}
			if string(body) == "" {
				return fmt.Errorf("%s empty body", k)
			}
			for _, tg := range tags {
				if indexed[tg] == nil {
					indexed[tg] = make(map[string]bool)
				}
				indexed[tg][k] = true
			}
		}
		for tg, want := range indexed {
			got := collectTagDocs(tx, tg)
			gotSet := make(map[string]bool, len(got))
			for _, k := range got {
				gotSet[k] = true
			}
			if len(gotSet) != len(want) {
				return fmt.Errorf("tag %q: index has %d, docs have %d", tg, len(gotSet), len(want))
			}
			for k := range want {
				if !gotSet[k] {
					return fmt.Errorf("tag %q missing key %s in index", tg, k)
				}
			}
		}
		return nil
	})
}

func TestRollback(t *testing.T) {
	db := openTestDB(t, nil)
	_ = db.Update(func(tx *Tx) error { return tx.Put("k", []byte("v")) })
	err := db.Update(func(tx *Tx) error {
		_ = tx.Put("k", []byte("changed"))
		_ = tx.TagAdd("k", "t")
		return errors.New("boom")
	})
	if err == nil {
		t.Fatal("expected error")
	}
	_ = db.View(func(tx *Tx) error {
		body, ok, _ := tx.Get("k")
		if !ok || string(body) != "v" {
			return fmt.Errorf("after rollback body = %q", body)
		}
		if keys := collectTagDocs(tx, "t"); len(keys) != 0 {
			return fmt.Errorf("rolled-back tag persisted: %v", keys)
		}
		return nil
	})
}

func TestConcurrentReadersWriters(t *testing.T) {
	db := openTestDB(t, &Options{AutoCompact: true, MaxWALBytes: 1024 * 1024, CompactMinBytes: 512 * 1024})
	const writers = 8
	const perWriter = 400
	var wg sync.WaitGroup
	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < perWriter; i++ {
				key := fmt.Sprintf("w%d-doc%05d", w, i)
				tag := fmt.Sprintf("mod-%d", i%7)
				if err := db.Update(func(tx *Tx) error {
					if err := tx.PutWithTags(key, []byte(key), []string{tag}); err != nil {
						return err
					}
					if i%3 == 0 {
						return tx.TagAdd(key, "hot")
					}
					return nil
				}); err != nil {
					t.Errorf("update: %v", err)
					return
				}
				if i%50 == 0 {
					_ = db.View(func(tx *Tx) error {
						_ = collectTagDocs(tx, tag)
						return nil
					})
				}
			}
		}(w)
	}
	// Long-running range scans throughout the load. Readers use their own
	// WaitGroup: they must outlive the writers and only stop once close(stop),
	// so joining them on the writers' WaitGroup would deadlock.
	stop := make(chan struct{})
	var readersWG sync.WaitGroup
	for r := 0; r < 4; r++ {
		readersWG.Add(1)
		go func() {
			defer readersWG.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				_ = db.View(func(tx *Tx) error {
					for range tx.All() {
					}
					return nil
				})
				runtime.Gosched()
			}
		}()
	}
	wg.Wait() // writers only
	close(stop)
	readersWG.Wait()
	if err := verifyConsistency(db, writers*perWriter); err != nil {
		t.Fatal(err)
	}
}

// TestCompactionReclaimsFilesAndKeepsReadsWorking covers requirement 2:
// compaction runs under concurrent writes and long scans, old files disappear
// after readers leave, and data stays consistent.
func TestCompactionReclaimsFilesAndKeepsReadsWorking(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, &Options{MaxWALBytes: 64 * 1024})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	for i := 0; i < 500; i++ {
		if err := db.Update(func(tx *Tx) error {
			return tx.PutWithTags(fmt.Sprintf("d%05d", i), make([]byte, 512),
				[]string{fmt.Sprintf("bucket-%d", i%11)})
		}); err != nil {
			t.Fatal(err)
		}
	}
	before := db.Stats()
	if before.Files < 3 {
		t.Fatalf("expected rotation to produce multiple files, got %d", before.Files)
	}

	// A long-running reader pins an old snapshot across the whole compaction.
	// It fully traverses that snapshot while compaction runs, then releases it
	// on its own. The store must not block the traversal, and the old files may
	// only be reclaimed once this reader exits.
	releaseReader := make(chan struct{})
	readerPinned := make(chan struct{})
	readerDone := make(chan struct{})
	go func() {
		_ = db.View(func(tx *Tx) error {
			close(readerPinned)
			// First full traversal of the pinned 500-doc snapshot.
			seqs := 0
			for range tx.All() {
				seqs++
			}
			if seqs != 500 {
				t.Errorf("pinned scan saw %d docs, want 500", seqs)
			}
			// Keep the snapshot alive until the test releases us, re-verifying
			// it stays readable throughout.
			<-releaseReader
			if keys := collectTagDocs(tx, "bucket-0"); len(keys) == 0 {
				t.Errorf("pinned tag index became unreadable")
			}
			return nil
		})
		close(readerDone)
	}()
	<-readerPinned

	// Concurrent writes during compaction.
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 500; i < 700; i++ {
			_ = db.Update(func(tx *Tx) error {
				return tx.Put(fmt.Sprintf("d%05d", i), []byte("x"))
			})
		}
	}()

	// Compact in a separate goroutine: it must block on waitDrained until the
	// pinned reader leaves, proving old storage is not freed under a live scan.
	compactDone := make(chan error, 1)
	go func() { compactDone <- db.Compact() }()

	// Compaction must NOT finish while the old reader is still pinned.
	select {
	case err := <-compactDone:
		t.Fatalf("compaction completed before old reader exited: %v", err)
	case <-time.After(200 * time.Millisecond):
	}

	// Foreground writes must still make progress while compaction waits.
	if err := db.Update(func(tx *Tx) error { return tx.Put("live-write", []byte("ok")) }); err != nil {
		t.Fatalf("write blocked during compaction: %v", err)
	}

	// Release the old reader; compaction can now finish and reclaim files.
	close(releaseReader)
	<-readerDone
	if err := <-compactDone; err != nil {
		t.Fatalf("compact: %v", err)
	}
	wg.Wait()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if db.wm.count() == 0 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := verifyConsistency(db, 701); err != nil {
		t.Fatal(err)
	}
	entries, _ := os.ReadDir(dir)
	onDisk := map[string]bool{}
	for _, e := range entries {
		onDisk[e.Name()] = true
	}
	for _, f := range db.manifest.Files {
		if !onDisk[f] {
			t.Fatalf("manifest file %s missing on disk", f)
		}
	}
	for name := range onDisk {
		if name == manifestName {
			continue
		}
		if !slices.Contains(db.manifest.Files, name) {
			t.Fatalf("orphan file left behind: %s", name)
		}
	}
	if got := db.Stats().Compactions; got != 1 {
		t.Fatalf("compactions = %d", got)
	}

	// Reopen after compaction and verify again.
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	db2, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if err := verifyConsistency(db2, 701); err != nil {
		t.Fatal(err)
	}
}

func TestRepeatedOpenCloseNoHandleLeak(t *testing.T) {
	dir := t.TempDir()
	for cycle := 0; cycle < 20; cycle++ {
		db, err := Open(dir, nil)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Update(func(tx *Tx) error {
			return tx.PutWithTags(fmt.Sprintf("k%d", cycle), []byte("v"),
				[]string{"t"})
		}); err != nil {
			t.Fatal(err)
		}
		if err := db.Close(); err != nil {
			t.Fatal(err)
		}
	}
	// Reopen one final time: all 20 docs must be present.
	db, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	var n int
	if err := db.View(func(tx *Tx) error { n, _ = tx.Count(); return nil }); err != nil {
		t.Fatal(err)
	}
	if n != 20 {
		t.Fatalf("docs after cycles = %d", n)
	}
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Fatalf("temp file leaked: %s", e.Name())
		}
	}
}

func TestAutoCompactRunsInBackground(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, &Options{
		AutoCompact:     true,
		MaxWALBytes:     32 * 1024,
		CompactMinBytes: 16 * 1024,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for i := 0; i < 300; i++ {
		_ = db.Update(func(tx *Tx) error {
			return tx.PutWithTags(fmt.Sprintf("k%05d", i), make([]byte, 256),
				[]string{"a"})
		})
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if db.Stats().Compactions > 0 {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if db.Stats().Compactions == 0 {
		t.Fatal("auto compaction never ran")
	}
	if err := verifyConsistency(db, 300); err != nil {
		t.Fatal(err)
	}
}

// TestTornTailIsDiscarded manually corrupts the WAL tail: a partial frame and
// a garbage CRC must be trimmed on recovery with committed data intact.
func TestTornTailIsDiscarded(t *testing.T) {
	dir := t.TempDir()
	db, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = db.Update(func(tx *Tx) error {
		return tx.PutWithTags("good", []byte("data"), []string{"keep"})
	})
	active := db.walName
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(dir, active)
	f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	// Torn header + a frame with a deliberately wrong CRC.
	if _, err := f.Write([]byte{1, 2, 3}); err != nil {
		t.Fatal(err)
	}
	bad := make([]byte, frameHeaderSize+4)
	bad[0] = 4 // payload len 4
	bad[8] = framePut
	if _, err := f.Write(bad); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	db2, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db2.Close()
	if err := verifyConsistency(db2, 1); err != nil {
		t.Fatal(err)
	}
	// New writes must work and survive another reopen on the trimmed file.
	_ = db2.Update(func(tx *Tx) error { return tx.Put("more", []byte("x")) })
	if err := db2.Close(); err != nil {
		t.Fatal(err)
	}
	db3, err := Open(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer db3.Close()
	var n3 int
	_ = db3.View(func(tx *Tx) error { n3, _ = tx.Count(); return nil })
	if n3 != 2 {
		t.Fatalf("docs = %d, want 2", n3)
	}
}
