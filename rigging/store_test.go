package rigging

import (
	"fmt"
	"math/rand"
	"sort"
	"sync"
	"testing"
)

func openTemp(t *testing.T, opts *Options) *Store {
	t.Helper()
	s, err := Open(t.TempDir(), opts)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { s.Close() })
	return s
}

func pos(zone, point string, start, end int64) Position {
	return Position{Zone: zone, Point: point, Start: start, End: end}
}

// 要求1: 一次申请所列的位置要么同时确认，要么全部留在原状态。
func TestAtomicMultiPosition(t *testing.T) {
	s := openTemp(t, nil)

	r1, err := s.Apply("req-1", []Position{pos("A", "p1", 10, 20), pos("A", "p2", 10, 20)})
	if err != nil || r1.Status != StatusConfirmed {
		t.Fatalf("apply req-1: %v %v", r1, err)
	}
	// req-2 touches one free and one occupied point: must fail as a whole.
	r2, err := s.Apply("req-2", []Position{pos("A", "p2", 15, 25), pos("A", "p3", 15, 25)})
	if err != nil {
		t.Fatalf("apply req-2: %v", err)
	}
	if r2.Status != StatusRejected {
		t.Fatalf("req-2 should be rejected, got %v", r2.Status)
	}
	// The free-looking p3 must NOT have been booked by the failed request.
	r3, err := s.Apply("req-3", []Position{pos("A", "p3", 15, 25)})
	if err != nil || r3.Status != StatusConfirmed {
		t.Fatalf("p3 should still be free after atomic rejection: %v %v", r3, err)
	}
	// And p2 still belongs to req-1.
	r4, err := s.Apply("req-4", []Position{pos("A", "p2", 15, 25)})
	if err != nil || r4.Status != StatusRejected {
		t.Fatalf("p2 should still be held by req-1: %v %v", r4, err)
	}
}

// 要求5(边界紧邻): [10,20) 与 [20,30) 不冲突。
func TestAdjacentBoundaries(t *testing.T) {
	s := openTemp(t, nil)
	r1, _ := s.Apply("a", []Position{pos("A", "p1", 10, 20)})
	r2, _ := s.Apply("b", []Position{pos("A", "p1", 20, 30)})
	r3, _ := s.Apply("c", []Position{pos("A", "p1", 0, 10)})
	if r1.Status != StatusConfirmed || r2.Status != StatusConfirmed || r3.Status != StatusConfirmed {
		t.Fatalf("adjacent slots must all confirm: %v %v %v", r1.Status, r2.Status, r3.Status)
	}
	// But one minute of overlap must fail.
	r4, _ := s.Apply("d", []Position{pos("A", "p1", 19, 21)})
	if r4.Status != StatusRejected {
		t.Fatalf("overlapping [19,21) must be rejected, got %v", r4.Status)
	}
}

// 要求5(部分重叠): 各种重叠形态都必须被挡住。
func TestPartialOverlapShapes(t *testing.T) {
	s := openTemp(t, nil)
	if r, _ := s.Apply("base", []Position{pos("A", "p1", 100, 200)}); r.Status != StatusConfirmed {
		t.Fatalf("base: %v", r.Status)
	}
	cases := []struct {
		name  string
		start int64
		end   int64
	}{
		{"overlap-left", 50, 150},
		{"overlap-right", 150, 250},
		{"contains", 50, 250},
		{"contained", 120, 180},
		{"exact", 100, 200},
	}
	for i, c := range cases {
		r, err := s.Apply(fmt.Sprintf("ovl-%d", i), []Position{pos("A", "p1", c.start, c.end)})
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if r.Status != StatusRejected {
			t.Fatalf("%s: [%d,%d) must conflict with [100,200)", c.name, c.start, c.end)
		}
	}
	// 不同吊点/不同台区互不影响。
	if r, _ := s.Apply("other-point", []Position{pos("A", "p2", 100, 200)}); r.Status != StatusConfirmed {
		t.Fatalf("other point must confirm")
	}
	if r, _ := s.Apply("other-zone", []Position{pos("B", "p1", 100, 200)}); r.Status != StatusConfirmed {
		t.Fatalf("other zone must confirm")
	}
}

