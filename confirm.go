package milllog

import (
	"sort"
)

// GroupStatus 是一个班组的确认状态快照。
type GroupStatus struct {
	Name      string
	Watermark uint64 // 连续阅览到的位置
	Pending   int    // 已确认但尚未连续的缺口数量
}

// RegisterGroup 注册一个班组。注册是持久化的：即使该班组离线，
// 它确认过的位置之前的数据也不会被压缩删除。重复注册幂等。
func (l *Log) RegisterGroup(name string) error {
	if name == "" {
		return ErrEmptyGroup
	}
	l.lock.Lock()
	defer l.lock.Unlock()
	if l.closed {
		return ErrClosed
	}
	if st, ok := l.groups.groups[name]; ok && st.registered {
		return nil
	}
	return l.groups.appendEvent(kindRegister, name, 0, l.crashHookGroup)
}

// Confirm 记录班组 name 已经阅览到 seq。
//
// 语义（对应需求第 2 条）：
//   - seq 必须已经完整交付（seq <= DurableHigh），否则 ErrNotDelivered——
//     确认位置不允许跨过没交付的记录；
//   - 班组内部的连续高水位只能按 1、2、3… 推进；先确认了更大的号，
//     中间缺的号会停留在 pending，水位不动，等缺口补齐才连续前进；
//   - 重复确认、回退确认幂等忽略。
func (l *Log) Confirm(name string, seq uint64) error {
	if name == "" {
		return ErrEmptyGroup
	}
	if seq == 0 {
		return ErrInvalidSequence
	}
	l.lock.Lock()
	defer l.lock.Unlock()
	if l.closed {
		return ErrClosed
	}
	st, ok := l.groups.groups[name]
	if !ok || !st.registered {
		return ErrEmptyGroup
	}
	if seq >= l.nextSeq {
		// 还没交付的位置不能确认。
		return ErrNotDelivered
	}
	if seq <= st.watermark {
		return nil // 幂等：已在连续水位之内
	}
	if st.pending[seq] {
		return nil // 幂等：该缺口已确认过，等前面补齐即可
	}
	if seq > st.watermark+1 {
		// 非连续确认：进缺口集合，并施加有界保护。
		if len(st.pending) >= l.groups.pendingCap {
			return ErrTooManyPending
		}
	}
	return l.groups.appendEvent(kindConfirm, name, seq, l.crashHookGroup)
}

// Watermark 返回班组的连续确认高水位（未注册或从未确认返回 0）。
func (l *Log) Watermark(name string) (uint64, error) {
	if name == "" {
		return 0, ErrEmptyGroup
	}
	l.lock.RLock()
	defer l.lock.RUnlock()
	if l.closed {
		return 0, ErrClosed
	}
	st, ok := l.groups.groups[name]
	if !ok || !st.registered {
		return 0, ErrEmptyGroup
	}
	return st.watermark, nil
}

// Pending 返回班组尚未连续的已确认缺口（主要用于测试/可观测）。
func (l *Log) Pending(name string) ([]uint64, error) {
	if name == "" {
		return nil, ErrEmptyGroup
	}
	l.lock.RLock()
	defer l.lock.RUnlock()
	if l.closed {
		return nil, ErrClosed
	}
	st, ok := l.groups.groups[name]
	if !ok || !st.registered {
		return nil, ErrEmptyGroup
	}
	out := make([]uint64, 0, len(st.pending))
	for s := range st.pending {
		out = append(out, s)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out, nil
}

// Groups 返回全部注册班组的状态。
func (l *Log) Groups() ([]GroupStatus, error) {
	l.lock.RLock()
	defer l.lock.RUnlock()
	if l.closed {
		return nil, ErrClosed
	}
	names := make([]string, 0, len(l.groups.groups))
	for name, st := range l.groups.groups {
		if st.registered {
			names = append(names, name)
		}
	}
	sort.Strings(names)
	out := make([]GroupStatus, 0, len(names))
	for _, name := range names {
		st := l.groups.groups[name]
		out = append(out, GroupStatus{
			Name:      name,
			Watermark: st.watermark,
			Pending:   len(st.pending),
		})
	}
	return out, nil
}

// DeleteGroup 删除一个班组（例如班组撤销）。删除后它的确认位置不再
// 阻止压缩。该操作同样持久化到事件流。
func (l *Log) DeleteGroup(name string) error {
	if name == "" {
		return ErrEmptyGroup
	}
	l.lock.Lock()
	defer l.lock.Unlock()
	if l.closed {
		return ErrClosed
	}
	st, ok := l.groups.groups[name]
	if !ok || !st.registered {
		return nil
	}
	if err := l.groups.appendEvent(kindDelete, name, 0, l.crashHookGroup); err != nil {
		return err
	}
	// appendEvent 已通过 apply 从 map 中移除；顺手压一次快照，
	// 让后续重放不必长期携带删除事件。
	return l.groups.compact()
}
