package kv

import (
	"encoding/binary"
	"io"
	"os"
)

// recover 在 Open 时执行完整的崩溃恢复：
//  1. 重放所有 *.snap（按编号升序），再重放所有 *.seg（按编号升序）；
//  2. seg 内部的帧必须带匹配的 commit 才生效，未决事务在重启后整体丢弃；
//  3. 活动段（最后一个 seg）的半写尾部 / 损坏帧直接截断；
//     已封存段的中段损坏按 magic 重同步跳过，并尽快触发一次压缩清理；
//  4. 重放结果重建内存索引，并把提交序号、文件编号续接到历史最大值之后。
func (db *DB) recover() error {
	dir := db.dir

	snaps, err := listNumbered(dir, snapSuffix)
	if err != nil {
		return err
	}
	segs, err := listNumbered(dir, segSuffix)
	if err != nil {
		return err
	}

	var maxID uint64
	for _, nf := range snaps {
		maxID = max(maxID, nf.id)
	}
	for _, nf := range segs {
		maxID = max(maxID, nf.id)
	}
	// nextFileID 记录当前磁盘上已用的最大编号；全新库保持 0，
	// 之后 allocFileID 从 1 开始分配，与历史编号严格单调衔接。
	db.nextFileID.Store(maxID)

	// 阶段一：重放快照。快照帧本身就是已提交状态，直接应用。
	for _, nf := range snaps {
		if err := db.replaySnap(nf.path); err != nil {
			return err
		}
	}

	// 阶段二：重放 WAL 分段。跨分段共享一个未决事务缓冲，
	// 因为一个事务的变更帧与 commit 帧理论上可能跨越滚动边界。
	pending := make(map[uint64][]mutation)
	committed := make(map[uint64]struct{})
	var corruptSealed int
	var maxSeq, maxTxnID uint64

	for i, nf := range segs {
		isLast := i == len(segs)-1
		info, err := db.replaySeg(nf.path, isLast, pending, committed, &maxSeq, &maxTxnID)
		if err != nil {
			return err
		}
		if !isLast && info.corrupt {
			corruptSealed++
		}
	}

	// 没有 commit 帧对应的未决事务：全部丢弃（未提交内容不得进入索引）。
	// commitSeq 此刻已包含快照重放推进的序号；WAL 的 maxSeq 只能取 max，
	// 不能直接覆盖——否则当所有数据都在快照里、活动段为空时会把序号清零，
	// 导致重放后已有数据在零号快照下全部“不可见”。
	finalSeq := max(db.commitSeq.Load(), maxSeq)
	db.commitSeq.Store(finalSeq)
	db.nextSeq = finalSeq
	db.txnIDSeq.Store(maxTxnID)

	// 打开活动 WAL，恢复后续写入能力。段编号接入全局文件编号分配器。
	w, err := openWAL(dir, db.opt.MaxSegmentBytes, db.allocFileID)
	if err != nil {
		return err
	}
	db.wal = w

	// 封存段出现过中段损坏时，立刻压缩一次，用内存中的权威状态替换受损文件。
	if corruptSealed > 0 {
		db.triggerCompaction()
	}
	return nil
}

type replayInfo struct {
	frames  uint64
	corrupt bool
}

// replaySnap 重放一个压缩快照文件。快照帧（snapPut/snapDel）幂等应用，
// 多个快照按编号顺序重放结果等价于只保留最后一个，但全量重放逻辑更简单稳健。
func (db *DB) replaySnap(path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}

	sc := newFrameScannerSize(f, st.Size(), false)
	for sc.Scan() {
		typ, payload := sc.Typ(), sc.Payload()
		db.statReplayed.Add(1)
		switch typ {
		case recSnapPut, recSnapDel:
			e, err := decodeSnapEntry(typ, payload)
			if err != nil {
				// 理论上 CRC 已通过，长度再异常说明文件不符合协议，按损坏处理。
				sc.markCorrupt()
				continue
			}
			var valCopy []byte
			if !e.del {
				valCopy = append([]byte(nil), e.val...)
			}
			db.idx.applyReplay(e.key, valCopy, e.seq, e.del)
			db.commitSeq.Store(max(db.commitSeq.Load(), e.seq))
		case recSnapMark:
			// 边界标记，仅用于人工排障，重放无需动作。
		default:
			// 快照文件里出现非快照帧：忽略，保持向前兼容。
		}
	}
	return db.finishScan(sc, path, false)
}