// 要求3 + 现场事故回归: 多人同时争用同一吊点的重叠时段, 只有一组人能领到;
// 所有回执排出一条一致的全序, 最终占用与回执顺序吻合。
func TestConcurrentContentionSingleWinner(t *testing.T) {
	s := openTemp(t, nil)
	const crews = 16
	var wg sync.WaitGroup
	receipts := make([]*Receipt, crews)
	for i := 0; i < crews; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			// 每组都要同一批吊点的重叠时段, 一次占两三个位置。
			r, err := s.Apply(fmt.Sprintf("crew-%02d", i), []Position{
				pos("A", "p1", 100, 200),
				pos("A", "p2", 100, 200),
				pos("A", "p3", 150, 250),
			})
			if err != nil {
				t.Errorf("apply: %v", err)
				return
			}
			receipts[i] = r
		}(i)
	}
	wg.Wait()

	var winners []string
	for _, r := range receipts {
		if r.Status == StatusConfirmed {
			winners = append(winners, r.ReqID)
		}
	}
	if len(winners) != 1 {
		t.Fatalf("exactly one crew may win the rigging point, got %d: %v", len(winners), winners)
	}
	// 全序: 所有回执的 seq 互不重复。
	seen := map[uint64]bool{}
	for _, r := range receipts {
		if seen[r.Seq] {
			t.Fatalf("duplicate seq %d: receipts not totally ordered", r.Seq)
		}
		seen[r.Seq] = true
	}
	// 最终占用与回执一致: 占用者就是唯一赢家。
	sn := s.Snapshot()
	defer sn.Close()
	bs, next, err := sn.ListBookings("A", "", 100)
	if err != nil {
		t.Fatal(err)
	}
	if next != "" {
		t.Fatalf("expected single page, cursor=%q", next)
	}
	if len(bs) != 3 {
		t.Fatalf("winner holds 3 points, snapshot shows %d", len(bs))
	}
	for _, b := range bs {
		if b.ReqID != winners[0] {
			t.Fatalf("booking held by %q, want winner %q", b.ReqID, winners[0])
		}
	}
}

// 要求5(不同台区并行): 并行申请不同台区不应互相阻塞或误判冲突。
func TestParallelDisjointZones(t *testing.T) {
	s := openTemp(t, nil)
	const crews = 32
	var wg sync.WaitGroup
	errs := make([]error, crews)
	statuses := make([]Status, crews)
	for i := 0; i < crews; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			zone := fmt.Sprintf("zone-%d", i%4) // 4 个台区并行
			r, err := s.Apply(fmt.Sprintf("zreq-%02d", i), []Position{
				pos(zone, fmt.Sprintf("p%d", i), 0, 100),
			})
			errs[i] = err
			if r != nil {
				statuses[i] = r.Status
			}
		}(i)
	}
	wg.Wait()
	for i := range errs {
		if errs[i] != nil {
			t.Fatalf("crew %d: %v", i, errs[i])
		}
		if statuses[i] != StatusConfirmed {
			t.Fatalf("crew %d: disjoint zones must all confirm, got %v", i, statuses[i])
		}
	}
}

