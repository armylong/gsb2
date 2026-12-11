package engine

import (
	"context"
	"sync"
)

// weightedSem 是按“有效采样数”计量的有界窗口信号量。
// 它把已派发但尚未按顺序交付的记录的采样总量限制在 cap 附近，
// 防止一条超长记录在前、大量短记录先算完而在重排区堆积全部结果，
// 从而把进程峰值内存压在预算内。
type weightedSem struct {
	mu       sync.Mutex
	cond     *sync.Cond
	held     int64
	cap      int64
	canceled bool
}

func newWeightedSem(capSamples int64) *weightedSem {
	s := &weightedSem{cap: capSamples}
	s.cond = sync.NewCond(&s.mu)
	return s
}

// Cancel 唤醒所有在 Acquire 上等待的协程。context 取消本身不会
// Broadcast sync.Cond，因此在 Run 的错误收尾路径必须显式调用，
// 否则唯一的 Release 者（顺序交付协程）若已因 sink/执行错误退出，
// 读取协程会永久阻塞在窗口等待上。
func (s *weightedSem) Cancel() {
	s.mu.Lock()
	s.canceled = true
	s.cond.Broadcast()
	s.mu.Unlock()
}

// Acquire 申请 n 个采样的窗口额度。n>cap 的超长记录直接放行
// （否则会永久死锁），此时窗口可能临时超出，由调用方的单记录内存
// 上界兜底。ctx 取消或窗口被 Cancel 时立即返回错误。
func (s *weightedSem) Acquire(ctx context.Context, n int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for {
		if s.canceled {
			return context.Canceled
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		if n > s.cap || s.held+n <= s.cap {
			s.held += n
			return nil
		}
		s.cond.Wait()
	}
}

func (s *weightedSem) Release(n int64) {
	s.mu.Lock()
	s.held -= n
	if s.held < 0 {
		s.held = 0
	}
	s.cond.Broadcast()
	s.mu.Unlock()
}
