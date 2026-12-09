package kv

import "time"

// commitReq 是事务提交请求，协调 goroutine 独占处理。
type commitReq struct {
	txn  *Txn
	done chan commitResult
}

type commitResult struct {
	err      error
	conflict bool
}

// commitLoop 是唯一的提交协调 goroutine：
//  1. 从通道收集一个批次（超时或满批即止），让多个事务共享一次 fsync；
//  2. 在 commitMu 临界区串行做冲突检测、序号分配、WAL 追加与索引应用。
//
// 崩溃安全边界：只有 WAL append + fsync 成功后才应答事务成功；
// 若在 fsync 前崩溃，这些帧要么完整存在（重放时因无 commit 而被丢弃），
// 要么残缺（CRC/magic 校验失败被截断），绝不会出现“已应答但未持久化”。
func (db *DB) commitLoop() {
	defer db.wg.Done()
	batch := make([]commitReq, 0, db.opt.GroupCommitMaxBatch)
	for {
		select {
		case <-db.done:
			return
		case req := <-db.commitCh:
			batch = append(batch, req)
			db.drainBatch(batch)
			batch = batch[:0]
		}
	}
}

// drainBatch 以第一个请求为起点，按“满批立即刷、否则短等攒批”的策略收齐一批。
func (db *DB) drainBatch(first []commitReq) {
	batch := first
	max := db.opt.GroupCommitMaxBatch

	// 已达上限直接处理，不再引入额外延迟。
	if len(batch) < max {
		deadline := time.NewTimer(db.opt.GroupCommitMaxWait)
		defer deadline.Stop()
	collect:
		for len(batch) < max {
			select {
			case req := <-db.commitCh:
				batch = append(batch, req)
			case <-deadline.C:
				break collect
			case <-db.done:
				break collect
			}
		}
	}
	db.processBatch(batch)
}

func (db *DB) processBatch(batch []commitReq) {
	db.commitMu.Lock()
	defer db.commitMu.Unlock()

	type prepared struct {
		req    commitReq
		seq    uint64
		frames [][]byte
	}
	preparedList := make([]prepared, 0, len(batch))
	allFrames := make([][]byte, 0, len(batch)*2)

	// 阶段一：冲突检测 + 序号分配 + 帧编码。
	// 冲突事务不占用序号、不写 WAL，保证序号连续且与版本链一一对应。
	for _, req := range batch {
		txn := req.txn
		conflict := db.detectConflict(txn)
		if conflict {
			req.done <- commitResult{conflict: true}
			continue
		}
		seq := db.nextSeq + 1
		db.nextSeq = seq
		p := prepared{req: req, seq: seq}
		for _, k := range txn.sortedLocalKeys() {
			lw := txn.local[k]
			kb := []byte(k)
			if lw.del {
				p.frames = append(p.frames, encodeFrame(recDel, encodeDelPayload(seq, txn.id, kb)))
			} else {
				p.frames = append(p.frames, encodeFrame(recPut, encodePutPayload(seq, txn.id, kb, lw.val)))
			}
		}
		p.frames = append(p.frames, encodeFrame(recCommit, encodeUint64Payload(txn.id)))
		allFrames = append(allFrames, p.frames...)
		preparedList = append(preparedList, p)
	}

	if len(allFrames) == 0 {
		return
	}

	// 阶段二：整批一次写入、一次 fsync。任何 I/O 错误都视为致命错误，
	// 本批全部失败，DB 进入不可用状态，避免内存与磁盘状态分叉。
	if err := db.wal.appendBatch(allFrames, db.opt.SyncWAL); err != nil {
		db.markFatal(err)
		for _, p := range preparedList {
			p.req.done <- commitResult{err: err}
		}
		return
	}

	// 阶段三：落盘成功后再应用到内存索引，并在整批应用完成后发布新的提交序号。
	// 进程在本阶段崩溃也无妨——重启重放 WAL 会得到完全相同的状态。
	maxSeq := uint64(0)
	for _, p := range preparedList {
		txn := p.req.txn
		for _, k := range txn.sortedLocalKeys() {
			lw := txn.local[k]
			var valCopy []byte
			if !lw.del {
				valCopy = append([]byte(nil), lw.val...)
			}
			db.idx.apply([]byte(k), valCopy, p.seq, lw.del)
		}
		maxSeq = p.seq
		p.req.done <- commitResult{}
	}
	// 发布点：此刻本批所有版本在索引中均已可见，之后开始的事务才能看到它们。
	db.commitSeq.Store(maxSeq)

	// 活动段超阈值则滚动（协调 goroutine 内串行，无需额外锁）。
	if _, err := db.wal.maybeRotate(); err != nil {
		db.markFatal(err)
	}
}

// detectConflict 实现快照隔离下的首提交者胜：
// 对事务写过的每个键，比较“事务开始快照下的可见版本号”与“当前头版本号”，
// 只要不一致，就说明该键在本事务运行期间被另一个已提交事务改动，本事务中止。
// 调用时持有 commitMu，与其他提交完全互斥。
func (db *DB) detectConflict(txn *Txn) bool {
	for k, base := range txn.writeBase {
		if db.idx.headSeq([]byte(k)) != base {
			return true
		}
	}
	return false
}