// replaySeg 重放一个 WAL 分段。
func (db *DB) replaySeg(
	path string,
	last bool,
	pending map[uint64][]mutation,
	committed map[uint64]struct{},
	maxSeq, maxTxnID *uint64,
) (replayInfo, error) {
	var info replayInfo
	f, err := os.OpenFile(path, os.O_RDWR, 0o644)
	if err != nil {
		return info, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return info, err
	}

	sc := newFrameScannerSize(f, st.Size(), last)
	for sc.Scan() {
		typ, payload := sc.Typ(), sc.Payload()
		info.frames++
		db.statReplayed.Add(1)
		switch typ {
		case recPut, recDel:
			m, err := decodeMutation(typ, payload)
			if err != nil {
				sc.markCorrupt()
				continue
			}
			*maxTxnID = max(*maxTxnID, m.txnID)
			if _, done := committed[m.txnID]; done {
				// 已提交事务的重放帧（重复重放场景），幂等跳过。
				continue
			}
			pending[m.txnID] = append(pending[m.txnID], m)
		case recCommit:
			if len(payload) < 8 {
				sc.markCorrupt()
				continue
			}
			txnID := binary.BigEndian.Uint64(payload)
			committed[txnID] = struct{}{}
			muts := pending[txnID]
			// 按帧出现顺序应用；同一事务内同一键的多次写以最后一次为准，
			// 但所有变更共享同一提交序号，版本链头自然就是最后写入的帧。
			seq := uint64(0)
			for _, m := range muts {
				seq = max(seq, m.seq)
				var valCopy []byte
				if !m.del {
					valCopy = append([]byte(nil), m.val...)
				}
				db.idx.applyReplay(m.key, valCopy, m.seq, m.del)
			}
			if seq > 0 {
				*maxSeq = max(*maxSeq, seq)
			}
			delete(pending, txnID)
		case recAbort:
			if len(payload) >= 8 {
				delete(pending, binary.BigEndian.Uint64(payload))
			}
		case recBegin, recSnapMark:
			// 诊断帧/标记帧，无需动作。
		default:
			// 未知类型帧：CRC 完好说明是新版本写出的内容，安全忽略。
		}
	}
	info.corrupt = sc.Corrupt()
	if info.corrupt {
		db.statCorrupt.Add(1)
	}
	if err := db.finishScan(sc, path, last); err != nil {
		return info, err
	}
	return info, nil
}

// finishScan 处理扫描结束状态：
//   - 干净 EOF：什么都不做；
//   - 活动段尾部损坏：截断到最后一个完好帧的偏移；
//   - 封存段损坏：扫描器已重同步，这里仅返回统计；
//   - 真实 I/O 错误：向上返回，拒绝带着未知状态启动。
func (db *DB) finishScan(sc *frameScanner, path string, last bool) error {
	err := sc.Err()
	if err == nil || err == io.EOF {
		return nil
	}
	if err == errFrameTruncated || err == errFrameCRC || err == errFrameLength {
		if last {
			// 活动段的损坏一律视为不可信尾部：截断到扫描器最后确认的偏移。
			f, openErr := os.OpenFile(path, os.O_WRONLY, 0o644)
			if openErr != nil {
				return openErr
			}
			truncErr := f.Truncate(sc.Offset())
			syncErr := f.Sync()
			closeErr := f.Close()
			if truncErr != nil {
				return truncErr
			}
			if syncErr != nil {
				return syncErr
			}
			return closeErr
		}
		// 封存段：扫描器已通过 magic 重同步跳过损坏区域，其余完好帧已重放。
		return nil
	}
	return err
}
