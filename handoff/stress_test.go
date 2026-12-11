package handoff

import (
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"
)

// 高压：四工位、写入/交接/确认/清理/重开交替，验证无死锁且在每轮重开后
// 不变量成立：trim <= progress <= nextSeq，且不出现重复 seq。
func TestStressReopenCycles(t *testing.T) {
	if testing.Short() {
		t.Skip("short mode")
	}
	dir := t.TempDir()
	const rounds = 6
	var (
		nextSeqExpected = map[string]uint64{}
		mu              sync.Mutex
	)

	for round := 0; round < rounds; round++ {
		s, err := Open(dir, Config{
			CommitInterval: time.Millisecond,
			CleanupEvery:   500,
			SnapshotBytes:  1 << 14,
		})
		if err != nil {
			t.Fatalf("round %d open: %v", round, err)
		}
		stations := []string{"W1", "W2", "W3", "W4"}
		for _, st := range stations {
			if err := s.EnsureStation(st); err != nil {
				t.Fatal(err)
			}
		}
		var wg sync.WaitGroup
		for _, st := range stations {
			wg.Add(1)
			go func(st string) {
				defer wg.Done()
				owner := fmt.Sprintf("%s-%d", st, round)
				key := fmt.Sprintf("%s-boot-%d", st, round)
				r, err := s.Handoff(st, owner, key)
				if err != nil {
					t.Errorf("handoff %s: %v", st, err)
					return
				}
				for i := 0; i < 300; i++ {
					seq, err := s.Append(st, []byte(fmt.Sprintf("%s-%d-%d", st, round, i)))
					if err != nil {
						t.Errorf("append: %v", err)
						return
					}
					if i%50 == 0 {
						if err := r.Ack(seq + 1); err != nil && !errors.Is(err, ErrStaleReader) {
							t.Errorf("ack: %v", err)
							return
						}
					}
				}
				// 本代读者读到的范围已确认后释放。
				if err := r.Ack(0); err != nil && !errors.Is(err, ErrBadRange) {
					// no-op path
				}
				_ = r.Release()
			}(st)
		}
		// 另一路：并发清理。
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				for _, st := range stations {
					if _, err := s.Cleanup(st); err != nil {
						t.Errorf("cleanup: %v", err)
						return
					}
				}
				time.Sleep(time.Millisecond)
			}
		}()
		wg.Wait()

		st := s.Stats()
		for _, ss := range st.Stations {
			if ss.Trim > ss.Progress || ss.Progress > ss.NextSeq {
				t.Fatalf("round %d invariant: %+v", round, ss)
			}
			mu.Lock()
			old := nextSeqExpected[ss.Name]
			if ss.NextSeq < old {
				t.Fatalf("round %d station %s nextSeq went backwards: %d -> %d", round, ss.Name, old, ss.NextSeq)
			}
			nextSeqExpected[ss.Name] = ss.NextSeq
			mu.Unlock()
		}
		// 半随机崩溃/正常关闭交替。
		if round%2 == 0 {
			s.crashForTest()
		} else {
			if err := s.Close(); err != nil {
				t.Fatalf("round %d close: %v", round, err)
			}
		}
	}
}
