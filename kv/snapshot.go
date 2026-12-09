package kv

import (
	"container/heap"
	"sync"
)

// snapTracker 记录所有活跃事务持有的快照序号，维护其中的最小值——
// 也就是 GC/压缩水位：任何 seq <= watermark 之外仍可能被读到的版本都不能回收。
//
// 语义上，一个以 snapSeq=s 开始的事务能看到所有 seq <= s 的已提交版本，
// 因此水位取 min(s)，版本回收只清理“水位版本之前”的更老版本（见 mvcc.gc）。
type snapTracker struct {
	mu   sync.Mutex
	seqs map[uint64]int // seq -> 持有的事务数（同序号事务可能很多）
	heap minUint64Heap
}

func newSnapTracker() *snapTracker {
	return &snapTracker{seqs: make(map[uint64]int)}
}

func (t *snapTracker) acquire(seq uint64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.seqs[seq] == 0 {
		heap.Push(&t.heap, seq)
	}
	t.seqs[seq]++
}

func (t *snapTracker) release(seq uint64) {
	t.mu.Lock()
	defer t.mu.Unlock()
	n := t.seqs[seq]
	if n <= 1 {
		delete(t.seqs, seq)
		// 懒删除：堆顶在 watermark() 时统一清理已不存在的序号。
	} else {
		t.seqs[seq] = n - 1
	}
}

// watermark 返回当前最小活跃快照序号；无活跃事务时返回 maxUint64，
// 调用方据此可以回收除最新版本外的全部历史。
func (t *snapTracker) watermark() uint64 {
	t.mu.Lock()
	defer t.mu.Unlock()
	for t.heap.Len() > 0 {
		top := t.heap[0]
		if _, ok := t.seqs[top]; ok {
			return top
		}
		heap.Pop(&t.heap)
	}
	return ^uint64(0)
}

func (t *snapTracker) activeCount() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	n := 0
	for _, c := range t.seqs {
		n += c
	}
	return n
}

// minUint64Heap 实现 heap.Interface。
type minUint64Heap []uint64

func (h minUint64Heap) Len() int           { return len(h) }
func (h minUint64Heap) Less(i, j int) bool { return h[i] < h[j] }
func (h minUint64Heap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *minUint64Heap) Push(x any)        { *h = append(*h, x.(uint64)) }
func (h *minUint64Heap) Pop() any {
	old := *h
	n := len(old)
	v := old[n-1]
	*h = old[:n-1]
	return v
}
