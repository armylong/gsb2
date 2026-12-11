package transitstore

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"transitstore/internal/binlog"
	"transitstore/internal/sst"
)

// Pin 在给定修订版本上建立命名保留点。保留点随帧日志持久化，
// 进程重开后仍然有效；历史清理不会回收被固定的版本。
func (db *DB) Pin(name string, rev uint64) error {
	if name == "" {
		return fmt.Errorf("%w: pin name is empty", ErrInvalidChange)
	}
	db.mu.Lock()
	defer db.mu.Unlock()
	if rev == 0 || rev > db.head {
		return fmt.Errorf("%w: rev %d (head %d)", ErrRevisionNotFound, rev, db.head)
	}
	if existing, ok := db.pins[name]; ok {
		if existing == rev {
			return nil // 幂等
		}
		return fmt.Errorf("%w: %q already pins rev %d", ErrPinExists, name, existing)
	}
	pl := pinPayload{Name: name, Rev: rev}
	seq := db.nextFrameSeq
	if err := db.log.Append(binlog.Frame{Type: binlog.FramePin, Seq: seq, Payload: mustJSON(pl)}); err != nil {
		return err
	}
	if err := db.log.Sync(); err != nil {
		return err
	}
	db.pins[name] = rev
	db.nextFrameSeq = seq + 1
	return nil
}

// Unpin 解除命名保留点。
func (db *DB) Unpin(name string) error {
	db.mu.Lock()
	defer db.mu.Unlock()
	if _, ok := db.pins[name]; !ok {
		return fmt.Errorf("%w: %q", ErrPinNotFound, name)
	}
	pl := unpinPayload{Name: name}
	seq := db.nextFrameSeq
	if err := db.log.Append(binlog.Frame{Type: binlog.FrameUnpin, Seq: seq, Payload: mustJSON(pl)}); err != nil {
		return err
	}
	if err := db.log.Sync(); err != nil {
		return err
	}
	delete(db.pins, name)
	db.nextFrameSeq = seq + 1
	return nil
}

// Pins 返回保留点名到修订版本的快照。
func (db *DB) Pins() map[string]uint64 {
	db.mu.RLock()
	defer db.mu.RUnlock()
	out := make(map[string]uint64, len(db.pins))
	for k, v := range db.pins {
		out[k] = v
	}
	return out
}

// RetainedRevisions 返回当前仍可打开的修订区间 [floor, head]。
func (db *DB) RetainedRevisions() (floor, head uint64) {
	db.mu.RLock()
	defer db.mu.RUnlock()
	return db.retainedFloorLocked(), db.head
}

// CleanupResult 汇总一次历史清理的结果。
type CleanupResult struct {
	// OldFloor 是清理前可读的最老修订。
	OldFloor uint64
	// NewFloor 是清理后可读的最老修订（= 最老保留点，或 head+1 的特殊情形）。
	NewFloor uint64
	// CompactedTables 是被压缩淘汰的表 id。
	CompactedTables []uint64
	// BytesReclaimed 是删除文件回收的字节数。
	BytesReclaimed int64
}

