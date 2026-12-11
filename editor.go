package transitstore

import (
	"strings"
)

// Snapshot 是编辑基线版本上某一刻的完整对象集合，供编辑人核对图状态。
type Snapshot struct {
	Stops       map[string]Stop
	Routes      map[string]Route
	Connections map[string]Connection
}

// materializeLocked 在不创建正式 View（不增加视图引用计数）的前提下，
// 物化指定版本的完整对象集合。调用方必须持有 db.mu。
func (db *DB) materializeLocked(rev uint64) (Snapshot, error) {
	snap := Snapshot{
		Stops:       make(map[string]Stop),
		Routes:      make(map[string]Route),
		Connections: make(map[string]Connection),
	}
	v := &View{db: db, rev: rev, tables: db.viewTablesLocked(rev)}
	h, err := v.newMergeHeap()
	if err != nil {
		return Snapshot{}, err
	}
	for {
		me, ok, err := nextMerged(h, rev)
		if err != nil {
			return Snapshot{}, err
		}
		if !ok {
			break
		}
		if me.tombstone {
			continue
		}
		switch {
		case strings.HasPrefix(me.key, keyPrefixStop):
			s, err := decodeStop(me.entry.Value)
			if err != nil {
				return Snapshot{}, err
			}
			s.ID = strings.TrimPrefix(me.key, keyPrefixStop)
			snap.Stops[s.ID] = s
		case strings.HasPrefix(me.key, keyPrefixRoute):
			r, err := decodeRoute(me.entry.Value)
			if err != nil {
				return Snapshot{}, err
			}
			r.ID = strings.TrimPrefix(me.key, keyPrefixRoute)
			snap.Routes[r.ID] = r
		case strings.HasPrefix(me.key, keyPrefixConn):
			c, err := decodeConnection(me.entry.Value)
			if err != nil {
				return Snapshot{}, err
			}
			c.ID = strings.TrimPrefix(me.key, keyPrefixConn)
			snap.Connections[c.ID] = c
		}
	}
	return snap, nil
}

// ReadAll 读取编辑基线版本的完整对象集合，并把所有读取登记到 OCC 读集。
func (ed *Editor) ReadAll() (Snapshot, error) {
	ed.db.mu.RLock()
	defer ed.db.mu.RUnlock()
	snap, err := ed.db.materializeLocked(ed.baseRev)
	if err != nil {
		return Snapshot{}, err
	}
	for k := range snap.Stops {
		ed.observe(stopKey(k))
	}
	for k := range snap.Routes {
		ed.observe(routeKey(k))
	}
	for k := range snap.Connections {
		ed.observe(connectionKey(k))
	}
	return snap, nil
}

// ReadStop 读取基线上的站点并登记 OCC 读集；不存在或已移走时 ok=false。
func (ed *Editor) ReadStop(id string) (Stop, bool, error) {
	ed.db.mu.RLock()
	defer ed.db.mu.RUnlock()
	key := stopKey(id)
	ed.observe(key)
	v := &View{db: ed.db, rev: ed.baseRev, tables: ed.db.viewTablesLocked(ed.baseRev)}
	e, err := v.lookupEntry(key)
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

// ReadRoute 读取基线上的线路并登记 OCC 读集。
func (ed *Editor) ReadRoute(id string) (Route, bool, error) {
	ed.db.mu.RLock()
	defer ed.db.mu.RUnlock()
	key := routeKey(id)
	ed.observe(key)
	v := &View{db: ed.db, rev: ed.baseRev, tables: ed.db.viewTablesLocked(ed.baseRev)}
	e, err := v.lookupEntry(key)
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

// ReadConnection 读取基线上的站间连接并登记 OCC 读集。
func (ed *Editor) ReadConnection(id string) (Connection, bool, error) {
	ed.db.mu.RLock()
	defer ed.db.mu.RUnlock()
	key := connectionKey(id)
	ed.observe(key)
	v := &View{db: ed.db, rev: ed.baseRev, tables: ed.db.viewTablesLocked(ed.baseRev)}
	e, err := v.lookupEntry(key)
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

// validateCommitLocked 在写表之前校验“基线 + 改动集”的引用完整性。
// 调用方必须持有 db.mu。
func (db *DB) validateCommitLocked(baseRev uint64, cs *ChangeSet) error {
	snap, err := db.materializeLocked(baseRev)
	if err != nil {
		return err
	}
	// 把改动集叠加到基线快照上，得到发布后的图。
	for key, op := range cs.ops {
		switch {
		case strings.HasPrefix(key, keyPrefixStop):
			id := strings.TrimPrefix(key, keyPrefixStop)
			if op.kind == opDelete {
				delete(snap.Stops, id)
			} else {
				s, err := decodeStop(op.value)
				if err != nil {
					return err
				}
				s.ID = id
				snap.Stops[id] = s
			}
		case strings.HasPrefix(key, keyPrefixRoute):
			id := strings.TrimPrefix(key, keyPrefixRoute)
			if op.kind == opDelete {
				delete(snap.Routes, id)
			} else {
				r, err := decodeRoute(op.value)
				if err != nil {
					return err
				}
				r.ID = id
				snap.Routes[id] = r
			}
		case strings.HasPrefix(key, keyPrefixConn):
			id := strings.TrimPrefix(key, keyPrefixConn)
			if op.kind == opDelete {
				delete(snap.Connections, id)
			} else {
				c, err := decodeConnection(op.value)
				if err != nil {
					return err
				}
				c.ID = id
				snap.Connections[id] = c
			}
		}
	}
	for _, r := range snap.Routes {
		for _, sid := range r.StopIDs {
			s, ok := snap.Stops[sid]
			if !ok || s.Removed {
				return &ReferentialError{Kind: "route", ID: r.ID, MissingStop: sid}
			}
		}
	}
	for _, c := range snap.Connections {
		if s, ok := snap.Stops[c.FromID]; !ok || s.Removed {
			return &ReferentialError{Kind: "connection", ID: c.ID, MissingStop: c.FromID}
		}
		if s, ok := snap.Stops[c.ToID]; !ok || s.Removed {
			return &ReferentialError{Kind: "connection", ID: c.ID, MissingStop: c.ToID}
		}
	}
	return nil
}

// ReferentialError 携带违例细节，errors.Is 可匹配 ErrReferentialIntegrity。
type ReferentialError struct {
	Kind        string // "route" 或 "connection"
	ID          string
	MissingStop string
}

func (e *ReferentialError) Error() string {
	return ErrReferentialIntegrity.Error() + ": " + e.Kind + " " + e.ID +
		" references missing stop " + e.MissingStop
}

func (e *ReferentialError) Is(target error) bool { return target == ErrReferentialIntegrity }