// 要求2: 撤销指定的那一张已确认申请; 重送原申请仍查到旧回执;
// 重复撤销不能动后来补上的占用。
func TestCancelTargetedAndIdempotent(t *testing.T) {
	s := openTemp(t, nil)
	if _, err := s.Apply("old", []Position{pos("A", "p1", 10, 20)}); err != nil {
		t.Fatal(err)
	}
	cr, err := s.Cancel("old")
	if err != nil || cr.Status != StatusCancelled {
		t.Fatalf("cancel old: %v %v", cr, err)
	}
	// 空出来的位置被后来的申请补上。
	if r, _ := s.Apply("new", []Position{pos("A", "p1", 10, 20)}); r.Status != StatusConfirmed {
		t.Fatalf("later request must confirm after cancel")
	}
	// 重复撤销旧单(重试): 返回旧回执, 不能动 "new" 的占用。
	cr2, err := s.Cancel("old")
	if err != nil || cr2.Status != StatusCancelled || cr2.Seq != cr.Seq {
		t.Fatalf("duplicate cancel must return the same receipt: %v %v", cr2, err)
	}
	sn := s.Snapshot()
	bs, _, _ := sn.ListBookings("A", "", 10)
	sn.Close()
	if len(bs) != 1 || bs[0].ReqID != "new" {
		t.Fatalf("duplicate cancel disturbed later occupancy: %+v", bs)
	}
	// 原申请重送: 查到的是旧回执(已撤销), 不会重新占用。
	r, err := s.Apply("old", []Position{pos("A", "p1", 10, 20)})
	if err != nil || r.Status != StatusCancelled {
		t.Fatalf("resubmitted original must return old receipt: %v %v", r, err)
	}
	// 撤销不存在的单 / 被拒的单。
	if _, err := s.Cancel("ghost"); err != ErrNotFound {
		t.Fatalf("cancel unknown: %v", err)
	}
	if _, err := s.Apply("rej", []Position{pos("A", "p1", 15, 25)}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Cancel("rej"); err != ErrNotConfirmed {
		t.Fatalf("cancel rejected: %v", err)
	}
}

// 要求4: 结果未明的原单可重复确认且不会多占。
func TestIdempotentApplyNoDoubleBook(t *testing.T) {
	s := openTemp(t, nil)
	r1, err := s.Apply("req-x", []Position{pos("A", "p1", 0, 100), pos("A", "p2", 0, 100)})
	if err != nil || r1.Status != StatusConfirmed {
		t.Fatalf("first apply: %v %v", r1, err)
	}
	// 模拟客户端没收到回执后的重送。
	r2, err := s.Apply("req-x", []Position{pos("A", "p1", 0, 100), pos("A", "p2", 0, 100)})
	if err != nil {
		t.Fatal(err)
	}
	if r2.Seq != r1.Seq || r2.Status != StatusConfirmed {
		t.Fatalf("retry must return the original receipt: %+v vs %+v", r2, r1)
	}
	sn := s.Snapshot()
	defer sn.Close()
	bs, _, _ := sn.ListBookings("A", "", 100)
	if len(bs) != 2 {
		t.Fatalf("retry double-booked: %d bookings", len(bs))
	}
}

// 要求3: 拿着上一班的查阅版本翻到最后一页, 内容不跟现班混起来。
func TestSnapshotStableToLastPage(t *testing.T) {
	s := openTemp(t, nil)
	// 上一班: 10 张单。
	for i := 0; i < 10; i++ {
		if _, err := s.Apply(fmt.Sprintf("shift1-%d", i),
			[]Position{pos("A", fmt.Sprintf("p%d", i), 0, 50)}); err != nil {
			t.Fatal(err)
		}
	}
	sn := s.Snapshot() // 上一班留下的查阅版本
	defer sn.Close()

	// 现班: 换场, 撤掉一半旧单, 新占一批。
	for i := 0; i < 5; i++ {
		if _, err := s.Cancel(fmt.Sprintf("shift1-%d", i)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 8; i++ {
		if _, err := s.Apply(fmt.Sprintf("shift2-%d", i),
			[]Position{pos("A", fmt.Sprintf("p%d", i), 60, 90)}); err != nil {
			t.Fatal(err)
		}
	}

	// 旧版本翻页(每页 3 条)翻到最后一页, 必须恰好看到上一班的 10 张单。
	var got []Booking
	cursor := ""
	for {
		page, next, err := sn.ListBookings("A", cursor, 3)
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, page...)
		if next == "" {
			break
		}
		cursor = next
	}
	if len(got) != 10 {
		t.Fatalf("stale snapshot must see exactly the 10 old bookings, got %d", len(got))
	}
	for _, b := range got {
		if b.ReqID < "shift1-" || b.ReqID > "shift1-9" {
			t.Fatalf("stale snapshot leaked current-shift booking: %+v", b)
		}
	}
	// 旧版本里查回执: 被撤的单在旧版本里仍是 confirmed。
	r, err := sn.Query("shift1-0")
	if err != nil || r == nil || r.Status != StatusConfirmed {
		t.Fatalf("stale snapshot receipt: %+v %v", r, err)
	}
	// 现查同一张单: cancelled。
	r2, err := s.Query("shift1-0")
	if err != nil || r2 == nil || r2.Status != StatusCancelled {
		t.Fatalf("current receipt: %+v %v", r2, err)
	}
	// 现班的快照看到的就是现班的世界。
	sn2 := s.Snapshot()
	defer sn2.Close()
	var cur []Booking
	cursor = ""
	for {
		page, next, err := sn2.ListBookings("A", cursor, 4)
		if err != nil {
			t.Fatal(err)
		}
		cur = append(cur, page...)
		if next == "" {
			break
		}
		cursor = next
	}
	if len(cur) != 13 { // 5 张没撤的旧单 + 8 张新单
		t.Fatalf("current snapshot must see 13 bookings, got %d", len(cur))
	}
}

// 顺序一致性: 并发申请+撤销混合, 最终占用必须等于"按 seq 顺序重放回执"的结果。
func TestLinearizabilityAgainstReceiptOrder(t *testing.T) {
	s := openTemp(t, nil)
	var wg sync.WaitGroup
	var mu sync.Mutex
	var all []*Receipt
	for w := 0; w < 8; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			rnd := rand.New(rand.NewSource(int64(w) + 1))
			for i := 0; i < 50; i++ {
				id := fmt.Sprintf("w%d-%d", w, i)
				p := fmt.Sprintf("p%d", rnd.Intn(6))
				start := int64(rnd.Intn(8)) * 10
				r, err := s.Apply(id, []Position{pos("A", p, start, start+20)})
				if err != nil {
					t.Errorf("apply: %v", err)
					return
				}
				mu.Lock()
				all = append(all, r)
				mu.Unlock()
				if r.Status == StatusConfirmed && rnd.Intn(3) == 0 {
					if cr, err := s.Cancel(id); err == nil {
						mu.Lock()
						all = append(all, cr)
						mu.Unlock()
					}
				}
			}
		}(w)
	}
	wg.Wait()

	// 按 seq 重放所有回执, 算出理论最终占用。
	sort.Slice(all, func(i, j int) bool { return all[i].Seq < all[j].Seq })
	type bk struct {
		key        string
		start, end int64
		reqID      string
	}
	live := map[bk]bool{}
	for _, r := range all {
		switch r.Status {
		case StatusConfirmed:
			for _, p := range r.Positions {
				live[bk{posKey(p.Zone, p.Point), p.Start, p.End, r.ReqID}] = true
			}
		case StatusCancelled:
			for _, p := range r.Positions {
				delete(live, bk{posKey(p.Zone, p.Point), p.Start, p.End, r.ReqID})
			}
		}
	}
	sn := s.Snapshot()
	defer sn.Close()
	bs, _, err := sn.ListBookings("", "", 10000)
	if err != nil {
		t.Fatal(err)
	}
	if len(bs) != len(live) {
		t.Fatalf("final occupancy %d != replayed receipts %d", len(bs), len(live))
	}
	for _, b := range bs {
		if !live[bk{posKey(b.Zone, b.Point), b.Start, b.End, b.ReqID}] {
			t.Fatalf("booking %+v not explained by receipt order", b)
		}
	}
}
