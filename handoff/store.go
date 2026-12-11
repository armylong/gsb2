package handoff

import (
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Config 控制存储行为。零值字段使用默认值。
//
// 默认值面向"四工位、百万条、持续写入与确认并行"的场景。
type Config struct {
	// CommitInterval 是组提交窗口。并发写事务在窗口内合并，窗口结束统一 fsync，
	// 摊薄百万级小记录的 fsync 成本。
	CommitInterval time.Duration
	// CommitBytes 是达到后立即提交的 WAL 字节数，默认 256 KiB。
	CommitBytes int
	// MemoryLimit 是内存估算硬上限，默认 192 MiB。追加前检查，超限返回
	// ErrMemoryLimit，调用方可先 Cleanup 再重试。注意只有可清理的已确认数据
	// 才能释放；未确认项、未释放旧读者读过且未确认的项始终常驻。
	MemoryLimit int64
	// SnapshotBytes 是触发快照的 WAL 字节阈值，默认 8 MiB。
	SnapshotBytes int64
	// CleanupEvery 是自动清理的确认计数阈值，默认 4096。
	CleanupEvery uint64
	// Now 可注入，便于测试；默认 time.Now。
	Now func() time.Time
}

func (c Config) normalized() Config {
	if c.CommitInterval <= 0 {
		c.CommitInterval = time.Millisecond
	}
	if c.CommitBytes <= 0 {
		c.CommitBytes = 256 << 10
	}
	if c.MemoryLimit <= 0 {
		c.MemoryLimit = 192 << 20
	}
	if c.SnapshotBytes <= 0 {
		c.SnapshotBytes = 8 << 20
	}
	if c.CleanupEvery == 0 {
		c.CleanupEvery = 4096
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	return c
}

// Store 是离线采集交接库实例，对应磁盘上一个独占目录。所有方法可并发调用；
// 同一目录不允许被两个进程同时打开（flock 独占）。
//
// 写入语义：Append/Ack/Handoff/Release/Cleanup 只有在 WAL fsync 完成后才返回
// 成功，因此成功返回的写入在意外退出后一定能恢复。返回错误时内存状态未改变
// （sync 失败除外：此后 Store 进入不可用状态，所有写返回该错误）。
type Store struct {
	dir  string
	cfg  Config
	lock *lockFile
	wal  *walFile

	// mu 保护全部内存状态与 WAL 追加。普通提交在锁外 fsync 以便合并并发事务；
	// 快照与 Close 在锁内 fsync，以封住写者插入窗口。
	mu   sync.Mutex
	cond *sync.Cond // 等待 durableTxn 前进，绑定 mu

	st         *state
	maxTxn     uint64 // 已分配的最大事务号
	durableTxn uint64 // 已 fsync 覆盖到的最大事务号
	cursorTxn  uint64 // 最近成功快照的事务号
	snapStep   int

	flushing bool
	syncErr  error
	closed   bool

	kick chan struct{} // 唤醒后台提交（容量 1，天然合并）
	stop chan struct{}
	done chan struct{}

	bytesSinceSnap  int64
	acksSinceClean  uint64
	lastSnapshotErr error // 最近一次快照失败原因，供 Stats 观测
}

// Open 打开（或创建）dir 下的存储。
//
// 恢复流程：清理快照临时文件 -> 载入合法且事务号最大的快照（无则空状态）->
// 顺序重放 WAL 中 txn > 快照事务号的记录，遇到第一条不完整/CRC 不符的记录即
// 停止并截断其后字节 -> 打开 WAL -> 启动后台提交。
//
// 可识别但格式非法的记录返回 ErrCorrupt，绝不静默丢弃已提交数据。
func Open(dir string, cfg Config) (*Store, error) {
	cfg = cfg.normalized()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	lf, err := acquireLock(filepath.Join(dir, lockName))
	if err != nil {
		return nil, err
	}
	removeTemps(dir)

	s := &Store{
		dir:  dir,
		cfg:  cfg,
		lock: lf,
		st:   newState(),
		kick: make(chan struct{}, 1),
		stop: make(chan struct{}),
		done: make(chan struct{}),
	}
	s.cond = sync.NewCond(&s.mu)

	best, err := loadSnapshots(dir)
	if err != nil {
		lf.release()
		return nil, err
	}
	if best != nil {
		if err := s.applySnapshot(best); err != nil {
			lf.release()
			return nil, err
		}
		s.cursorTxn = best.txn
		s.snapStep = best.slot
	} else {
		s.snapStep = snapSlots - 1
	}
	s.maxTxn = s.cursorTxn
	s.durableTxn = s.cursorTxn

	walPath := filepath.Join(dir, walName)
	lastGood, err := s.replayWAL(walPath)
	if err != nil {
		lf.release()
		return nil, err
	}
	if size := fileSize(walPath); lastGood < size {
		if err := os.Truncate(walPath, lastGood); err != nil {
			lf.release()
			return nil, err
		}
		if err := syncDir(dir); err != nil {
			lf.release()
			return nil, err
		}
	}
	w, err := openWAL(walPath)
	if err != nil {
		lf.release()
		return nil, err
	}
	s.wal = w
	s.bytesSinceSnap = w.size()
	go s.committer()
	return s, nil
}

// crashForTest 模拟进程被强行终止：不执行最终 fsync、不清理，直接释放锁并
// 关闭文件。仅用于测试内部使用。
func (s *Store) crashForTest() {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	close(s.stop)
	<-s.done
	if s.wal != nil {
		s.wal.f.Close()
	}
	s.lock.release()
}

// Close 提交所有待 fsync 的记录并释放锁。可重复调用。
func (s *Store) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	close(s.stop)
	s.mu.Unlock()

	<-s.done

	s.mu.Lock()
	if s.wal != nil {
		if s.syncErr == nil && s.durableTxn < s.maxTxn {
			if err := s.wal.sync(); err != nil {
				s.syncErr = err
			} else {
				s.durableTxn = s.maxTxn
			}
		}
		s.cond.Broadcast()
	}
	err := s.syncErr
	if s.wal != nil {
		if werr := s.wal.close(); err == nil {
			err = werr
		}
	}
	s.mu.Unlock()
	if rerr := s.lock.release(); err == nil {
		err = rerr
	}
	return err
}

// ---- 后台组提交 ----

func (s *Store) committer() {
	defer close(s.done)
	for {
		select {
		case <-s.stop:
			s.mu.Lock()
			s.flushLocked()
			s.mu.Unlock()
			return
		case <-s.kick:
		}
		timer := time.NewTimer(s.cfg.CommitInterval)
		select {
		case <-s.stop:
			timer.Stop()
			s.mu.Lock()
			s.flushLocked()
			s.mu.Unlock()
			return
		case <-timer.C:
		}
		s.mu.Lock()
		s.flushLocked()
		s.mu.Unlock()
	}
}

// flushLocked 把已追加的 WAL 字节 fsync 到盘并唤醒等待者。进入与返回时都持有
// s.mu；fsync 期间临时释放 s.mu，使写事务可继续追加（其字节由本次或下次提交
// 覆盖）。
func (s *Store) flushLocked() {
	if s.wal == nil || s.syncErr != nil {
		return
	}
	target := s.maxTxn
	if target <= s.durableTxn {
		s.cond.Broadcast()
		return
	}
	// 普通提交会临时释放 mu；若此刻处于关闭流程（closed）则不再释放，
	// 以保证 Close 的最终 fsync 与写者互斥。
	if s.closed {
		if err := s.wal.sync(); err != nil {
			s.syncErr = err
		} else {
			s.durableTxn = target
		}
		s.cond.Broadcast()
		return
	}
	s.flushing = true
	s.mu.Unlock()
	err := s.wal.sync()
	s.mu.Lock()
	s.flushing = false
	if err != nil {
		s.syncErr = err
	} else if target > s.durableTxn {
		s.durableTxn = target
		s.bytesSinceSnap = s.wal.size()
	}
	s.cond.Broadcast()
}

// commitLocked 等待事务 txn 落盘。进入时持有 s.mu；Wait 会临时释放它。
// 调用方须在 appendTxnLocked 之后调用。
func (s *Store) commitLocked(txn uint64) error {
	select {
	case s.kick <- struct{}{}:
	default:
	}
	for {
		if s.syncErr != nil {
			return s.syncErr
		}
		if s.durableTxn >= txn {
			return nil
		}
		// Close 先置 closed 再终止 committer；committer/Close 的最终提交会覆盖所有
		// 已追加事务并广播。因此这里不能因 closed 提前返回：否则调用方会收到错误，
		// 但内存状态已变更，重试会造成重复写入。继续等待最终提交即可。
		s.cond.Wait()
	}
}

// recSpec 是待追加的一条 WAL 记录；事务号在追加时统一分配。
type recSpec struct {
	kind    byte
	aux     uint64
	payload []byte
}

// appendTxnLocked 把一个事务的所有记录以同一事务号追加进 WAL 页缓存（尚未
// fsync），并在最后一条设置 groupFinalBit。返回该事务号（提交边界）；无记录时
// 返回 0，表示无需提交。
func (s *Store) appendTxnLocked(specs []recSpec) (uint64, error) {
	if len(specs) == 0 {
		return 0, nil
	}
	s.maxTxn++
	txn := s.maxTxn
	for i, sp := range specs {
		aux := sp.aux
		if i == len(specs)-1 {
			aux |= groupFinalBit
		}
		rec := encodeRecord(walMagic, record{txn: txn, kind: sp.kind, aux: aux, payload: sp.payload})
		if err := s.wal.append(rec); err != nil {
			s.syncErr = err
			return txn, err
		}
	}
	return txn, nil
}

// writeTxn 是公共写路径：在 s.mu 内派生内存变更并编码记录，然后追加 WAL 并
// 等待落盘。mutate 返回空记录表示提交幂等命中（如重复交接），此时不分配事务号。
//
// 保持"返回错误时内存未变"的约定：mutate 要么成功完成内存变更，要么在变更
// 前失败。持久化失败属于例外，此时 Store 进入不可用状态。
func (s *Store) writeTxn(mutate func() ([]recSpec, error)) error {
	s.mu.Lock()
	if s.syncErr != nil {
		s.mu.Unlock()
		return s.syncErr
	}
	if s.closed {
		s.mu.Unlock()
		return ErrClosed
	}
	specs, err := mutate()
	if err != nil {
		s.mu.Unlock()
		return err
	}
	if len(specs) == 0 {
		s.mu.Unlock()
		return nil
	}
	txn, err := s.appendTxnLocked(specs)
	if err != nil {
		s.mu.Unlock()
		return err
	}
	err = s.commitLocked(txn)
	if err == nil && s.bytesSinceSnap >= s.cfg.SnapshotBytes {
		// 快照失败不使本次写入失败：数据已在 WAL 中落盘，下次提交会再试。
		if serr := s.writeSnapshotLocked(); serr != nil {
			s.lastSnapshotErr = serr
		} else {
			s.lastSnapshotErr = nil
		}
	}
	s.mu.Unlock()
	return err
}
