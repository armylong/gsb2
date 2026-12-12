package coldstore

import (
	"fmt"
	"sync"
	"testing"
)

// TestConcurrentResend 多 goroutine 并发重发同一笔：只生效一次，全部拿到同一回单。
func TestConcurrentResend(t *testing.T) {
	s, _ := openTempStore(t)
	req := ci("scale-c", 77, "cb", "L1", 4242)
	if _, err := s.Apply(req); err != nil {
		t.Fatal(err)
	}

	const n = 32
	var wg sync.WaitGroup
	errs := make(chan error, n)
	seqs := make([]uint64, n)
	wg.Add(n)
	for i := 0; i < n; i++ {
		go func(idx int) {
			defer wg.Done()
			rc, err := s.Apply(req) // 全是重发
			if err != nil {
				errs <- err
				return
			}
			seqs[idx] = rc.Seq
		}(i)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("并发重发出错: %v", err)
	}
	for _, seq := range seqs {
		if seq != 1 {
			t.Fatalf("重发产生非首次序列号 %d", seq)
		}
	}
	h, _ := s.HeadSeq()
	if h != 1 {
		t.Fatalf("head=%d，并发重发被重复计算", h)
	}
	snap, _ := s.Head()
	defer snap.Close()
	if w, _ := snap.TotalWeightAt(0); w != 4242 {
		t.Fatalf("总重被并发重发改变: %d", w)
	}
}

// TestConcurrentMixedWrites 多称台并发写不同箱号 + 并发重发，序列号严格不重复。
func TestConcurrentMixedWrites(t *testing.T) {
	s, _ := openTempStore(t)
	const writers = 8
	const per = 200
	var wg sync.WaitGroup
	wg.Add(writers)
	for w := 0; w < writers; w++ {
		go func(id int) {
			defer wg.Done()
			station := "sw" + string(rune('0'+id))
			for i := 0; i < per; i++ {
				box := fmt.Sprintf("W%d-%05d", id, i)
				req := ci(station, uint64(i+1), box, "L1", int64(10+i))
				if _, err := s.Apply(req); err != nil {
					t.Errorf("写失败: %v", err)
					return
				}
				// 偶发重发，命中快速路径。
				if i%7 == 0 {
					if _, err := s.Apply(req); err != nil {
						t.Errorf("重发失败: %v", err)
						return
					}
				}
			}
		}(w)
	}
	wg.Wait()
	h, _ := s.HeadSeq()
	if h != writers*per {
		t.Fatalf("head=%d 期望 %d（重发不应产生新序列号）", h, writers*per)
	}
	snap, _ := s.Head()
	defer snap.Close()
	n, err := snap.CountAlive()
	if err != nil {
		t.Fatal(err)
	}
	if n != writers*per {
		t.Fatalf("在库箱数 %d 期望 %d", n, writers*per)
	}
}
