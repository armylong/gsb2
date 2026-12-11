package transitstore

import (
	"container/heap"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"

	"transitstore/internal/sst"
)

// View 是固定在某个修订版本上的只读视图。
//
// 视图不把任何表整体装入内存：点查走块缓存，扫描走多路合并迭代器，
// 因此打开任意保留版本的额外内存只与块缓存上限和页大小相关。
type View struct {
	db     *DB
	rev    uint64
	tables []*tableState
	closed bool
}

// View 打开固定修订版本的只读视图。版本未保留时返回
// ErrRevisionNotRetained，版本号从未存在时返回 ErrRevisionNotFound。
func (db *DB) View(rev uint64) (*View, error) {
	db.mu.Lock()
	defer db.mu.Unlock()
	if rev == 0 || rev > db.head {
		return nil, fmt.Errorf("%w: rev %d (head %d)", ErrRevisionNotFound, rev, db.head)
	}
	if !db.isRetainedLocked(rev) {
		return nil, fmt.Errorf("%w: rev %d", ErrRevisionNotRetained, rev)
	}
	tables := db.viewTablesLocked(rev)
	for _, ts := range tables {
		db.viewRefs[ts.meta.FileID]++
	}
	return &View{db: db, rev: rev, tables: tables}, nil
}

// Rev 返回视图固定的修订版本。
func (v *View) Rev() uint64 { return v.rev }

// Close 释放视图占用的表引用（块缓存本身由 DB 统一管理）。
func (v *View) Close() {
	if v.closed {
		return
	}
	v.closed = true
	v.db.mu.Lock()
	defer v.db.mu.Unlock()
	for _, ts := range v.tables {
		v.db.viewRefs[ts.meta.FileID]--
		if v.db.viewRefs[ts.meta.FileID] <= 0 {
			delete(v.db.viewRefs, ts.meta.FileID)
			v.db.releaseTable(ts.meta.FileID)
		}
	}
}

// lookupEntry 返回视图中某键不晚于视图修订的最新条目；无记录返回 nil。
func (v *View) lookupEntry(key string) (*sst.Entry, error) {
	// 表按 MaxRev 升序；从新到旧探测，命中即最新。
	for i := len(v.tables) - 1; i >= 0; i-- {
		ts := v.tables[i]
		e, err := ts.reader.Lookup(key, v.rev)
		if err != nil {
			return nil, err
		}
		if e != nil {
			return e, nil
		}
	}
	return nil, nil
}

// Stop 读取站点；站点不存在或已被移走时返回 ok=false。
func (v *View) Stop(id string) (Stop, bool, error) {
	e, err := v.lookupEntry(stopKey(id))
	if err != nil || e == nil || e.Tombstone {
		return Stop{}, false, err
	}
	s, err := decodeStop(e.Value)
	if err != nil {
		return Stop{}, false, err
	}
	s.ID = id
	return s, true, nil
}

// Route 读取线路；线路不存在或已删除时返回 ok=false。
func (v *View) Route(id string) (Route, bool, error) {
	e, err := v.lookupEntry(routeKey(id))
	if err != nil || e == nil || e.Tombstone {
		return Route{}, false, err
	}
	r, err := decodeRoute(e.Value)
	if err != nil {
		return Route{}, false, err
	}
	r.ID = id
	return r, true, nil
}

// Connection 读取站间连接；不存在或已删除时返回 ok=false。
func (v *View) Connection(id string) (Connection, bool, error) {
	e, err := v.lookupEntry(connectionKey(id))
	if err != nil || e == nil || e.Tombstone {
		return Connection{}, false, err
	}
	c, err := decodeConnection(e.Value)
	if err != nil {
		return Connection{}, false, err
	}
	c.ID = id
	return c, true, nil
}

// CheckIntegrity 校验整个视图的引用完整性：所有存活线路与连接都只
// 引用该版本中存在且未移走的站点。返回的错误描述第一个违例对象。
func (v *View) CheckIntegrity() error {
	liveStops := make(map[string]struct{})
	var routes []Route
	var conns []Connection

	if err := v.scanPrefix(keyPrefixStop, func(key string, e *sst.Entry) error {
		if !e.Tombstone {
			liveStops[strings.TrimPrefix(key, keyPrefixStop)] = struct{}{}
		}
		return nil
	}); err != nil {
		return err
	}
	if err := v.scanPrefix(keyPrefixRoute, func(key string, e *sst.Entry) error {
		if e.Tombstone {
			return nil
		}
		r, err := decodeRoute(e.Value)
		if err != nil {
			return err
		}
		r.ID = strings.TrimPrefix(key, keyPrefixRoute)
		routes = append(routes, r)
		return nil
	}); err != nil {
		return err
	}
	if err := v.scanPrefix(keyPrefixConn, func(key string, e *sst.Entry) error {
		if e.Tombstone {
			return nil
		}
		c, err := decodeConnection(e.Value)
		if err != nil {
			return err
		}
		c.ID = strings.TrimPrefix(key, keyPrefixConn)
		conns = append(conns, c)
		return nil
	}); err != nil {
		return err
	}

	for _, r := range routes {
		for _, sid := range r.StopIDs {
			if _, ok := liveStops[sid]; !ok {
				return fmt.Errorf("%w: route %q references missing stop %q",
					ErrReferentialIntegrity, r.ID, sid)
			}
		}
	}
	for _, c := range conns {
		if _, ok := liveStops[c.FromID]; !ok {
			return fmt.Errorf("%w: connection %q references missing from-stop %q",
				ErrReferentialIntegrity, c.ID, c.FromID)
		}
		if _, ok := liveStops[c.ToID]; !ok {
			return fmt.Errorf("%w: connection %q references missing to-stop %q",
				ErrReferentialIntegrity, c.ID, c.ToID)
		}
	}
	return nil
}

