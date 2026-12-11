package relib

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"

	"relib/internal/codes"
)

// Six repairers write concurrently over overlapping page regions. Hot-key
// transactions contend and either win in a defined order or lose with an
// explainable conflict; each repairer's independent revisions must all commit
// and survive, proving no write is silently lost under concurrency.
func TestSixWriterConcurrency(t *testing.T) {
	s, _ := testStore(t)
	defer s.Close()

	const writers = 6
	const rounds = 200
	const sharedKeys = 50

	var wg sync.WaitGroup
	var committed, conflicted int64

	for w := 0; w < writers; w++ {
		wg.Add(1)
		go func(author uint64) {
			defer wg.Done()
			for r := 0; r < rounds; r++ {
				// Independent revision: must always commit.
				private := loc(1, 1, 1000+uint32(author), uint32(r), codes.KindDamage)
				pid, err := s.Begin(author)
				if err != nil {
					t.Error(err)
					return
				}
				if err := s.Put(pid, Revision{Loc: private, Text: "mine"}); err != nil {
					t.Error(err)
					return
				}
				if _, err := s.Commit(pid); err != nil {
					t.Errorf("private commit failed: %v", err)
					return
				}

				// Contending revision over a shared hot key.
				shared := loc(1, 1, uint32(r%sharedKeys), 0, codes.KindText)
				hid, err := s.Begin(author)
				if err != nil {
					t.Error(err)
					return
				}
				if err := s.Put(hid, Revision{Loc: shared, Text: "hot", Revision: uint64(r) + 1}); err != nil {
					t.Error(err)
					return
				}
				if _, err := s.Commit(hid); err != nil {
					if !errors.Is(err, ErrConflict) {
						t.Errorf("unexpected commit error: %v", err)
						return
					}
					atomic.AddInt64(&conflicted, 1)
					continue
				}
				atomic.AddInt64(&committed, 1)
			}
		}(uint64(w + 1))
	}
	wg.Wait()

	if committed+conflicted != writers*rounds {
		t.Fatalf("accounting lost: committed=%d conflicted=%d total=%d",
			committed, conflicted, writers*rounds)
	}
	if committed == 0 || conflicted == 0 {
		t.Fatalf("expected both outcomes, committed=%d conflicted=%d", committed, conflicted)
	}
	// Every independent revision must be present.
	for w := uint64(1); w <= writers; w++ {
		for r := 0; r < rounds; r++ {
			l := loc(1, 1, 1000+uint32(w), uint32(r), codes.KindDamage)
			if _, err := s.Get(l); err != nil {
				t.Fatalf("private revision missing author=%d round=%d: %v", w, r, err)
			}
		}
	}
	// Each hot key ends with exactly one winning value.
	for k := 0; k < sharedKeys; k++ {
		l := loc(1, 1, uint32(k), 0, codes.KindText)
		e, err := s.Get(l)
		if err != nil {
			t.Fatalf("hot key %d unreadable: %v", k, err)
		}
		if e.Text != "hot" || e.Seq == 0 {
			t.Fatalf("hot key %d bad winner: %+v", k, e)
		}
	}
}
