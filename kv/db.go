// Package kv 实现一个面向高并发场景的本地键值存储引擎。
//
// 设计要点：
//   - 持久化采用只追加的分段 WAL + 周期性压缩快照，帧带 magic 与 CRC32；
//   - 内存索引为 256 分片的 MVCC 版本链，事务在启动快照下读，天然防脏读/不可重复读；
//   - 提交路径为单协调 goroutine + 组提交，首提交者胜的写写冲突检测；
//   - 活跃事务最小快照号构成 GC 水位，内存回收与磁盘压缩都不得越过它；
//   - 重启重放快照与 WAL，自动截断半写尾部、按 magic 重同步跳过中段损坏、
//     丢弃缺少提交记录的未决事务。
package kv

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

// Stats 是引擎运行指标快照。
type Stats struct {
	Commits        uint64 // 成功提交的读写事务数
	Conflicts      uint64 // 因写写冲突中止的事务数
	Aborts         uint64 // 显式回滚的事务数
	ActiveTxns     int    // 当前活跃事务数
	Keys           int    // 当前键数量（含墓碑）
	Versions       int    // 当前版本链节点总数
	GCRuns         uint64 // 内存 GC 次数
	VersionsFreed  uint64 // GC 累计回收版本数
	Compactions    uint64 // 压缩次数
	ReplayedFrames uint64 // 本次启动重放的帧数
	CorruptFrames  uint64 // 本次启动发现的损坏帧数
	SegmentBytes   int64  // 磁盘上分段与快照的总字节数
}

// DB 是存储引擎实例，一个目录对应一个 DB。
type DB struct {
	dir string
	opt *Options

	idx     *mvcc
	tracker *snapTracker
	wal     *wal

	// commitSeq 是已发布的全局提交序号：只有 WAL 落盘且索引应用完成后才前进。
	// 新事务的快照只能观察到已完整提交的序号，杜绝“快照号已分配但版本不可见”
	// 造成的不可重复读。nextSeq 仅由提交协调 goroutine 在 commitMu 下使用。
	commitSeq atomic.Uint64
	nextSeq   uint64
	txnIDSeq  atomic.Uint64

	// 下一个磁盘文件编号（seg 与 snap 共用一个编号空间，保证文件名唯一）。
	nextFileID atomic.Uint64

	// commitMu 串行化“冲突检测 + 序号分配 + WAL 追加 + 索引应用”的临界区。
	commitMu sync.Mutex

	commitCh  chan commitReq
	compactCh chan struct{}

	closed atomic.Bool
	done   chan struct{}
	wg     sync.WaitGroup

	fatalMu sync.RWMutex
	fatal   error

	// 运行指标。
	statCommits       atomic.Uint64
	statConflicts     atomic.Uint64
	statAborts        atomic.Uint64
	statGCRuns        atomic.Uint64
	statVersionsFreed atomic.Uint64
	statCompactions   atomic.Uint64
	statReplayed      atomic.Uint64
	statCorrupt       atomic.Uint64
}

// Open 打开（或创建）dir 下的数据库并完成崩溃恢复。
func Open(dir string, opt *Options) (*DB, error) {
	if opt == nil {
		opt = DefaultOptions()
	}
	opt.normalize()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	if err := removeTmpFiles(dir); err != nil {
		return nil, err
	}

	db := &DB{
		dir:       dir,
		opt:       opt,
		idx:       newMVCC(),
		tracker:   newSnapTracker(),
		commitCh:  make(chan commitReq, 8192),
		compactCh: make(chan struct{}, 1),
		done:      make(chan struct{}),
	}

	if err := db.recover(); err != nil {
		return nil, err
	}

	db.wg.Add(3)
	go db.commitLoop()
	go db.gcLoop()
	go db.compactLoop()
	return db, nil
}

// Close 停止后台任务、排空提交队列并关闭文件。可重复调用。
func (db *DB) Close() error {
	if !db.closed.CompareAndSwap(false, true) {
		<-db.done
		return nil
	}
	close(db.done)
	db.wg.Wait()
	if db.wal != nil {
		return db.wal.close()
	}
	return nil
}

