package kv

import (
	"errors"
	"io/fs"
	"os"
	"time"
)

// compactLoop 周期性（或被 triggerCompaction 唤醒）执行磁盘压缩。
//
// 与快照水位的关系：压缩只删除“已封存且不可变”的 WAL 分段，压缩前先把内存
// 索引里仍然存活的版本（内存 GC 已按水位剔除无人可读的旧版本）完整写入快照。
// 只要某个历史版本仍可能被活跃旧快照读到，它就仍在内存索引中，就一定会进入
// 快照文件，因此压缩与长事务并存不会破坏历史可读性。
func (db *DB) compactLoop() {
	defer db.wg.Done()
	t := time.NewTicker(db.opt.CompactInterval)
	defer t.Stop()
	for {
		select {
		case <-db.done:
			return
		case <-t.C:
		case <-db.compactCh:
		}
		if err := db.runCompaction(); err != nil {
			db.markFatal(err)
			return
		}
	}
}

// runCompaction 执行一次压缩。任何阶段崩溃都可安全重入。
func (db *DB) runCompaction() error {
	if db.isClosed() {
		return nil
	}

	sealed, sealedBytes, err := db.sealedSegments()
	if err != nil {
		return err
	}
	if len(sealed) == 0 || sealedBytes < db.opt.CompactSealedThreshold {
		return nil
	}

	// 临界区：与提交批互斥，取得一个干净的滚动点。
	// R = 此刻的提交序号；A = 滚动后的新活动段 id；
	// id < A 的所有分段在滚动点之前封存，不可变，是本次压缩的删除对象。
	db.commitMu.Lock()
	if db.isClosed() {
		db.commitMu.Unlock()
		return nil
	}
	R := db.commitSeq.Load()
	// 记录滚动点之前已存在的快照：新快照持久化后它们全部可删，
	// 因为恢复只需要“编号最大的快照 + 其后的 WAL”。
	oldSnaps, err := listNumbered(db.dir, snapSuffix)
	if err != nil {
		db.commitMu.Unlock()
		return err
	}
	A, err := db.wal.rotate()
	if err != nil {
		db.commitMu.Unlock()
		return err
	}
	// 滚动后重新枚举，删除集合以“id < A”为准，不依赖前面的快照。
	allSegs, err := listNumbered(db.dir, segSuffix)
	db.commitMu.Unlock()
	if err != nil {
		return err
	}
	var deleteIDs []uint64
	for _, nf := range allSegs {
		if nf.id < A {
			deleteIDs = append(deleteIDs, nf.id)
		}
	}
	if len(deleteIDs) == 0 {
		return nil
	}

	snapID := db.allocFileID()
	tmp := tmpSnapPath(db.dir, snapID)
	final := snapPath(db.dir, snapID)

	// 阶段一：把内存索引的全部存活版本写到临时快照。
	// 与并发提交不互斥是安全的：新版本若同时进入索引和新活动段，
	// 重放时 applyReplay 按 (key, seq) 幂等去重。
	if err := db.writeSnapshot(tmp, R); err != nil {
		_ = os.Remove(tmp)
		return err
	}

	// 阶段二：原子改名落盘，目录 fsync 保证元数据持久。
	if err := os.Rename(tmp, final); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := fsyncDir(db.dir); err != nil {
		return err
	}

	// 阶段三：删除已被快照覆盖的旧分段，每步都容忍“文件已不存在”。
	for _, id := range deleteIDs {
		if err := os.Remove(segPath(db.dir, id)); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	// 阶段四：删除滚动点之前的旧快照。新快照已是编号最大、内容最新的全量
	// 快照，重放永远不会再需要旧快照；保留它们只会让磁盘占用单调增长。
	for _, nf := range oldSnaps {
		if err := os.Remove(nf.path); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	if err := fsyncDir(db.dir); err != nil {
		return err
	}
	db.statCompactions.Add(1)
	return nil
}

// sealedSegments 返回当前非活动分段及其总字节数。
func (db *DB) sealedSegments() ([]numberedFile, int64, error) {
	segs, err := listNumbered(db.dir, segSuffix)
	if err != nil {
		return nil, 0, err
	}
	activeID := db.wal.activeFileID()
	var out []numberedFile
	var total int64
	for _, nf := range segs {
		if nf.id == activeID {
			continue
		}
		info, err := os.Stat(nf.path)
		if err != nil {
			return nil, 0, err
		}
		out = append(out, nf)
		total += info.Size()
	}
	return out, total, nil
}

// writeSnapshot 把内存索引中全部存活版本导出到 path（新建文件），
// 末尾追加一个滚动点标记帧。写完并 fsync 后才返回。
func (db *DB) writeSnapshot(path string, R uint64) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	var writeErr error
	db.idx.captureSnapshot(func(e capturedEntry) {
		if writeErr != nil {
			return
		}
		var frame []byte
		if e.del {
			frame = encodeFrame(recSnapDel, encodeSnapDelPayload(e.seq, e.key))
		} else {
			frame = encodeFrame(recSnapPut, encodeSnapPutPayload(e.seq, e.key, e.val))
		}
		if _, err := f.Write(frame); err != nil {
			writeErr = err
		}
	})
	if writeErr == nil {
		if _, err := f.Write(encodeFrame(recSnapMark, encodeUint64Payload(R))); err != nil {
			writeErr = err
		}
	}
	syncErr := f.Sync()
	closeErr := f.Close()
	if writeErr != nil {
		return writeErr
	}
	if syncErr != nil {
		return syncErr
	}
	return closeErr
}
