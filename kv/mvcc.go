package kv

import (
	"hash/fnv"
	"sort"
	"sync"
)

// numShards 固定 256 个分片，键的 FNV 哈希决定归属。
// 分片只承担锁竞争分散，不参与持久化。
const numShards = 256

// version 是某个键的一个历史版本，按 seq 从大到小串成链表（头最新）。
type version struct {
	seq uint64
	// del=true 表示墓碑；否则 val 为该版本的值。
	val []byte
	del bool
}

// entry 是一个键的完整版本链。
type entry struct {
	key      string
	versions []version // 头（下标 0）最新
}

type shard struct {
	mu sync.RWMutex
	// key 用 string 存储：Go 的 map 键不可变，且 string 头比 []byte 更适合做 map key。
	m map[string]*entry
}

// mvcc 是全内存的分片版本索引。崩溃后由 WAL/快照重放重建。
type mvcc struct {
	shards [numShards]*shard
}

func newMVCC() *mvcc {
	m := &mvcc{}
	for i := range m.shards {
		m.shards[i] = &shard{m: make(map[string]*entry)}
	}
	return m
}

func shardIndex(key []byte) uint32 {
	h := fnv.New32a()
	h.Write(key)
	return h.Sum32() % numShards
}

// get 返回快照序号 snapSeq 下键的值。
// 返回 (value, found, ok)：
//   - ok=false 表示该快照下键不存在（含已删除）；
//   - found=true 且 value=nil 表示存在但为墓碑，对外同样表现为不存在，
//     由调用方统一处理，这里直接把墓碑折叠为 ok=false。
func (m *mvcc) get(key []byte, snapSeq uint64) ([]byte, bool) {
	s := m.shards[shardIndex(key)]
	s.mu.RLock()
	e := s.m[string(key)]
	if e == nil {
		s.mu.RUnlock()
		return nil, false
	}
	// 版本链头最新，找到第一个 seq <= snapSeq 的版本。
	for i := range e.versions {
		v := &e.versions[i]
		if v.seq <= snapSeq {
			s.mu.RUnlock()
			if v.del {
				return nil, false
			}
			return v.val, true
		}
	}
	s.mu.RUnlock()
	return nil, false
}

// headSeq 返回键当前最新版本的 seq；键不存在返回 0。
// 用于提交时的首提交者胜冲突检测。
func (m *mvcc) headSeq(key []byte) uint64 {
	s := m.shards[shardIndex(key)]
	s.mu.RLock()
	defer s.mu.RUnlock()
	e := s.m[string(key)]
	if e == nil || len(e.versions) == 0 {
		return 0
	}
	return e.versions[0].seq
}

// visibleHeadSeq 返回 snapSeq 快照下键的可见版本序号；快照下不存在（含墓碑之前
// 从未有过版本）返回 0。注意墓碑同样占一个序号，用于冲突检测。
func (m *mvcc) visibleHeadSeq(key []byte, snapSeq uint64) uint64 {
	s := m.shards[shardIndex(key)]
	s.mu.RLock()
	defer s.mu.RUnlock()
	e := s.m[string(key)]
	if e == nil {
		return 0
	}
	for i := range e.versions {
		v := &e.versions[i]
		if v.seq <= snapSeq {
			return v.seq
		}
	}
	return 0
}

// apply 把一个已提交变更写入版本链头部。val 所有权转移给索引，调用方不再修改。
// 同一提交序号对同一键的多次写（一个事务内重复 Put/Delete）合并为头节点，
// 后写覆盖先写，保证版本链上每个 seq 对每个键只出现一次。
func (m *mvcc) apply(key, val []byte, seq uint64, del bool) {
	s := m.shards[shardIndex(key)]
	s.mu.Lock()
	defer s.mu.Unlock()
	k := string(key)
	e := s.m[k]
	if e == nil {
		e = &entry{key: k}
		s.m[k] = e
	}
	if len(e.versions) > 0 && e.versions[0].seq == seq {
		// 同事务同键的连续写：覆盖头节点即可，不产生额外版本。
		e.versions[0] = version{seq: seq, val: val, del: del}
		return
	}
	e.versions = append([]version{{seq: seq, val: val, del: del}}, e.versions...)
}

