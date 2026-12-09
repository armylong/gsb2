package kv

import "sort"

// localWrite 是事务工作区内的一条暂存变更。
type localWrite struct {
	val []byte
	del bool
}

// Txn 是一个事务。同一事务对象不可被多个 goroutine 并发使用，
// 但不同事务对象之间完全并发。
type Txn struct {
	db       *DB
	id       uint64
	readOnly bool
	snapSeq  uint64 // 事务开始时的全局提交序号，即快照
	finished bool

	// 读写事务的本地工作区，提交成功前对其他事务不可见。
	local map[string]localWrite
	// writeBase 记录每个被写键在事务开始快照下的可见版本号（键当时不存在记 0）。
	// 提交时若该键当前头版本号已变化，说明被并发事务抢先修改，触发写写冲突。
	writeBase map[string]uint64
}

func (txn *Txn) checkUsable() error {
	if txn.finished {
		return ErrTxnFinished
	}
	if err := txn.db.checkFatal(); err != nil {
		return err
	}
	if txn.db.isClosed() {
		return ErrClosed
	}
	return nil
}

// SnapshotSeq 返回事务持有的快照序号（主要用于测试与可观测性）。
func (txn *Txn) SnapshotSeq() uint64 { return txn.snapSeq }

// Get 在事务快照下读取键。只读事务与读写事务都满足读己所写。
// 返回的切片只在事务生命周期内有效，调用方如需长期持有请自行拷贝。
func (txn *Txn) Get(key []byte) ([]byte, bool, error) {
	if err := txn.checkUsable(); err != nil {
		return nil, false, err
	}
	if len(key) == 0 {
		return nil, false, ErrKeyEmpty
	}
	// 读写事务先查工作区，保证读己所写且不被快照版本遮蔽。
	if !txn.readOnly {
		if lw, ok := txn.local[string(key)]; ok {
			if lw.del {
				return nil, false, nil
			}
			return lw.val, true, nil
		}
	}
	val, ok := txn.db.idx.get(key, txn.snapSeq)
	return val, ok, nil
}

// noteWrite 登记被写键在事务开始快照下的可见版本基线（只登记一次）。
func (txn *Txn) noteWrite(k string) {
	if txn.writeBase == nil {
		txn.writeBase = make(map[string]uint64)
	}
	if _, ok := txn.writeBase[k]; ok {
		return
	}
	txn.writeBase[k] = txn.db.idx.visibleHeadSeq([]byte(k), txn.snapSeq)
}

// Put 写入键值。传入切片会被复制，调用方之后修改缓冲区不影响事务。
func (txn *Txn) Put(key, val []byte) error {
	if err := txn.checkUsable(); err != nil {
		return err
	}
	if txn.readOnly {
		return ErrReadOnly
	}
	if len(key) == 0 {
		return ErrKeyEmpty
	}
	if len(key) > txn.db.opt.MaxKeySize {
		return ErrKeyTooLarge
	}
	if len(val) > txn.db.opt.MaxValueSize {
		return ErrValueTooLarge
	}
	k := string(key)
	txn.noteWrite(k)
	txn.local[k] = localWrite{val: append([]byte(nil), val...)}
	return nil
}

// Delete 删除键（写入墓碑）。删除一个不存在的键也是合法的写操作。
func (txn *Txn) Delete(key []byte) error {
	if err := txn.checkUsable(); err != nil {
		return err
	}
	if txn.readOnly {
		return ErrReadOnly
	}
	if len(key) == 0 {
		return ErrKeyEmpty
	}
	if len(key) > txn.db.opt.MaxKeySize {
		return ErrKeyTooLarge
	}
	k := string(key)
	txn.noteWrite(k)
	txn.local[k] = localWrite{del: true}
	return nil
}

// ForEach 在事务快照下遍历全部可见键（不含已删除键）。
// 遍历顺序按键字典序；fn 返回非 nil error 会提前终止并原样返回。
func (txn *Txn) ForEach(fn func(key, val []byte) error) error {
	if err := txn.checkUsable(); err != nil {
		return err
	}
	// 收集索引快照下可见的键，再用工作区覆盖。
	seen := make(map[string]struct{})
	err := txn.db.idx.forEach(txn.snapSeq, func(key, val []byte) error {
		k := string(key)
		seen[k] = struct{}{}
		if !txn.readOnly {
			if lw, ok := txn.local[k]; ok {
				if lw.del {
					return nil
				}
				return fn(append([]byte(nil), key...), lw.val)
			}
		}
		return fn(append([]byte(nil), key...), append([]byte(nil), val...))
	})
	if err != nil {
		return err
	}
	if txn.readOnly || len(txn.local) == 0 {
		return nil
	}
	// 工作区中新增、且索引快照下不存在的键。
	extra := make([]string, 0)
	for k, lw := range txn.local {
		if _, ok := seen[k]; ok {
			continue
		}
		if lw.del {
			continue
		}
		extra = append(extra, k)
	}
	sort.Strings(extra)
	for _, k := range extra {
		if err := fn([]byte(k), txn.local[k].val); err != nil {
			return err
		}
	}
	return nil
}

// run 执行事务体，自动提交或回滚，panic 时保证回滚并重新抛出。
func (txn *Txn) run(fn func(*Txn) error) (err error) {
	defer func() {
		if p := recover(); p != nil {
			_ = txn.rollback()
			panic(p)
		}
	}()
	if err = fn(txn); err != nil {
		_ = txn.rollback()
		return err
	}
	return txn.Commit()
}

// Commit 提交事务。无写操作的事务直接释放快照；写写冲突返回 ErrConflict。
func (txn *Txn) Commit() error {
	if txn.finished {
		return ErrTxnFinished
	}
	if txn.readOnly || len(txn.local) == 0 {
		txn.finish()
		return nil
	}
	if err := txn.db.checkFatal(); err != nil {
		txn.finish()
		return err
	}
	if txn.db.isClosed() {
		txn.finish()
		return ErrClosed
	}

	req := commitReq{txn: txn, done: make(chan commitResult, 1)}
	select {
	case txn.db.commitCh <- req:
	case <-txn.db.done:
		txn.finish()
		return ErrClosed
	}
	select {
	case res := <-req.done:
		txn.finish()
		if res.conflict {
			txn.db.statConflicts.Add(1)
			return ErrConflict
		}
		if res.err != nil {
			txn.db.markFatal(res.err)
			return res.err
		}
		txn.db.statCommits.Add(1)
		return nil
	case <-txn.db.done:
		txn.finish()
		return ErrClosed
	}
}

// Rollback 中止事务并释放快照。
func (txn *Txn) Rollback() error {
	if txn.finished {
		return ErrTxnFinished
	}
	txn.finish()
	txn.db.statAborts.Add(1)
	return nil
}

func (txn *Txn) rollback() error {
	if txn.finished {
		return nil
	}
	txn.finish()
	txn.db.statAborts.Add(1)
	return nil
}

// finish 释放事务占有的快照水位槽位，并清空工作区引用帮助 GC。
func (txn *Txn) finish() {
	txn.finished = true
	txn.db.tracker.release(txn.snapSeq)
	txn.local = nil
	txn.writeBase = nil
}

// sortedLocalKeys 返回工作区按键排序的键列表（提交路径使用）。
func (txn *Txn) sortedLocalKeys() []string {
	keys := make([]string, 0, len(txn.local))
	for k := range txn.local {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
