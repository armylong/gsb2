package transitstore

import (
	"crypto/rand"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"transitstore/internal/binlog"
	"transitstore/internal/sst"
)

const (
	// DefaultCacheBytes 是块缓存默认上限（32MiB），远低于 128MiB 的约束。
	DefaultCacheBytes = 32 * 1024 * 1024
	logName           = "events.log"
	tableDir          = "tables"
	tmpSuffix         = ".tmp"
)

// Options 控制数据库打开行为。
type Options struct {
	// CacheBytes 限制块缓存驻留字节数；<=0 时使用 DefaultCacheBytes。
	CacheBytes int
	// BlockSize 是新建 SSTable 的数据块目标大小；<=0 时用包内默认值。
	BlockSize int
}

// tableState 是一张已登记表的运行时状态。
type tableState struct {
	meta    addTablePayload
	reader  *sst.Reader
	dropped bool
}

// DB 是一个本地版本化公交线路库。一个目录同一时刻只允许一个 DB 打开。
type DB struct {
	dir     string
	logPath string
	tblDir  string
	log     *binlog.Writer
	cache   *sst.Cache
	blockSz int

	mu sync.RWMutex
	// head 是最新确认发布的修订号；0 表示尚无发布。
	head uint64
	// 每个键最后一次被改动的修订号，OCC 冲突检测与视图点查都依赖它。
	lastRev map[string]uint64
	// 已登记表，键为 file id。
	tables map[uint64]*tableState
	// 修订号 -> 提交载荷（提交帧的权威内容）。
	commits map[uint64]commitPayload
	// 命名保留点。
	pins map[string]uint64
	// 下一个帧序号 / 文件 id，来自重放结果 +1。
	nextFrameSeq uint64
	nextFileID   uint64
	// 视图打开计数：清理期间仍被外部报表使用的表不能立刻删文件。
	viewRefs map[uint64]int
}

// Open 打开（必要时初始化）一个库目录。
func Open(dir string, opts Options) (*DB, error) {
	if err := os.MkdirAll(filepath.Join(dir, tableDir), 0o755); err != nil {
		return nil, err
	}
	logPath := filepath.Join(dir, logName)
	rr, err := binlog.Read(logPath)
	if err != nil {
		return nil, err
	}
	writer, err := binlog.OpenWriter(logPath, dir)
	if err != nil {
		return nil, err
	}
	// 尾部半帧：截断到最后一个完整帧，之后追加的帧与成功回执对齐。
	if rr.Torn {
		if err := writer.TruncateTail(rr.ValidSize); err != nil {
			_ = writer.Close()
			return nil, err
		}
	}
	cacheBytes := opts.CacheBytes
	if cacheBytes <= 0 {
		cacheBytes = DefaultCacheBytes
	}
	db := &DB{
		dir:      dir,
		logPath:  logPath,
		tblDir:   filepath.Join(dir, tableDir),
		log:      writer,
		cache:    sst.NewCache(cacheBytes),
		blockSz:  opts.BlockSize,
		lastRev:  make(map[string]uint64),
		tables:   make(map[uint64]*tableState),
		commits:  make(map[uint64]commitPayload),
		pins:     make(map[string]uint64),
		viewRefs: make(map[uint64]int),
	}
	if err := db.replay(rr.Frames); err != nil {
		_ = writer.Close()
		return nil, err
	}
	if err := db.removeOrphanFiles(); err != nil {
		_ = writer.Close()
		return nil, err
	}
	return db, nil
}

// Close 刷盘并关闭库。
func (db *DB) Close() error {
	db.mu.Lock()
	defer db.mu.Unlock()
	for _, ts := range db.tables {
		if ts.reader != nil {
			_ = ts.reader.Close()
		}
	}
	return db.log.Close()
}

// Head 返回最新确认发布的修订号。
func (db *DB) Head() uint64 {
	db.mu.RLock()
	defer db.mu.RUnlock()
	return db.head
}