// applyReplay 供崩溃恢复使用：按 seq 插入到版本链的正确位置（保持头最新），
// 同序号同键的重复记录直接替换，保证重放幂等。
func (m *mvcc) applyReplay(key, val []byte, seq uint64, del bool) {
	s := m.shards[shardIndex(key)]
	s.mu.Lock()
	defer s.mu.Unlock()
	k := string(key)
	e := s.m[k]
	if e == nil {
		e = &entry{key: k}
		s.m[k] = e
	}
	for i := range e.versions {
		if e.versions[i].seq == seq {
			e.versions[i] = version{seq: seq, val: val, del: del}
			return
		}
		if e.versions[i].seq < seq {
			e.versions = append(e.versions, version{})
			copy(e.versions[i+1:], e.versions[i:])
			e.versions[i] = version{seq: seq, val: val, del: del}
			return
		}
	}
	e.versions = append(e.versions, version{seq: seq, val: val, del: del})
}

// gcResult 汇总一次内存 GC 的回收量，用于 Stats。
type gcResult struct {
	versionsRemoved int
	keysRemoved     int
}

// gc 按快照水位 watermark 回收所有分片里的过期版本。
//
// 保留规则：版本链头最新，依次向后；保留所有 seq > watermark 的版本，
// 并额外保留最后一个 seq <= watermark 的版本（它是水位时刻的可见版本），
// 再旧的版本没有任何活跃快照可能读到，全部回收。
// 当链上只剩墓碑且墓碑本身也已低于水位时，整个键删除。
func (m *mvcc) gc(watermark uint64) gcResult {
	var res gcResult
	for si := range m.shards {
		s := m.shards[si]
		s.mu.Lock()
		for k, e := range s.m {
			keep := 0
			for keep < len(e.versions) && e.versions[keep].seq > watermark {
				keep++
			}
			// keep 指向第一个 seq <= watermark 的版本（若存在），它要保留。
			if keep < len(e.versions) {
				keep++
			}
			removed := len(e.versions) - keep
			if removed > 0 {
				// 原地缩容，保留头部 keep 个版本。
				e.versions = e.versions[:keep]
				res.versionsRemoved += removed
			}
			if len(e.versions) == 1 && e.versions[0].del && e.versions[0].seq <= watermark {
				delete(s.m, k)
				res.keysRemoved++
			}
		}
		s.mu.Unlock()
	}
	return res
}

// capturedEntry 是快照压缩时导出的一条记录。
type capturedEntry struct {
	key []byte
	version
}

// captureSnapshot 逐分片导出当前所有存活版本，回调在持有分片读锁期间执行。
// 回调中不得再次访问索引。导出的字节切片会被复制，调用方可异步写盘。
func (m *mvcc) captureSnapshot(fn func(capturedEntry)) {
	for si := range m.shards {
		s := m.shards[si]
		s.mu.RLock()
		keys := make([]string, 0, len(s.m))
		for k := range s.m {
			keys = append(keys, k)
		}
		sort.Strings(keys) // 确定性顺序，便于测试与排障
		for _, k := range keys {
			e := s.m[k]
			for i := range e.versions {
				v := e.versions[i]
				cp := capturedEntry{key: []byte(k), version: v}
				if !v.del {
					cp.val = append([]byte(nil), v.val...)
				}
				fn(cp)
			}
		}
		s.mu.RUnlock()
	}
}

// forEach 在 snapSeq 快照下遍历全部可见键。fn 返回 error 会提前终止并向上返回。
// 为保证快照一致性，分片逐个加读锁；本地事务覆盖由调用方处理。
func (m *mvcc) forEach(snapSeq uint64, fn func(key, val []byte) error) error {
	for si := range m.shards {
		s := m.shards[si]
		s.mu.RLock()
		keys := make([]string, 0, len(s.m))
		for k := range s.m {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		var walkErr error
		for _, k := range keys {
			e := s.m[k]
			for i := range e.versions {
				v := &e.versions[i]
				if v.seq <= snapSeq {
					if !v.del {
						walkErr = fn([]byte(k), v.val)
					}
					break
				}
			}
			if walkErr != nil {
				break
			}
		}
		s.mu.RUnlock()
		if walkErr != nil {
			return walkErr
		}
	}
	return nil
}

func (m *mvcc) keyCount() int {
	n := 0
	for si := range m.shards {
		s := m.shards[si]
		s.mu.RLock()
		n += len(s.m)
		s.mu.RUnlock()
	}
	return n
}
