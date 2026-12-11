package handoff

// 内存中的权威状态。快照 + WAL 是这份状态的日志；恢复时按记录重新应用，
// 得到与崩溃前已确认写入一致的状态。
//
// 不变量：
//   - 采集项在每个工位内 seq 单调递增，只追加；
//   - trim 是已清理前缀的下界，仍可消费的项 seq >= trim；
//   - 每工位同一时刻至多一个当前领取人（epoch + currentReader），epoch 只在
//     成功交接时前进；
//   - 旧读者（epoch 落后）仍可读，但其确认永久失效、不推进当前进度；
//   - 进度单调前进，任何确认都不会让它回退；
//   - readerID 一旦回收（tombstone），永不复用。

type itemRef struct {
	seq uint64
	off uint32
	n   uint32
}

type readerState struct {
	id       uint64
	station  string
	epoch    uint64
	progress uint64
	owner    string
	key      string
}

type stationState struct {
	name string

	epoch         uint64
	owner         string
	currentReader uint64 // 0 表示尚未领取

	nextSeq  uint64
	progress uint64
	trim     uint64

	items []itemRef // 逻辑存活区间 [head, len)
	head  int
	arena []byte // 采集项字节池，item.off 为绝对偏移

	readers map[uint64]*readerState // 未释放读者（含旧代）
	keys    map[string]uint64       // 当前代幂等键 -> readerID
}

type state struct {
	nextReaderID uint64
	stations     map[string]*stationState
}

func newState() *state {
	return &state{nextReaderID: 1, stations: make(map[string]*stationState)}
}

func (s *state) createStation(name string) (*stationState, bool) {
	if st, ok := s.stations[name]; ok {
		return st, false
	}
	st := &stationState{
		name:    name,
		readers: make(map[uint64]*readerState),
		keys:    make(map[string]uint64),
	}
	s.stations[name] = st
	return st, true
}

func (st *stationState) live() []itemRef { return st.items[st.head:] }

func (st *stationState) addItem(seq uint64, data []byte) {
	off := uint32(len(st.arena))
	st.arena = append(st.arena, data...)
	st.items = append(st.items, itemRef{seq: seq, off: off, n: uint32(len(data))})
	if seq >= st.nextSeq {
		st.nextSeq = seq + 1
	}
}

// lastItemSeq 返回最后一条已装载项的序号；无项时 ok=false。
func (st *stationState) lastItemSeq() (uint64, bool) {
	if len(st.items) == 0 {
		return 0, false
	}
	return st.items[len(st.items)-1].seq, true
}

// appendParsed 从日志装载一条采集项，按 seq 去重并保证单调：
//   - 低于清理水位（已删除）的项丢弃；
//   - 不大于最后一条已装载项的项视为重复，丢弃（重放/快照交叠时幂等）；
//   - 否则追加，并推进 nextSeq。
//
// 与 addItem 的区别：不依赖 nextSeq 做去重，因此快照中 genesis 的 nextSeq
// 已前置于项列表时也能正确装载历史项。
func (st *stationState) appendParsed(seq uint64, data []byte) bool {
	if seq < st.trim {
		return false
	}
	if last, ok := st.lastItemSeq(); ok && seq <= last {
		return false
	}
	st.addItem(seq, data)
	return true
}

func (st *stationState) data(it itemRef) []byte { return st.arena[it.off : int(it.off)+int(it.n)] }

// trimTo 移除 seq < through 的项，返回移除条数。
func (st *stationState) trimTo(through uint64) int {
	if through > st.nextSeq {
		through = st.nextSeq
	}
	if through <= st.trim {
		return 0
	}
	st.trim = through
	removed := 0
	for st.head < len(st.items) && st.items[st.head].seq < through {
		st.head++
		removed++
	}
	return removed
}

// cleanupWatermark 返回可安全清理到的位置：所有未释放读者都已确认的前缀。
// 没有读者时取当前进度。未释放的旧读者同样参与，保证其可读范围不被删。
func (st *stationState) cleanupWatermark() uint64 {
	if len(st.readers) == 0 {
		return st.progress
	}
	wm := st.progress
	for _, rs := range st.readers {
		if rs.progress < wm {
			wm = rs.progress
		}
	}
	return wm
}

// compact 回收逻辑删除造成的浪费（items 前缀与 arena 字节前缀），返回估算释放
// 字节数。只在浪费显著时拷贝，避免高频清理退化为 O(n²)。
func (st *stationState) compact() int64 {
	var freed int64
	liveN := len(st.items) - st.head
	if liveN == 0 {
		freed = int64(len(st.arena)) + int64(len(st.items))*int64(itemRefSize)
		st.items = nil
		st.arena = nil
		st.head = 0
		return freed
	}
	if st.head >= 4096 && st.head >= liveN {
		newItems := make([]itemRef, liveN, liveN+liveN/2)
		copy(newItems, st.items[st.head:])
		freed += int64(st.head) * int64(itemRefSize)
		st.items = newItems
		st.head = 0
	}
	base := int(st.items[0].off)
	if base > len(st.arena)/2 && base > 1<<20 {
		newArena := make([]byte, len(st.arena)-base)
		copy(newArena, st.arena[base:])
		for i := range st.items {
			st.items[i].off -= uint32(base)
		}
		freed += int64(base)
		st.arena = newArena
	}
	if cap(st.arena) > len(st.arena)*2 && cap(st.arena) > 1<<20 {
		newArena := make([]byte, len(st.arena))
		copy(newArena, st.arena)
		freed += int64(cap(st.arena) - len(st.arena))
		st.arena = newArena
	}
	if cap(st.items) > len(st.items)*4 && cap(st.items) > 4096 {
		newItems := make([]itemRef, len(st.items))
		copy(newItems, st.items)
		freed += int64((cap(st.items) - len(st.items)) * itemRefSize)
		st.items = newItems
		st.head = 0
	}
	return freed
}

func (st *stationState) maybeCompact() int64 {
	liveN := len(st.items) - st.head
	// 全部项都已清理：直接归还 arena 与索引。
	if liveN == 0 && (st.head > 0 || cap(st.arena) > 0) {
		return st.compact()
	}
	// 已清理前缀与存活量相当（或全部清空）：重建索引并回收字节前缀。
	if st.head >= 4096 && st.head >= liveN {
		return st.compact()
	}
	// 只有容量浪费（原地 trim 后 append 造成）时才收缩。
	if st.head == 0 && cap(st.arena) > len(st.arena)*2 && cap(st.arena) > 1<<20 {
		return st.compact()
	}
	return 0
}

func (st *stationState) bytes() int64 {
	return int64(len(st.arena)) + int64(len(st.items))*int64(itemRefSize) + 128 + int64(96*len(st.readers))
}

func (s *state) bytes() int64 {
	total := int64(96)
	for _, st := range s.stations {
		total += st.bytes()
	}
	return total
}

const itemRefSize = 16