// replay 按帧的逻辑顺序（已按 seq 排序）重建内存状态。
// 重放是纯函数式的：不分配任何新修订号，因此重复重放结果一致。
//
// DropTable/DropRevision 帧的 seq 晚于它们回收的早期 Commit/AddTable，
// 因此采用两遍：先扫描出全部回收决定，再重放其余帧并跳过被回收对象。
func (db *DB) replay(frames []binlog.Frame) error {
	droppedTables := make(map[uint64]struct{})
	droppedRevs := make(map[uint64]struct{})
	for _, fr := range frames {
		switch fr.Type {
		case binlog.FrameDropTable:
			p, err := decodeJSON[dropTablePayload](fr.Payload)
			if err != nil {
				return fmt.Errorf("%w: bad drop-table frame: %v", ErrCorrupt, err)
			}
			droppedTables[p.FileID] = struct{}{}
		case binlog.FrameDropRevision:
			p, err := decodeJSON[dropRevisionPayload](fr.Payload)
			if err != nil {
				return fmt.Errorf("%w: bad drop-revision frame: %v", ErrCorrupt, err)
			}
			droppedRevs[p.Revision] = struct{}{}
		}
	}

	var maxSeq, maxFileID uint64
	for _, fr := range frames {
		if fr.Seq > maxSeq {
			maxSeq = fr.Seq
		}
		switch fr.Type {
		case binlog.FrameAddTable:
			p, err := decodeJSON[addTablePayload](fr.Payload)
			if err != nil {
				return fmt.Errorf("%w: bad add-table frame: %v", ErrCorrupt, err)
			}
			if _, exists := db.tables[p.FileID]; exists {
				continue // 重复帧幂等
			}
			if _, dropped := droppedTables[p.FileID]; dropped {
				// 表已被后续压缩回收：不打开文件，也不登记。
				continue
			}
			r, err := sst.OpenReader(p.FileID, filepath.Join(db.tblDir, p.File), db.cache)
			if err != nil {
				return fmt.Errorf("%w: table %s: %v", ErrCorrupt, p.File, err)
			}
			db.tables[p.FileID] = &tableState{meta: p, reader: r}
			if p.FileID > maxFileID {
				maxFileID = p.FileID
			}
		case binlog.FrameCommit:
			p, err := decodeJSON[commitPayload](fr.Payload)
			if err != nil {
				return fmt.Errorf("%w: bad commit frame: %v", ErrCorrupt, err)
			}
			if _, exists := db.commits[p.Revision]; exists {
				continue
			}
			if _, dropped := droppedRevs[p.Revision]; dropped {
				// 修订已被回收：其权威状态在基线表里，跳过该提交记录。
				continue
			}
			if _, ok := db.tables[p.TableFileID]; !ok {
				return fmt.Errorf("%w: commit rev %d references missing table %d",
					ErrCorrupt, p.Revision, p.TableFileID)
			}
			db.commits[p.Revision] = p
			if p.Revision > db.head {
				db.head = p.Revision
			}
			for _, kr := range p.Changes {
				// 修订号递增，直接覆盖即可得到“最后修订”。
				if cur, ok := db.lastRev[kr.Key]; !ok || kr.Rev > cur {
					db.lastRev[kr.Key] = kr.Rev
				}
			}
		case binlog.FramePin:
			p, err := decodeJSON[pinPayload](fr.Payload)
			if err != nil {
				return fmt.Errorf("%w: bad pin frame: %v", ErrCorrupt, err)
			}
			db.pins[p.Name] = p.Rev
		case binlog.FrameUnpin:
			p, err := decodeJSON[unpinPayload](fr.Payload)
			if err != nil {
				return fmt.Errorf("%w: bad unpin frame: %v", ErrCorrupt, err)
			}
			delete(db.pins, p.Name)
		case binlog.FrameDropTable, binlog.FrameDropRevision:
			// 决定已在第一遍吸收，这里无需再处理。
			continue
		default:
			return fmt.Errorf("%w: unknown frame type %d at seq %d",
				ErrCorrupt, fr.Type, fr.Seq)
		}
	}
	db.nextFrameSeq = maxSeq + 1
	db.nextFileID = maxFileID + 1
	return nil
}

// removeOrphanFiles 清理没有 AddTable 登记（或已 Drop）的残留文件，
// 典型来源是“表文件已写但登记帧没来得及落盘”的崩溃。
func (db *DB) removeOrphanFiles() error {
	entries, err := os.ReadDir(db.tblDir)
	if err != nil {
		return err
	}
	keep := make(map[string]struct{})
	for _, ts := range db.tables {
		if !ts.dropped {
			keep[ts.meta.File] = struct{}{}
		}
	}
	for _, ent := range entries {
		name := ent.Name()
		if filepath.Ext(name) == tmpSuffix {
			if err := os.Remove(filepath.Join(db.tblDir, name)); err != nil {
				return err
			}
			continue
		}
		if _, ok := keep[name]; ok {
			continue
		}
		if err := os.Remove(filepath.Join(db.tblDir, name)); err != nil {
			return err
		}
	}
	return nil
}