// ---- 多路合并迭代器 ----

type mergeSource struct {
	it  *sst.Iterator
	cur sst.Entry
	ok  bool
}

type mergeHeap struct {
	srcs []*mergeSource
}

func (h *mergeHeap) Len() int { return len(h.srcs) }

// 键升序；同键时修订号降序，使堆顶始终是该键在视图内的最新条目。
func (h *mergeHeap) Less(i, j int) bool {
	a, b := h.srcs[i].cur, h.srcs[j].cur
	if a.Key != b.Key {
		return a.Key < b.Key
	}
	return a.Rev > b.Rev
}
func (h *mergeHeap) Swap(i, j int) { h.srcs[i], h.srcs[j] = h.srcs[j], h.srcs[i] }
func (h *mergeHeap) Push(x any)    { h.srcs = append(h.srcs, x.(*mergeSource)) }
func (h *mergeHeap) Pop() any {
	old := h.srcs
	n := len(old)
	it := old[n-1]
	h.srcs = old[:n-1]
	return it
}

// seekIterator 把迭代器定位到首个 key>=startKey 且 rev<=viewRev 的条目。
func seekIterator(it *sst.Iterator, startKey string, viewRev uint64) (*mergeSource, error) {
	src := &mergeSource{it: it}
	for {
		has := it.Next()
		if !has {
			if err := it.Err(); err != nil {
				return nil, err
			}
			return src, nil
		}
		e := it.Entry()
		if e.Rev > viewRev || e.Key < startKey {
			continue
		}
		src.cur, src.ok = e, true
		return src, nil
	}
}

func (v *View) newMergeHeap() (*mergeHeap, error) {
	return v.newMergeHeapFrom("")
}

func (v *View) newMergeHeapFrom(startKey string) (*mergeHeap, error) {
	h := &mergeHeap{}
	for _, ts := range v.tables {
		it, err := ts.reader.NewIterator()
		if err != nil {
			return nil, err
		}
		src, err := seekIterator(it, startKey, v.rev)
		if err != nil {
			return nil, err
		}
		if src.ok {
			heap.Push(h, src)
		}
	}
	return h, nil
}

// advanceSource 推进到该源的下一个严格大于 startKey、rev<=viewRev 的条目。
// 同键的旧条目在归并时必须跳过，因此比较用 <= 而非 <。
func advanceSource(src *mergeSource, startKey string, viewRev uint64) error {
	for {
		has := src.it.Next()
		if !has {
			src.ok = false
			return src.it.Err()
		}
		e := src.it.Entry()
		if e.Rev > viewRev || e.Key <= startKey {
			continue
		}
		src.cur = e
		src.ok = true
		return nil
	}
}

// mergedEntry 是归并后某个键的最新有效条目（墓碑由调用方判断）。
type mergedEntry struct {
	key       string
	entry     sst.Entry
	tombstone bool
}

// nextMerged 弹出归并流中的下一个不同键的最新条目。
func nextMerged(h *mergeHeap, viewRev uint64) (*mergedEntry, bool, error) {
	if h.Len() == 0 {
		return nil, false, nil
	}
	key := h.srcs[0].cur.Key
	top := heap.Pop(h).(*mergeSource)
	latest := top.cur
	if err := advanceSource(top, key, viewRev); err != nil {
		return nil, false, err
	}
	if top.ok {
		heap.Push(h, top)
	}
	// 排空同键的其余源：堆顶已是最新，其余条目直接丢弃并推进。
	for h.Len() > 0 && h.srcs[0].cur.Key == key {
		src := heap.Pop(h).(*mergeSource)
		if err := advanceSource(src, key, viewRev); err != nil {
			return nil, false, err
		}
		if src.ok {
			heap.Push(h, src)
		}
	}
	return &mergedEntry{key: key, entry: latest, tombstone: latest.Tombstone}, true, nil
}

