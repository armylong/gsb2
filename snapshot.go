package sjson

// snapshot.go 维护“当前已解析部分”的结构化快照树。
//
// 设计要点：
//   - 解析过程中增量挂载节点，任意时刻都可序列化为合法 JSON；
//   - 尚未闭合的字符串按已解码内容输出（始终是合法 JSON 字符串）；
//   - 未完成的数字 / 字面量 / 悬空对象键不会挂载，因此快照永远合法；
//   - 未闭合的对象 / 数组输出已完成的成员；
//   - 保留规模受预算、单串长度、单数组条数三重上限约束，保证内存有界。

import (
	"strconv"
)

type nodeKind int

const (
	nObject nodeKind = iota
	nArray
	nString
	nNumber
	nBool
	nNull
)

const nodeOverhead = 16 // 每个节点的近似记账开销（字节）

type snapNode struct {
	kind nodeKind

	// 对象成员（保持插入顺序）
	objKeys []string
	objVals []*snapNode

	// 数组元素
	arr []*snapNode

	// 字符串：已解码的 UTF-8 字节；complete 区分是否已遇到闭合引号
	strBuf     []byte
	strDone    bool
	strDropped bool // 超过单串长度上限后的增量直接丢弃

	// 数字 / true / false / null 的原始词法字节（语法已由解析器保证合法）
	raw []byte

	cost int // 该节点记账的近似字节数
}

type snapTree struct {
	root  *snapNode
	stack []*snapNode // 与解析器容器帧对齐；nil 表示该子树因预算被抑制

	budget       int64 // 保留字节总预算（含节点开销），<=0 表示不限
	used         int64
	maxString    int // 单个字符串保留长度上限，<=0 表示不限
	maxArrayElem int // 单个数组保留元素条数上限，<=0 表示不限
	truncated    bool
	depth        int
}

func newSnapTree(cfg *Config) *snapTree {
	return &snapTree{
		budget:       cfg.SnapshotBudget,
		maxString:    cfg.MaxStringSnapshot,
		maxArrayElem: cfg.MaxArrayElements,
	}
}

func (t *snapTree) reset() {
	t.root = nil
	t.stack = t.stack[:0]
	t.used = 0
	t.truncated = false
	t.depth = 0
}

// top 返回当前容器帧对应的节点，nil 表示处于被抑制的子树中。
func (t *snapTree) top() *snapNode {
	if len(t.stack) == 0 {
		return nil
	}
	return t.stack[len(t.stack)-1]
}

// attach 把新节点挂载到父容器；因预算 / 条数限制被丢弃时返回 nil。
func (t *snapTree) attach(n *snapNode, key string) *snapNode {
	if n == nil {
		return nil
	}
	parent := t.top()
	if t.root == nil {
		if len(t.stack) != 0 {
			return nil // 理论上不会发生
		}
		t.root = n
		t.charge(n)
		return n
	}
	if parent == nil {
		// 父容器已被抑制，子树整体不保留（解析照常进行）。
		return nil
	}
	switch parent.kind {
	case nObject:
		parent.objKeys = append(parent.objKeys, key)
		parent.objVals = append(parent.objVals, n)
	case nArray:
		if t.maxArrayElem > 0 && len(parent.arr) >= t.maxArrayElem {
			t.truncated = true
			return nil
		}
		parent.arr = append(parent.arr, n)
	}
	t.charge(n)
	return n
}

func (t *snapTree) charge(n *snapNode) {
	n.cost = nodeOverhead
	t.used += nodeOverhead
}

// overBudget 判断新增 extra 字节后是否超出总预算。
func (t *snapTree) overBudget(extra int) bool {
	return t.budget > 0 && t.used+int64(extra) > t.budget
}

func (t *snapTree) openObject(key string) *snapNode {
	t.depth++
	n := &snapNode{kind: nObject}
	got := t.attach(n, key)
	t.stack = append(t.stack, got) // 即使为 nil 也要压栈以保持对齐
	return got
}

func (t *snapTree) openArray(key string) *snapNode {
	t.depth++
	n := &snapNode{kind: nArray}
	got := t.attach(n, key)
	t.stack = append(t.stack, got)
	return got
}

func (t *snapTree) closeContainer() {
	if len(t.stack) > 0 {
		t.stack = t.stack[:len(t.stack)-1]
	}
}

