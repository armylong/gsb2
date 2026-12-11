package transitstore

import (
	"fmt"
)

// opKind 标识单条改动的种类。
type opKind uint8

const (
	opUpsert opKind = iota + 1
	opDelete
)

type change struct {
	kind  opKind
	value []byte // upsert 时为编码后的领域对象；delete 时为空
}

// ChangeSet 是一次发布中对多条线路、站点和连接的混合改动。
// 同一对象在一个改动集中只能出现一次，否则视为非法。
type ChangeSet struct {
	ops map[string]change
}

// NewChangeSet 创建空改动集。
func NewChangeSet() *ChangeSet {
	return &ChangeSet{ops: make(map[string]change)}
}

func (cs *ChangeSet) add(key string, c change) error {
	if _, ok := cs.ops[key]; ok {
		return fmt.Errorf("%w: duplicate change for key %q", ErrInvalidChange, key)
	}
	cs.ops[key] = c
	return nil
}

// UpsertStop 新增或改名一个站点。
func (cs *ChangeSet) UpsertStop(s Stop) error {
	if s.ID == "" {
		return fmt.Errorf("%w: stop id is empty", ErrInvalidChange)
	}
	return cs.add(stopKey(s.ID), change{kind: opUpsert, value: encodeStop(s)})
}

// RemoveStop 临时移走站点（逻辑删除）。
func (cs *ChangeSet) RemoveStop(id string) error {
	if id == "" {
		return fmt.Errorf("%w: stop id is empty", ErrInvalidChange)
	}
	return cs.add(stopKey(id), change{kind: opDelete})
}

// UpsertRoute 新增或调整一条线路（含站序）。
func (cs *ChangeSet) UpsertRoute(r Route) error {
	if r.ID == "" {
		return fmt.Errorf("%w: route id is empty", ErrInvalidChange)
	}
	if len(r.StopIDs) == 0 {
		return fmt.Errorf("%w: route %q has no stops", ErrInvalidChange, r.ID)
	}
	seen := make(map[string]struct{}, len(r.StopIDs))
	for _, sid := range r.StopIDs {
		if sid == "" {
			return fmt.Errorf("%w: route %q contains empty stop id", ErrInvalidChange, r.ID)
		}
		if _, dup := seen[sid]; dup {
			return fmt.Errorf("%w: route %q repeats stop %q", ErrInvalidChange, r.ID, sid)
		}
		seen[sid] = struct{}{}
	}
	return cs.add(routeKey(r.ID), change{kind: opUpsert, value: encodeRoute(r)})
}

// RemoveRoute 删除一条线路。
func (cs *ChangeSet) RemoveRoute(id string) error {
	if id == "" {
		return fmt.Errorf("%w: route id is empty", ErrInvalidChange)
	}
	return cs.add(routeKey(id), change{kind: opDelete})
}

// UpsertConnection 新增或调整一条站间连接。
func (cs *ChangeSet) UpsertConnection(c Connection) error {
	if c.ID == "" || c.FromID == "" || c.ToID == "" {
		return fmt.Errorf("%w: connection requires id and both endpoints", ErrInvalidChange)
	}
	return cs.add(connectionKey(c.ID), change{kind: opUpsert, value: encodeConnection(c)})
}

// RemoveConnection 删除一条站间连接。
func (cs *ChangeSet) RemoveConnection(id string) error {
	if id == "" {
		return fmt.Errorf("%w: connection id is empty", ErrInvalidChange)
	}
	return cs.add(connectionKey(id), change{kind: opDelete})
}

// Len 返回改动条数。
func (cs *ChangeSet) Len() int { return len(cs.ops) }

// keys 返回排序后的改动键，保证构建出的表条目顺序确定。
func (cs *ChangeSet) sortedKeys() []string {
	keys := make([]string, 0, len(cs.ops))
	for k := range cs.ops {
		keys = append(keys, k)
	}
	sortStrings(keys)
	return keys
}

func sortStrings(a []string) {
	// 小而确定的原地排序，避免在主文件里散落 import。
	for i := 1; i < len(a); i++ {
		for j := i; j > 0 && a[j-1] > a[j]; j-- {
			a[j-1], a[j] = a[j], a[j-1]
		}
	}
}
