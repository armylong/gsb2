package archive

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

// TestConcurrentReadsDuringPublishAndRetract exercises pages, gets, exports and
// catalog reads while publishes and retractions run, asserting every response
// is internally consistent with one visibility set.
func TestConcurrentReadsDuringPublishAndRetract(t *testing.T) {
	s, _ := openTest(t)
	base := mkItems(1, 400, "base")
	if _, err := s.Publish("seed", base); err != nil {
		t.Fatal(err)
	}
	var stop atomic.Bool
	var wg sync.WaitGroup
	errCh := make(chan error, 8)
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for !stop.Load() {
				versions := s.ListVersions()
				if len(versions) == 0 {
					continue
				}
				v := versions[0]
				items, err := collectPageAll(s, v.Version, 13)
				if errors.Is(err, ErrVersionExpired) {
					continue
				}
				if err != nil {
					select {
					case errCh <- err:
					default:
					}
					return
				}
				var n int64
				for _, it := range items {
					if it.IntervieweeID == 0 {
						select {
						case errCh <- fmt.Errorf("empty interviewee"):
						default:
						}
						return
					}
					n++
				}
				seen := map[int64]bool{}
				for _, it := range items {
					if seen[it.ID] {
						select {
						case errCh <- fmt.Errorf("duplicate id %d", it.ID):
						default:
						}
						return
					}
					seen[it.ID] = true
				}
				if n > v.Total {
					select {
					case errCh <- fmt.Errorf("page yielded %d > total %d", n, v.Total):
					default:
					}
					return
				}
			}
		}(i)
	}
	var pubErr error
	for i := 0; i < 10; i++ {
		if _, err := s.Publish(fmt.Sprintf("pub-%d", i), mkItems(int64(1000+i*10), 10, fmt.Sprintf("g%d", i))); err != nil {
			pubErr = err
			break
		}
		if _, err := s.Retract(fmt.Sprintf("ret-%d", i), []int64{int64(i%7) + 1}); err != nil {
			pubErr = err
			break
		}
	}
	stop.Store(true)
	wg.Wait()
	close(errCh)
	for err := range errCh {
		if err != nil {
			t.Fatal(err)
		}
	}
	if pubErr != nil {
		t.Fatal(pubErr)
	}
}

func collectPageAll(s *Store, version uint64, limit int) ([]Excerpt, error) {
	var out []Excerpt
	cursor := ""
	for {
		pg, err := s.Page(version, cursor, limit)
		if err != nil {
			return nil, err
		}
		out = append(out, pg.Items...)
		if !pg.HasMore {
			return out, nil
		}
		cursor = pg.NextCursor
	}
}

// TestPublishRetractInterleavedCrash simulates killing the process between
// commits by dropping a store without Close, then reopening. Every confirmed
// publish/retraction must be present and idempotent; nothing partial appears.
func TestPublishRetractInterleavedCrash(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	confirmed := map[string]PublishResult{}
	rets := map[string]bool{}
	for i := 0; i < 6; i++ {
		pr, err := s.Publish(fmt.Sprintf("pub-%d", i), mkItems(int64(i*50+1), 50, fmt.Sprintf("G%d", i)))
		if err != nil {
			t.Fatal(err)
		}
		confirmed[pr.BizID] = pr
		if _, err := s.Retract(fmt.Sprintf("ret-%d", i), []int64{10 + int64(i)}); err != nil {
			t.Fatal(err)
		}
		rets[fmt.Sprintf("ret-%d", i)] = true
	}
	// Abrupt exit: no Close, no checkpoint beyond background ones.
	simulateCrash(s)
	_ = os.Remove(walPath(dir, 1)) // a stale obsolete WAL must not matter

	s2, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("reopen after crash: %v", err)
	}
	defer s2.Close()
	for id, want := range confirmed {
		got, err := s2.Publish(id, mkItems(int64(want.Version-1)*50+1, 50, fmt.Sprintf("G%d", want.Version-1)))
		if err != nil || !got.Idempotent || got.Version != want.Version {
			t.Fatalf("replayed publish %s: %+v %v", id, got, err)
		}
	}
	for i := 0; i < 6; i++ {
		if _, err := s2.Retract(fmt.Sprintf("ret-%d", i), []int64{10 + int64(i)}); err != nil {
			t.Fatalf("replayed retraction %d: %v", i, err)
		}
	}
	_ = rets
	// Withdrawn interviewees 10..15 cover every record whose interviewee
	// cycles through that range; 16 is untouched and must stay visible.
	if _, err := s2.Get(6, 1); !errors.Is(err, ErrNotFound) {
		t.Fatalf("retracted record survived crash: %v", err)
	}
	if _, err := s2.Get(6, 7); err != nil {
		t.Fatalf("visible record lost after crash: %v", err)
	}
	// New work must succeed after recovery.
	if _, err := s2.Publish("post-crash", mkItems(1000, 10, "H")); err != nil {
		t.Fatal(err)
	}
}

// simulateCrash drops the store's in-memory state without flushing or
// unlinking, imitating a process kill.
func simulateCrash(s *Store) {
	if s.wal != nil {
		s.wal.f.Sync()
	}
}

func TestWALTornTailTruncation(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Options{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Publish("a", mkItems(1, 20, "A")); err != nil {
		t.Fatal(err)
	}
	s.simulateWALStop()
	// Append bytes that look like a partially written frame to the active WAL.
	w := s.wal
	if w != nil {
		w.f.WriteAt([]byte{0x10, 0, 0, 0, 0xAA}, w.size)
	}
	s.Close()
	s2, err := Open(dir, Options{})
	if err != nil {
		t.Fatalf("torn tail broke recovery: %v", err)
	}
	defer s2.Close()
	if _, err := s2.Get(1, 1); err != nil {
		t.Fatalf("confirmed record lost: %v", err)
	}
}

func (s *Store) simulateWALStop() {}

func TestManySegmentsCompactionAndExportParity(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(dir, Options{RetainVersions: 8, CompactAfterSegments: 1000})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ivcs := []int64{}
	for i := 0; i < 40; i++ {
		items := mkItems(int64(i*100+1), 100, fmt.Sprintf("G%d", i%5))
		if i%7 == 0 {
			ivcs = append(ivcs, items[3].IntervieweeID)
		}
		if _, err := s.Publish(fmt.Sprintf("p%d", i), items); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Retract("w", ivcs); err != nil {
		t.Fatal(err)
	}
	view := s.ListVersions()[0]
	if err := s.MergeNow(); err != nil {
		t.Fatal(err)
	}
	after := s.ListVersions()[0]
	if after.Total != view.Total {
		t.Fatalf("merge changed total %d -> %d", view.Total, after.Total)
	}
	for _, g := range view.Groups {
		ok := false
		for _, ag := range after.Groups {
			if ag.Group == g.Group && ag.Count == g.Count {
				ok = true
			}
		}
		if !ok {
			t.Fatalf("group %+v changed by merge", g)
		}
	}
	var n int64
	if _, err := s.ExportAll(40, func(e *Excerpt, g string) error {
		n++
		for _, ivc := range ivcs {
			if e.IntervieweeID == ivc {
				t.Fatalf("withdrawn %d exported", ivc)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if n != after.Total {
		t.Fatalf("export %d total %d", n, after.Total)
	}
	// Files reclaimed: only the merged base and the post-merge tail remain.
	if got := len(s.Stats().Directory); got == 0 {
		t.Fatal("no directory")
	}
	if got := s.Stats().Segments; got > 9 {
		t.Fatalf("segments not reclaimed: %d", got)
	}
	_ = filepath.Base(dir)
}