func (t *snapTree) addScalar(kind nodeKind, raw []byte, key string) {
	if t.top() == nil && t.root != nil {
		return // 被抑制子树
	}
	n := &snapNode{kind: kind, raw: append([]byte(nil), raw...)}
	if t.overBudget(len(raw)) {
		t.truncated = true
		return
	}
	t.attach(n, key)
	t.used += int64(len(raw))
}

// beginString 挂载一个（可能尚未闭合的）字符串节点，返回节点供增量写入；
// 被丢弃时返回 nil。
func (t *snapTree) beginString(key string) *snapNode {
	n := &snapNode{kind: nString}
	got := t.attach(n, key)
	return got
}

// appendStringDelta 向字符串节点追加已解码增量，遵循单串长度上限与总预算。
// 任何上限触发都只截断当前增量并标记 dropped，绝不越界、不污染后续解析。
func (t *snapTree) appendStringDelta(n *snapNode, b []byte) {
	if n == nil || n.strDropped {
		return
	}
	take := len(b)
	if t.maxString > 0 {
		if room := t.maxString - len(n.strBuf); room <= 0 {
			n.strDropped = true
			t.truncated = true
			return
		} else if take > room {
			take = room
		}
	}
	if t.budget > 0 {
		if avail := int(t.budget - t.used); avail <= 0 {
			n.strDropped = true
			t.truncated = true
			return
		} else if take > avail {
			take = avail
		}
	}
	if take < len(b) {
		n.strDropped = true
		t.truncated = true
	}
	if take <= 0 {
		return
	}
	n.strBuf = append(n.strBuf, b[:take]...)
	t.used += int64(take)
}

func (t *snapTree) endString(n *snapNode) {
	if n != nil {
		n.strDone = true
	}
}

// Snapshot 是某一时刻的部分结果视图。
type Snapshot struct {
	// JSON 为合法的 JSON 字节（空流时为 "null"），可直接反序列化。
	JSON []byte
	// Complete 表示整个流是否已完整闭合（顶层值结束且无多余内容）。
	Complete bool
	// Truncated 表示快照是否因保留上限丢弃过内容。
	Truncated bool
	// Depth 是当前容器嵌套深度。
	Depth int
	// BytesRetained 是快照树近似占用的字节数。
	BytesRetained int64
}

// snapshot 序列化当前树。结果保证是合法 JSON。
func (t *snapTree) snapshot(complete bool) Snapshot {
	var buf []byte
	if t.root == nil {
		buf = []byte("null")
	} else {
		buf = make([]byte, 0, 256)
		buf = t.encode(buf)
	}
	return Snapshot{
		JSON:          buf,
		Complete:      complete,
		Truncated:     t.truncated,
		Depth:         t.depth,
		BytesRetained: t.used,
	}
}

// encode 使用显式栈做迭代式序列化，避免深层嵌套导致 goroutine 栈膨胀。
func (t *snapTree) encode(out []byte) []byte {
	type frame struct {
		n    *snapNode
		idx  int
		lead bool // 下一个成员前是否需要逗号
	}
	st := make([]frame, 0, t.depth+1)
	st = append(st, frame{n: t.root})
	for len(st) > 0 {
		f := &st[len(st)-1]
		n := f.n
		switch n.kind {
		case nObject:
			if f.idx == 0 {
				out = append(out, '{')
			}
			if f.idx < len(n.objVals) {
				if f.lead {
					out = append(out, ',')
				}
				out = strconv.AppendQuote(out, n.objKeys[f.idx])
				out = append(out, ':')
				child := n.objVals[f.idx]
				f.idx++
				f.lead = true
				st = append(st, frame{n: child})
				continue
			}
			out = append(out, '}')
			st = st[:len(st)-1]
		case nArray:
			if f.idx == 0 {
				out = append(out, '[')
			}
			if f.idx < len(n.arr) {
				if f.lead {
					out = append(out, ',')
				}
				child := n.arr[f.idx]
				f.idx++
				f.lead = true
				st = append(st, frame{n: child})
				continue
			}
			out = append(out, ']')
			st = st[:len(st)-1]
		case nString:
			// strBuf 始终是合法 UTF-8（无效代理对已替换为 U+FFFD）。
			out = strconv.AppendQuote(out, string(n.strBuf))
			st = st[:len(st)-1]
		case nNumber:
			out = append(out, n.raw...)
			st = st[:len(st)-1]
		case nBool, nNull:
			out = append(out, n.raw...)
			st = st[:len(st)-1]
		}
	}
	return out
}