// Cleanup 回收未保留版本占用的历史。
//
// 保留集合 = 全部命名 Pin 指向的版本（外加当前 head，保证库始终可读）。
// 清理把保留区间之前的状态压缩进新的基线表，并淘汰只服务于
// 未保留版本的旧表；被任何打开中的 View 引用的表延迟到视图关闭后删除。
// 整个过程崩溃可恢复：新表先落盘并登记，Drop 帧最后写入，重放幂等。
func (db *DB) Cleanup() (CleanupResult, error) {
	db.mu.Lock()
	defer db.mu.Unlock()

	res := CleanupResult{OldFloor: db.retainedFloorLocked()}
	floor := db.head // 没有 Pin 时，只保留 head。
	for _, rev := range db.pins {
		if rev < floor {
			floor = rev
		}
	}
	if floor < 1 {
		floor = 1
	}
	res.NewFloor = floor
	if floor <= res.OldFloor {
		// 没有可回收的历史（最老保留点不晚于当前 floor）。
		return res, nil
	}

	// 1) 在 floor 视图上物化完整键空间，写入新的基线表。
	view := &View{db: db, rev: floor, tables: db.viewTablesLocked(floor)}
	h, err := view.newMergeHeap()
	if err != nil {
		return res, err
	}
	fileID := db.nextFileID
	fileName := fmt.Sprintf("%010d.sst", fileID)
	tmpPath := filepath.Join(db.tblDir, fileName+tmpSuffix)
	builder, err := sst.NewBuilder(tmpPath, db.blockSz)
	if err != nil {
		return res, err
	}
	var count uint64
	for {
		me, ok, err := nextMerged(h, floor)
		if err != nil {
			_ = os.Remove(tmpPath)
			return res, err
		}
		if !ok {
			break
		}
		if err := builder.Add(me.entry); err != nil {
			_ = os.Remove(tmpPath)
			return res, err
		}
		count++
	}
	stats, err := builder.Close()
	if err != nil {
		_ = os.Remove(tmpPath)
		return res, err
	}
	if err := os.Rename(tmpPath, filepath.Join(db.tblDir, fileName)); err != nil {
		_ = os.Remove(tmpPath)
		return res, err
	}
	if err := syncDir(db.tblDir); err != nil {
		return res, err
	}

	// 2) 登记新基线表（单独一帧并 Sync，确保崩溃后表不被当成孤儿）。
	addSeq := db.nextFrameSeq
	addPl := addTablePayload{
		FileID: fileID, File: fileName,
		MinRev: stats.MinRev, MaxRev: stats.MaxRev, EntryCount: stats.EntryCount,
	}
	if err := db.log.Append(binlog.Frame{Type: binlog.FrameAddTable, Seq: addSeq, Payload: mustJSON(addPl)}); err != nil {
		return res, err
	}
	if err := db.log.Sync(); err != nil {
		return res, err
	}
	reader, err := sst.OpenReader(fileID, filepath.Join(db.tblDir, fileName), db.cache)
	if err != nil {
		return res, err
	}
	db.tables[fileID] = &tableState{meta: addPl, reader: reader}
	db.nextFrameSeq = addSeq + 1
	db.nextFileID = fileID + 1

	// 3) 淘汰完全位于新 floor 之前的旧表（其内容已被基线表覆盖）。
	victims := make([]*tableState, 0)
	for _, ts := range db.tables {
		if ts.meta.FileID == fileID || ts.dropped {
			continue
		}
		if ts.meta.MaxRev < floor {
			victims = append(victims, ts)
		}
	}
	sort.Slice(victims, func(i, j int) bool { return victims[i].meta.FileID < victims[j].meta.FileID })

	nextSeq := db.nextFrameSeq
	droppedRevs := make(map[uint64]struct{})
	for _, ts := range victims {
		pl := dropTablePayload{FileID: ts.meta.FileID}
		if err := db.log.Append(binlog.Frame{Type: binlog.FrameDropTable, Seq: nextSeq, Payload: mustJSON(pl)}); err != nil {
			return res, err
		}
		nextSeq++
		res.CompactedTables = append(res.CompactedTables, ts.meta.FileID)
		// 该表承载过的所有修订都随表一起回收（已被基线表物化）。
		for rev := ts.meta.MinRev; rev <= ts.meta.MaxRev; rev++ {
			droppedRevs[rev] = struct{}{}
		}
	}
	revs := make([]uint64, 0, len(droppedRevs))
	for rev := range droppedRevs {
		if rev < floor {
			revs = append(revs, rev)
		}
	}
	sort.Slice(revs, func(i, j int) bool { return revs[i] < revs[j] })
	for _, rev := range revs {
		pl := dropRevisionPayload{Revision: rev}
		if err := db.log.Append(binlog.Frame{Type: binlog.FrameDropRevision, Seq: nextSeq, Payload: mustJSON(pl)}); err != nil {
			return res, err
		}
		nextSeq++
	}
	if err := db.log.Sync(); err != nil {
		return res, err
	}

	// 4) 内存状态与文件清理。仍被 View 引用的表只标记 dropped，
	//    物理文件由 releaseTable 在最后一个视图关闭时删除。
	for _, ts := range victims {
		path := filepath.Join(db.tblDir, ts.meta.File)
		if refs := db.viewRefs[ts.meta.FileID]; refs > 0 {
			ts.dropped = true
			if ts.reader != nil {
				_ = ts.reader.Close()
				ts.reader = nil
			}
			continue
		}
		fi, err := os.Stat(path)
		if err == nil {
			res.BytesReclaimed += fi.Size()
		}
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return res, err
		}
		if ts.reader != nil {
			_ = ts.reader.Close()
		}
		delete(db.tables, ts.meta.FileID)
	}

	// 5) 提交记录与最后修订索引只保留可读区间内的条目。被回收修订的
	//    权威状态已物化进基线表，删除这些内存记录使 floor 正确前移。
	for rev := range db.commits {
		if rev < floor {
			delete(db.commits, rev)
		}
	}
	for key, rev := range db.lastRev {
		if rev < floor {
			delete(db.lastRev, key)
		}
	}
	db.nextFrameSeq = nextSeq
	return res, nil
}

// releaseTable 在视图关闭时回收延迟删除的表文件。
func (db *DB) releaseTable(fileID uint64) {
	ts, ok := db.tables[fileID]
	if !ok || !ts.dropped {
		return
	}
	if db.viewRefs[fileID] > 0 {
		return
	}
	path := filepath.Join(db.tblDir, ts.meta.File)
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		// 延迟删除失败不影响正确性：下次 Open 的孤儿清理会兜底。
		return
	}
	delete(db.tables, fileID)
}