func newTxnID() binlog.TxnID {
	var id binlog.TxnID
	if _, err := rand.Read(id[:]); err != nil {
		panic(err)
	}
	return id
}

// Editor 是基于某个已发布版本提出改动的工作副本。
type Editor struct {
	db      *DB
	baseRev uint64
	txnID   binlog.TxnID
	readSet map[string]uint64 // 键 -> 读取时该键的最后修订号
}

// EditHead 基于当前最新确认发布打开编辑副本。空库基于修订 0。
func (db *DB) EditHead() (*Editor, error) {
	db.mu.RLock()
	head := db.head
	db.mu.RUnlock()
	return db.Edit(head)
}

// Edit 基于给定修订版本打开编辑副本。baseRev 必须仍是保留版本。
func (db *DB) Edit(baseRev uint64) (*Editor, error) {
	db.mu.RLock()
	defer db.mu.RUnlock()
	if baseRev > db.head {
		return nil, fmt.Errorf("%w: rev %d (head %d)", ErrRevisionNotFound, baseRev, db.head)
	}
	// 空库的修订 0 是合法基线；其余版本必须仍在保留区间内。
	if baseRev != 0 && !db.isRetainedLocked(baseRev) {
		return nil, fmt.Errorf("%w: rev %d", ErrRevisionNotRetained, baseRev)
	}
	return &Editor{
		db:      db,
		baseRev: baseRev,
		txnID:   newTxnID(),
		readSet: make(map[string]uint64),
	}, nil
}

// BaseRev 返回编辑副本基于的版本。
func (ed *Editor) BaseRev() uint64 { return ed.baseRev }

// observe 记录一次点读的最后修订号，构成 OCC 读集。
func (ed *Editor) observe(key string) {
	if _, ok := ed.readSet[key]; !ok {
		ed.readSet[key] = ed.db.lastRev[key] // 缺键时得到零值 0
	}
}

// Commit 尝试发布改动集。冲突时整体返回 ErrConflict，不会产生新版本。
func (ed *Editor) Commit(cs *ChangeSet) (Receipt, error) {
	if cs == nil || len(cs.ops) == 0 {
		return Receipt{}, fmt.Errorf("%w: empty change set", ErrInvalidChange)
	}
	return ed.db.commit(ed, cs)
}