// scanPrefix 对视图做有序全量扫描，只回调给定前缀下每个键的最新条目。
func (v *View) scanPrefix(prefix string, fn func(key string, e *sst.Entry) error) error {
	h, err := v.newMergeHeapFrom(prefix)
	if err != nil {
		return err
	}
	upper := prefixUpperBound(prefix)
	for {
		me, ok, err := nextMerged(h, v.rev)
		if err != nil {
			return err
		}
		if !ok || me.key >= upper {
			return nil
		}
		if me.tombstone {
			continue
		}
		if err := fn(me.key, &me.entry); err != nil {
			return err
		}
	}
}

// ---- 分页 ----

// Cursor 是不透明分页游标。它内部固化修订版本，因此进程重开、
// 历史清理发生后继续翻页，仍能明确判断原版本是否保留。
type Cursor struct {
	rev   uint64
	after string
}

// Encode 将游标编码为可持久化的字符串。
func (c Cursor) Encode() string {
	raw := fmt.Sprintf("%d:%s", c.rev, c.after)
	return base64.RawURLEncoding.EncodeToString([]byte(raw))
}

// DecodeCursor 解析游标。
func DecodeCursor(s string) (Cursor, error) {
	if s == "" {
		return Cursor{}, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return Cursor{}, fmt.Errorf("transitstore: bad cursor: %w", err)
	}
	pos := strings.IndexByte(string(raw), ':')
	if pos <= 0 {
		return Cursor{}, errors.New("transitstore: bad cursor payload")
	}
	var rev uint64
	for _, ch := range raw[:pos] {
		if ch < '0' || ch > '9' {
			return Cursor{}, errors.New("transitstore: bad cursor revision")
		}
		rev = rev*10 + uint64(ch-'0')
	}
	return Cursor{rev: rev, after: string(raw[pos+1:])}, nil
}

// Page 是一页领域对象；Next 为空表示没有更多数据。
type Page struct {
	Stops       []Stop
	Routes      []Route
	Connections []Connection
	Next        string
}

// List 按 ID 顺序分页列出某一类对象。kind 为 "stop"、"route" 或
// "connection"；pageSize<=0 时使用默认值 128。
//
// 游标中的修订版本与当前视图不一致，或该版本已不再保留时，返回
// ErrRevisionNotRetained，调用方需要显式决定切换到新版本——库不会
// 静默混版。
func (v *View) List(kind string, pageSize int, cursor string) (Page, error) {
	if pageSize <= 0 {
		pageSize = 128
	}
	cur, err := DecodeCursor(cursor)
	if err != nil {
		return Page{}, err
	}
	if cursor != "" && cur.rev != v.rev {
		return Page{}, fmt.Errorf("%w: cursor pinned to rev %d, view is rev %d",
			ErrRevisionNotRetained, cur.rev, v.rev)
	}
	prefix, ok := map[string]string{
		"stop":       keyPrefixStop,
		"route":      keyPrefixRoute,
		"connection": keyPrefixConn,
	}[kind]
	if !ok {
		return Page{}, fmt.Errorf("%w: unknown list kind %q", ErrInvalidChange, kind)
	}

	h, err := v.newMergeHeapFrom(prefix)
	if err != nil {
		return Page{}, err
	}
	upper := prefixUpperBound(prefix)
	page := Page{}
	emitted := 0
	var lastKey string
	for {
		me, ok, err := nextMerged(h, v.rev)
		if err != nil {
			return Page{}, err
		}
		if !ok || me.key >= upper {
			break
		}
		lastKey = me.key
		if me.key <= cur.after || me.tombstone {
			continue
		}
		id := strings.TrimPrefix(me.key, prefix)
		switch kind {
		case "stop":
			s, err := decodeStop(me.entry.Value)
			if err != nil {
				return Page{}, err
			}
			s.ID = id
			page.Stops = append(page.Stops, s)
		case "route":
			r, err := decodeRoute(me.entry.Value)
			if err != nil {
				return Page{}, err
			}
			r.ID = id
			page.Routes = append(page.Routes, r)
		case "connection":
			c, err := decodeConnection(me.entry.Value)
			if err != nil {
				return Page{}, err
			}
			c.ID = id
			page.Connections = append(page.Connections, c)
		}
		emitted++
		if emitted == pageSize {
			break
		}
	}
	if emitted == pageSize {
		// 再探测一次，确认是否还有后续对象（含墓碑，保证 after 之后不会漏项）。
		me, ok, err := nextMerged(h, v.rev)
		if err != nil {
			return Page{}, err
		}
		if ok && me.key < upper {
			page.Next = Cursor{rev: v.rev, after: lastKey}.Encode()
		}
	}
	return page, nil
}

func prefixUpperBound(prefix string) string {
	b := []byte(prefix)
	for i := len(b) - 1; i >= 0; i-- {
		if b[i] < 0xff {
			b[i]++
			return string(b[:i+1])
		}
	}
	return "\xff"
}