func (db *DB) markFatal(err error) {
	db.fatalMu.Lock()
	if db.fatal == nil {
		db.fatal = err
	}
	db.fatalMu.Unlock()
}

func (db *DB) checkFatal() error {
	db.fatalMu.RLock()
	err := db.fatal
	db.fatalMu.RUnlock()
	if err != nil {
		return errors.Join(ErrFatal, err)
	}
	return nil
}

func (db *DB) isClosed() bool { return db.closed.Load() }

// allocFileID 分配下一个全局唯一的磁盘文件编号（段与快照共用同一编号空间）。
func (db *DB) allocFileID() uint64 { return db.nextFileID.Add(1) }

// Begin 开启一个事务。readOnly 事务不能写，但与读写事务持有同样的快照语义。
func (db *DB) Begin(readOnly bool) (*Txn, error) {
	if err := db.checkFatal(); err != nil {
		return nil, err
	}
	if db.isClosed() {
		return nil, ErrClosed
	}
	snap := db.commitSeq.Load()
	txn := &Txn{
		db:       db,
		id:       db.txnIDSeq.Add(1),
		readOnly: readOnly,
		snapSeq:  snap,
		local:    make(map[string]localWrite),
	}
	db.tracker.acquire(snap)
	return txn, nil
}

// View 在只读事务中执行 fn。fn 返回的 error 会原样返回。
func (db *DB) View(fn func(txn *Txn) error) error {
	txn, err := db.Begin(true)
	if err != nil {
		return err
	}
	return txn.run(fn)
}

// Update 在读写事务中执行 fn。fn 返回 nil 才提交，否则回滚并返回该 error；
// fn 内部 panic 同样保证回滚后继续向上抛出。
func (db *DB) Update(fn func(txn *Txn) error) error {
	txn, err := db.Begin(false)
	if err != nil {
		return err
	}
	return txn.run(fn)
}

// Stats 返回当前运行指标。
func (db *DB) Stats() Stats {
	versions := 0
	for si := range db.idx.shards {
		s := db.idx.shards[si]
		s.mu.RLock()
		for _, e := range s.m {
			versions += len(e.versions)
		}
		s.mu.RUnlock()
	}
	var segBytes int64
	if entries, err := os.ReadDir(db.dir); err == nil {
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			ext := filepath.Ext(e.Name())
			if ext == segSuffix || ext == snapSuffix {
				if info, err := e.Info(); err == nil {
					segBytes += info.Size()
				}
			}
		}
	}
	return Stats{
		Commits:        db.statCommits.Load(),
		Conflicts:      db.statConflicts.Load(),
		Aborts:         db.statAborts.Load(),
		ActiveTxns:     db.tracker.activeCount(),
		Keys:           db.idx.keyCount(),
		Versions:       versions,
		GCRuns:         db.statGCRuns.Load(),
		VersionsFreed:  db.statVersionsFreed.Load(),
		Compactions:    db.statCompactions.Load(),
		ReplayedFrames: db.statReplayed.Load(),
		CorruptFrames:  db.statCorrupt.Load(),
		SegmentBytes:   segBytes,
	}
}

// triggerCompaction 请求一次压缩（由后台循环合并，满通道即丢弃，天然去重）。
func (db *DB) triggerCompaction() {
	select {
	case db.compactCh <- struct{}{}:
	default:
	}
}

// gcLoop 周期性按快照水位回收内存中的过期版本。
func (db *DB) gcLoop() {
	defer db.wg.Done()
	t := time.NewTicker(db.opt.GCInterval)
	defer t.Stop()
	for {
		select {
		case <-db.done:
			return
		case <-t.C:
			db.runGC()
		}
	}
}

func (db *DB) runGC() {
	wm := db.tracker.watermark()
	res := db.idx.gc(wm)
	db.statGCRuns.Add(1)
	db.statVersionsFreed.Add(uint64(res.versionsRemoved))
}

// forceGC 供测试在确定性时刻驱动一次回收。
func (db *DB) forceGC() { db.runGC() }

// watermark 供测试与压缩流程读取当前快照水位。
func (db *DB) watermark() uint64 { return db.tracker.watermark() }