func (db *DB) commit(ed *Editor, cs *ChangeSet) (Receipt, error) {
	db.mu.Lock()
	defer db.mu.Unlock()

	// 1) OCC 冲突检测：编辑器基于 baseRev，任何最后修订号晚于 baseRev
	//    的键都已被别的确认发布改过（包括“基线不存在、之后被创建”和
	//    “基线存在、之后被删除/改名”两种情形），本次提交整体拒绝。
	validated := make(map[string]struct{}, len(ed.readSet)+len(cs.ops))
	for key := range ed.readSet {
		validated[key] = struct{}{}
		if db.lastRev[key] > ed.baseRev {
			return Receipt{}, fmt.Errorf("%w: key %q changed since base rev %d",
				ErrConflict, key, ed.baseRev)
		}
	}
	for key := range cs.ops {
		if _, seen := validated[key]; seen {
			continue
		}
		if db.lastRev[key] > ed.baseRev {
			return Receipt{}, fmt.Errorf("%w: key %q changed concurrently", ErrConflict, key)
		}
	}

	newRev := db.head + 1

	// 2) 引用完整性：发布后的线路与连接不得引用该版缺失/移走的站点。
	//    不合法的改动在写任何文件之前被整体拒绝。
	if err := db.validateCommitLocked(ed.baseRev, cs); err != nil {
		return Receipt{}, err
	}

	// 3) 构建不可变 delta 表（先落临时文件，登记帧落盘后才正式生效）。
	fileID := db.nextFileID
	fileName := fmt.Sprintf("%010d.sst", fileID)
	tmpPath := filepath.Join(db.tblDir, fileName+tmpSuffix)
	builder, err := sst.NewBuilder(tmpPath, db.blockSz)
	if err != nil {
		return Receipt{}, err
	}
	changes := make([]keyRevision, 0, len(cs.ops))
	for _, key := range cs.sortedKeys() {
		op := cs.ops[key]
		entry := sst.Entry{Key: key, Rev: newRev, Tombstone: op.kind == opDelete}
		if op.kind == opUpsert {
			entry.Value = op.value
		}
		if err := builder.Add(entry); err != nil {
			_ = os.Remove(tmpPath)
			return Receipt{}, err
		}
		changes = append(changes, keyRevision{Key: key, Rev: newRev})
	}
	stats, err := builder.Close()
	if err != nil {
		_ = os.Remove(tmpPath)
		return Receipt{}, err
	}
	finalPath := filepath.Join(db.tblDir, fileName)
	if err := os.Rename(tmpPath, finalPath); err != nil {
		_ = os.Remove(tmpPath)
		return Receipt{}, err
	}
	if err := syncDir(db.tblDir); err != nil {
		return Receipt{}, err
	}

	// 3) 登记帧 + 提交帧顺序写入并 fsync。只有 Sync 成功后才返回回执，
	//    因此“收到回执”与“重开后能看到该修订”严格等价。
	addSeq := db.nextFrameSeq
	commitSeq := addSeq + 1
	addPl := addTablePayload{
		FileID:     fileID,
		File:       fileName,
		MinRev:     stats.MinRev,
		MaxRev:     stats.MaxRev,
		EntryCount: stats.EntryCount,
	}
	commitPl := commitPayload{
		Revision:    newRev,
		BaseRev:     ed.baseRev,
		TableFileID: fileID,
		TableFile:   fileName,
		Changes:     changes,
		TxnID:       ed.txnID,
	}
	if err := db.log.Append(binlog.Frame{
		Type: binlog.FrameAddTable, Seq: addSeq, Payload: mustJSON(addPl),
	}); err != nil {
		return Receipt{}, err
	}
	if err := db.log.Append(binlog.Frame{
		Type: binlog.FrameCommit, Seq: commitSeq, TxnID: ed.txnID, Payload: mustJSON(commitPl),
	}); err != nil {
		return Receipt{}, err
	}
	if err := db.log.Sync(); err != nil {
		// Sync 失败不允许返回成功回执；下次 Open 以实际落盘内容为准。
		return Receipt{}, err
	}

	// 4) 发布已确认，更新内存状态。
	reader, err := sst.OpenReader(fileID, finalPath, db.cache)
	if err != nil {
		return Receipt{}, err
	}
	db.tables[fileID] = &tableState{meta: addPl, reader: reader}
	db.commits[newRev] = commitPl
	db.head = newRev
	for _, kr := range changes {
		db.lastRev[kr.Key] = newRev
	}
	db.nextFrameSeq = commitSeq + 1
	db.nextFileID = fileID + 1

	receipt := Receipt{
		Revision:    newRev,
		BaseRev:     ed.baseRev,
		ChangeCount: len(changes),
		TxnID:       ed.txnID,
	}
	receipt.Fingerprint = receipt.fingerprint(commitPl)
	return receipt, nil
}

func syncDir(path string) error {
	d, err := os.Open(path)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// retainedFloorLocked 返回仍可读取的最老修订号。
//
// 表的 MinRev 是条目修订号的最小值，而每次提交都包含全量改动条目，
// 因此“仍存活的最老提交修订”就是可读区间的下界。基线表内的条目
// 保留其原始修订号，不能用它反推 floor。
func (db *DB) retainedFloorLocked() uint64 {
	if db.head == 0 || len(db.commits) == 0 {
		return 0
	}
	floor := db.head
	for rev := range db.commits {
		if rev < floor {
			floor = rev
		}
	}
	return floor
}

func (db *DB) isRetainedLocked(rev uint64) bool {
	if rev == 0 || rev > db.head {
		return false
	}
	return rev >= db.retainedFloorLocked()
}

// viewTablesLocked 按 MaxRev 升序返回视图可用的所有存活表。
// 不能按 MinRev 过滤：delta 表的 MinRev 等于其创建修订，但旧修订视图
// 仍需要其中未被覆盖的键。条目级的 rev<=视图修订 约束在点查与合并
// 迭代器里保证，这里只排除被压缩淘汰的表。
func (db *DB) viewTablesLocked(rev uint64) []*tableState {
	out := make([]*tableState, 0, len(db.tables))
	for _, ts := range db.tables {
		if ts.dropped {
			continue
		}
		out = append(out, ts)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].meta.MaxRev < out[j].meta.MaxRev })
	return out
}
