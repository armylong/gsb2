package checklist

// memNode is one key in the memtable. Cells is the ascending-seq chain of all
// versions produced since the last flush for that key.
type memNode struct {
	key   string
	cells []Cell
	next  []*memNode // forward pointers, index 0 is the bottom level
}

// memTable is a deterministic skip list guarded externally by Store.viewMu
// (writers mutate under the write lock; readers iterate under the read lock).
type memTable struct {
	head   *memNode
	maxLvl int
	rng    uint64
	count  int // total cells across all nodes
}

const memMaxLevel = 16

func newMemTable() *memTable {
	h := &memNode{next: make([]*memNode, memMaxLevel)}
	return &memTable{head: h, maxLvl: memMaxLevel, rng: 0x123456789abcdef0}
}

// xorshift64 for level randomization.
func (m *memTable) rand() uint64 {
	x := m.rng
	x ^= x << 13
	x ^= x >> 7
	x ^= x << 17
	m.rng = x
	return x
}

// randomLevel returns a geometrically distributed skip-list height.
func (m *memTable) randomLevel() int {
	lvl := 1
	for lvl < m.maxLvl && m.rand()&1 == 1 {
		lvl++
	}
	return lvl
}

// put appends a cell to the key's chain, creating the node if needed. The
// caller guarantees cells for one key arrive in commit order.
func (m *memTable) put(c Cell) {
	// Fast path: the bottom-level predecessor search also finds the node.
	var update [memMaxLevel]*memNode
	cur := m.head
	for lvl := m.maxLvl - 1; lvl >= 0; lvl-- {
		for cur.next[lvl] != nil && cur.next[lvl].key < c.Key {
			cur = cur.next[lvl]
		}
		update[lvl] = cur
	}
	nxt := update[0].next[0]
	if nxt != nil && nxt.key == c.Key {
		nxt.cells = append(nxt.cells, c)
		m.count++
		return
	}
	lvl := m.randomLevel()
	node := &memNode{key: c.Key, cells: []Cell{c}, next: make([]*memNode, lvl)}
	for i := 0; i < lvl; i++ {
		node.next[i] = update[i].next[i]
		update[i].next[i] = node
	}
	m.count++
}

// memSource is a sorted cell source over the memtable, flattening per-key
// chains in (key, seq) order.
type memSource struct {
	m    *memTable
	node *memNode
	ci   int
	cur  Cell
	has  bool
}

func (m *memTable) source() *memSource { return &memSource{m: m} }

func (it *memSource) seekGE(key string) error {
	m := it.m
	cur := m.head
	for lvl := m.maxLvl - 1; lvl >= 0; lvl-- {
		for cur.next[lvl] != nil && cur.next[lvl].key < key {
			cur = cur.next[lvl]
		}
	}
	it.node = cur.next[0]
	it.ci = 0
	it.has = false
	return nil
}

func (it *memSource) next() (Cell, bool, error) {
	for it.node != nil {
		if it.ci < len(it.node.cells) {
			c := it.node.cells[it.ci]
			it.ci++
			return c, true, nil
		}
		it.node = it.node.next[0]
		it.ci = 0
	}
	return Cell{}, false, nil
}
