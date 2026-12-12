// Package milllog 是一个本地持久化的停机记录日志库。
//
// 它提供：
//   - 批次原子写入：一次录入包含多条工位停机/恢复记录，公开阅览序列
//     只能看到完整批次，不会读到半批；
//   - 现场时间（Record.EventAt / Batch.EventAt）与实际接收顺序
//     （DeliveredBatch.RecvOrder，全局单调）同时保留；
//   - 班组级连续确认（高水位 watermark）：晚到记录、历史备注补写、
//     同批重发都不会让确认位置跨过尚未交付的记录；
//   - 离线班组可从上次确认位置续读；月末合并（压缩）不会删除仍有
//     班组需要的分段，且与持续写入/阅览/确认并发进行；
//   - 崩溃恢复：CRC 自校验帧 + fsync，撕裂的半批尾部在重开时截断，
//     班组确认事件流同样可重放；
//   - 分段滚动 + 稀疏索引 + 有界去重窗口，历史数据量与常驻内存解耦。
package milllog

import (
	"os"
	"sort"
	"sync"
	"time"
)

// Batch 是一次录入：同一批里的所有工位记录作为一个整体可见。
type Batch struct {
	// DedupKey 用于幂等重发。空字符串表示不做去重。
	// 同一 DedupKey 在去重窗口内（活动段及上一密封段）重复提交，
	// 只会生效一次，后续提交返回首次的序号。
	DedupKey string
	// EventAt 是本批的现场时间（可选；记录各自还有 EventAt）。
	EventAt int64
	// Records 是本批包含的工位停机/恢复记录，至少一条。
	Records []Record
}

// BatchResult 是成功写入的回执。
type BatchResult struct {
	// Seq 是该批在公开阅览序列上的全局单调序号，从 1 开始。
	Seq uint64
	// RecvOrder 是实际接收顺序（与 Seq 同序分配，单独命名以对应需求语义）。
	RecvOrder uint64
	// DedupHit 为 true 时表示这是一次重发，返回的是首次写入的序号，
	// 没有产生新记录。
	DedupHit bool
}

// DeliveredBatch 是读出来的完整批次。
type DeliveredBatch struct {
	Seq       uint64
	RecvOrder uint64
	EventAt   int64
	DedupKey  string
	Records   []Record
}

// Options 控制日志行为。零值字段会在 Open 时替换为默认值。
type Options struct {
	// SegmentMaxBytes 单个分段的目标大小，超过后滚动新段。默认 64MiB。
	SegmentMaxBytes int64
	// IndexInterval 稀疏索引间隔（日志字节）。默认 256KiB。
	IndexInterval int64
	// MaxBatchBytes 单批硬上限。默认 16MiB。
	MaxBatchBytes int
	// MaxRecordsPerBatch 单批记录条数上限。默认 10000。
	MaxRecordsPerBatch int
	// MaxPendingPerGroup 每个班组非连续确认缺口上限。默认 100000。
	MaxPendingPerGroup int
	// AutoCompact 为 true 时，写入后若密封段已全部低于所有班组的
	// 最低确认水位且段数偏多，自动在后台合并。默认 true。
	AutoCompact bool
	// DisableSync 为 false（默认）时，每次批次/确认写入都 fsync，
	// 保证进程崩溃或断电后已回执的数据不丢。设为 true 可换取更高
	// 吞吐，崩溃恢复仍安全，但只能保证 OS 已落盘的部分，撕裂尾部
	// 依旧会被截断。仅在有上层耐久保障或纯性能测试时使用。
	DisableSync bool
}

// reaperCloseWait 是 Close 时等待退役段回收的上限，避免被长期
// 迭代器无限阻塞；超时后孤儿文件在下次 Open 时清理。
const reaperCloseWait = 2 * time.Second

func (o *Options) withDefaults() {
	if o.SegmentMaxBytes <= 0 {
		o.SegmentMaxBytes = 64 << 20
	}
	if o.IndexInterval <= 0 {
		o.IndexInterval = 256 << 10
	}
	if o.MaxBatchBytes <= 0 {
		o.MaxBatchBytes = 16 << 20
	}
	if o.MaxRecordsPerBatch <= 0 {
		o.MaxRecordsPerBatch = 10000
	}
	if o.MaxPendingPerGroup <= 0 {
		o.MaxPendingPerGroup = 100000
	}
}

// Log 是一个打开的停机记录日志。
type Log struct {
	dir string
	opt Options

	lock      sync.RWMutex
	closed    bool
	segments  []*Segment // 按 ID 升序，最后一个是活动段
	active    *Segment
	nextSeq   uint64
	nextID    uint64 // 下一个可分配的段 ID
	recvOrder uint64

	// 去重窗口：只覆盖活动段 + 上一密封段，内存有界。
	dedup    map[string]uint64
	dedupIDs []uint64 // 窗口内段的 ID（最多 2 个）

	groups *groupStore
	flock  *fileLock

	compactMu      sync.Mutex     // 串行化压缩，避免多个压缩并发
	compactRunning chan struct{}  // 后台压缩令牌，最多一个在途
	reapers        sync.WaitGroup // 等待异步段回收 goroutine

	// 测试用崩溃注入点。
	crashHookBatch func()
	crashHookGroup func()
}

// Open 打开（必要时创建）dir 下的日志并完成崩溃恢复。
// 同一时刻一个目录只能被一个进程打开（进程内多次 Open 也会被锁拒绝）。
func Open(dir string, opt Options) (*Log, error) {
	opt.withDefaults()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	flock, err := acquireFileLock(dir)
	if err != nil {
		return nil, err
	}
	gs, err := openGroupStore(dir, opt.MaxPendingPerGroup, !opt.DisableSync)
	if err != nil {
		flock.release()
		return nil, err
	}

	l := &Log{
		dir:            dir,
		opt:            opt,
		dedup:          make(map[string]uint64),
		groups:         gs,
		flock:          flock,
		compactRunning: make(chan struct{}, 1),
	}
	if err := l.recoverSegments(); err != nil {
		gs.close()
		flock.release()
		return nil, err
	}
	if err := l.rebuildDedupWindow(); err != nil {
		gs.close()
		flock.release()
		return nil, err
	}
	return l, nil
}

func (l *Log) recoverSegments() error {
	m, _ := readManifest(l.dir)
	ids, err := discoverSegments(l.dir)
	if err != nil {
		return err
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })

	if len(ids) == 0 {
		// 全新日志：第一个段 ID=1，首帧序号将从 1 开始。
		seg, err := createSegment(l.dir, 1, !l.opt.DisableSync)
		if err != nil {
			return err
		}
		if err := syncDir(l.dir); err != nil {
			return err
		}
		l.segments = []*Segment{seg}
		l.active = seg
		l.nextSeq = 1
		l.nextID = 2
		return l.persistManifest()
	}

	activeID := ids[len(ids)-1]
	if m != nil {
		// 清单只作提示：找出标记为 active 且文件仍存在的段。
		alive := make(map[uint64]bool, len(ids))
		for _, id := range ids {
			alive[id] = true
		}
		for _, e := range m.Entries {
			if e.Active && alive[e.ID] {
				activeID = e.ID
			}
		}
	}
	var segs []*Segment
	var maxSeq, maxID uint64
	for _, id := range ids {
		seg, err := openSegment(l.dir, id, id == activeID, l.opt.IndexInterval, !l.opt.DisableSync)
		if err != nil {
			return err
		}
		segs = append(segs, seg)
		_, _, mx, size, _ := seg.snapshotState()
		if size > 0 && mx > maxSeq {
			maxSeq = mx
		}
		if id > maxID {
			maxID = id
		}
	}
	// 崩溃恢复：合并段可能已经 rename 发布但清单未切换、其余受害段
	// 还没来得及删。此时磁盘上会有序号区间互相重叠的段。按段内首帧
	// 序号排序后，凡是 minSeq 落在"已见最大 maxSeq"之内的段都是被
	// 合并掉的旧段，剔除并删文件。空段（滚动后未写入即崩溃）没有序号
	// 区间，统一排最后，且只保留一个。
	sort.SliceStable(segs, func(i, j int) bool {
		_, mi, _, si, _ := segs[i].snapshotState()
		_, mj, _, sj, _ := segs[j].snapshotState()
		if si == 0 || sj == 0 {
			return si != 0 // 非空在前，空在后
		}
		return mi < mj
	})
	var deduped []*Segment
	var covered uint64
	keptEmpty := false
	for _, seg := range segs {
		_, mn, mx, size, _ := seg.snapshotState()
		if size == 0 {
			if keptEmpty {
				_ = seg.removeFiles()
				_ = seg.Close()
				continue
			}
			keptEmpty = true
			deduped = append(deduped, seg)
			continue
		}
		if mn <= covered {
			// 与更早的段序号重叠 → 已被合并段取代。
			_ = seg.removeFiles()
			_ = seg.Close()
			continue
		}
		deduped = append(deduped, seg)
		if mx > covered {
			covered = mx
		}
	}
	segs = deduped
	if len(segs) == 0 {
		return errFrameShort
	}
	// 段列表按序号区间有序；活动段固定为最后一个（若末尾是空段则用它），
	// 其余强制密封。
	for _, s := range segs[:len(segs)-1] {
		s.seal()
	}
	l.segments = segs
	l.active = segs[len(segs)-1]
	l.active.active = true
	l.active.sealed = false
	l.nextSeq = maxSeq + 1
	l.recvOrder = maxSeq
	// 段 ID 只增不复用：取磁盘最大 ID 的下一个。
	l.nextID = maxID + 1
	live := make(map[uint64]bool, len(segs))
	for _, s := range segs {
		live[s.id] = true
	}
	if err := cleanupOrphans(l.dir, live); err != nil {
		return err
	}
	return l.persistManifest()
}

// rebuildDedupWindow 从活动段和上一密封段重建去重索引。
// 去重语义是"窗口内幂等"，窗口之外的历史段不占内存。
func (l *Log) rebuildDedupWindow() error {
	l.dedup = make(map[string]uint64)
	l.dedupIDs = nil
	n := len(l.segments)
	from := 0
	if n > 2 {
		from = n - 2
	}
	for i := from; i < n; i++ {
		seg := l.segments[i]
		l.dedupIDs = append(l.dedupIDs, seg.id)
		it, err := l.iterateSegment(seg, 0)
		if err != nil {
			return err
		}
		for {
			b, ok := it.next()
			if !ok {
				break
			}
			if b.DedupKey != "" {
				if _, exists := l.dedup[b.DedupKey]; !exists {
					l.dedup[b.DedupKey] = b.Seq
				}
			}
		}
		it.close()
	}
	return nil
}

// segmentIterator 在单个段内顺序扫描。minSeq 用于跳过稀疏索引定位点
// 之前、序号已经消费过的帧（索引是近似定位，会落在 startSeq 之前）。
type segmentIterator struct {
	seg    *Segment
	off    int64
	end    int64
	minSeq uint64
	log    *Log
}

func (l *Log) iterateSegment(seg *Segment, startSeq uint64) (*segmentIterator, error) {
	seg.hold()
	off := seg.seekOffset(startSeq)
	_, _, _, size, _ := seg.snapshotState()
	return &segmentIterator{seg: seg, off: off, end: size, minSeq: startSeq, log: l}, nil
}

func (it *segmentIterator) next() (DeliveredBatch, bool) {
	for it.off < it.end {
		frame, n, err := it.seg.readFrameAt(it.off)
		if err != nil {
			return DeliveredBatch{}, false
		}
		dec, err := decodeBatch(frame)
		if err != nil {
			return DeliveredBatch{}, false
		}
		it.off += n
		if dec.Seq < it.minSeq {
			continue // 索引近似定位带来的已消费帧，跳过
		}
		return DeliveredBatch{
			Seq:       dec.Seq,
			RecvOrder: dec.RecvOrder,
			EventAt:   dec.EventAt,
			DedupKey:  dec.DedupKey,
			Records:   dec.Records,
		}, true
	}
	return DeliveredBatch{}, false
}

func (it *segmentIterator) close() { it.seg.release() }

// Append 原子写入一批工位记录，返回公开阅览序列上的序号。
func (l *Log) Append(b Batch) (BatchResult, error) {
	if len(b.Records) == 0 {
		return BatchResult{}, ErrEmptyBatch
	}
	if len(b.Records) > l.opt.MaxRecordsPerBatch {
		return BatchResult{}, ErrTooManyRecords
	}
	// 先估算大小，超限直接拒绝，避免写出无法管理的巨帧。
	est := frameFixedHeader + len(b.DedupKey) + 4
	for _, r := range b.Records {
		est += recordFixedHeader + len(r.Station) + len(r.Data)
	}
	if est > l.opt.MaxBatchBytes {
		return BatchResult{}, ErrBatchTooLarge
	}

	l.lock.Lock()
	defer l.lock.Unlock()
	if l.closed {
		return BatchResult{}, ErrClosed
	}

	// 幂等：窗口内重发直接返回首次序号。
	if b.DedupKey != "" {
		if seq, ok := l.dedup[b.DedupKey]; ok {
			return BatchResult{Seq: seq, RecvOrder: seq, DedupHit: true}, nil
		}
	}

	seq := l.nextSeq
	recv := l.recvOrder + 1
	frame, err := encodeBatch(encodedBatch{
		Seq:       seq,
		RecvOrder: recv,
		EventAt:   b.EventAt,
		DedupKey:  b.DedupKey,
		Records:   b.Records,
	})
	if err != nil {
		return BatchResult{}, err
	}

	rolled, err := l.rollIfNeededLocked(int64(len(frame)) + lenPrefixSize)
	if err != nil {
		return BatchResult{}, err
	}
	if err := l.active.appendFrame(frame, l.opt.IndexInterval, l.crashHookBatch); err != nil {
		return BatchResult{}, err
	}

	l.nextSeq++
	l.recvOrder = recv
	if b.DedupKey != "" {
		l.dedup[b.DedupKey] = seq
	}
	// 数据帧本身已在 appendFrame 内 fsync，崩溃恢复靠扫描段文件重建
	// nextSeq 和段清单，因此这里不为每批重写 manifest（避免每写一次
	// 就多两次 fsync）。清单只在滚动/压缩/关闭时刷新。

	if l.opt.AutoCompact && rolled {
		// 仅在段滚动后考虑后台压缩；令牌保证最多一个在途。
		go l.autoCompact()
	}
	return BatchResult{Seq: seq, RecvOrder: recv}, nil
}

// rollIfNeededLocked 在活动段装不下新帧时滚动：密封旧段、建新段。
// rollIfNeededLocked 在活动段装不下新帧时滚动：密封旧段、建新段。
// 返回本次是否真的发生了滚动。
func (l *Log) rollIfNeededLocked(incoming int64) (bool, error) {
	_, _, _, size, active := l.active.snapshotState()
	if !active || (size > 0 && size+incoming <= l.opt.SegmentMaxBytes) {
		return false, nil
	}
	old := l.active
	if size == 0 {
		// 从未写入的空段：直接移除，避免留下没有序号区间的空洞段。
		l.segments = l.segments[:len(l.segments)-1]
		_ = old.removeFiles()
		_ = old.Close()
	} else {
		old.seal()
	}
	newID := l.nextID
	seg, err := createSegment(l.dir, newID, !l.opt.DisableSync)
	if err != nil {
		return false, err
	}
	if err := syncDir(l.dir); err != nil {
		return false, err
	}
	l.nextID++
	l.segments = append(l.segments, seg)
	l.active = seg

	// 去重窗口只保留最新两个非空段，滑出窗口的键释放内存。
	l.dedupIDs = append(l.dedupIDs, newID)
	if len(l.dedupIDs) > 2 {
		dropID := l.dedupIDs[0]
		l.dedupIDs = l.dedupIDs[1:]
		l.dropDedupForSegment(dropID)
	}
	// 滚动改变了段集合，刷新一次清单（每段只发生一次，可接受）。
	if err := l.persistManifest(); err != nil {
		return false, err
	}
	return true, nil
}

// dropDedupForSegment 扫描滑出窗口的段，把其中的去重键移除。
func (l *Log) dropDedupForSegment(id uint64) {
	var seg *Segment
	for _, s := range l.segments {
		if s.id == id {
			seg = s
			break
		}
	}
	if seg == nil {
		return
	}
	it, err := l.iterateSegment(seg, 0)
	if err != nil {
		return
	}
	defer it.close()
	for {
		b, ok := it.next()
		if !ok {
			return
		}
		if b.DedupKey != "" {
			// 仅当这个键没有在更新的段里重新出现时才删除。
			if cur, ok := l.dedup[b.DedupKey]; ok && cur == b.Seq {
				delete(l.dedup, b.DedupKey)
			}
		}
	}
}

func (l *Log) persistManifest() error {
	m := &manifest{
		Version: manifestVersion,
		NextSeq: l.nextSeq,
		NextID:  l.nextID,
	}
	for _, s := range l.segments {
		id, mn, mx, size, active := s.snapshotState()
		m.Entries = append(m.Entries, manifestEntry{
			ID: id, MinSeq: mn, MaxSeq: mx, Size: size, Active: active,
		})
	}
	return writeManifest(l.dir, m)
}

// DurableHigh 返回已经完整持久化、可被阅览/确认的最大序号。
func (l *Log) DurableHigh() uint64 {
	l.lock.RLock()
	defer l.lock.RUnlock()
	if l.closed {
		return 0
	}
	return l.nextSeq - 1
}

// findSegment 定位包含 seq 的段（按段内序号范围二分，跳过空段）。
func (l *Log) findSegmentLocked(seq uint64) *Segment {
	idx := sort.Search(len(l.segments), func(i int) bool {
		_, _, mx, size, _ := l.segments[i].snapshotState()
		return size > 0 && mx >= seq
	})
	if idx >= len(l.segments) {
		return nil
	}
	return l.segments[idx]
}

// Read 读取指定序号的完整批次。seq 尚未交付时返回 ErrNotDelivered。
func (l *Log) Read(seq uint64) (DeliveredBatch, error) {
	if seq == 0 {
		return DeliveredBatch{}, ErrInvalidSequence
	}
	l.lock.RLock()
	if l.closed {
		l.lock.RUnlock()
		return DeliveredBatch{}, ErrClosed
	}
	if seq >= l.nextSeq {
		l.lock.RUnlock()
		return DeliveredBatch{}, ErrNotDelivered
	}
	seg := l.findSegmentLocked(seq)
	if seg == nil {
		l.lock.RUnlock()
		return DeliveredBatch{}, ErrNotDelivered
	}
	it, err := l.iterateSegment(seg, seq)
	l.lock.RUnlock()
	if err != nil {
		return DeliveredBatch{}, err
	}
	defer it.close()
	for {
		b, ok := it.next()
		if !ok {
			return DeliveredBatch{}, ErrNotDelivered
		}
		if b.Seq == seq {
			return b, nil
		}
		if b.Seq > seq {
			return DeliveredBatch{}, ErrNotDelivered
		}
	}
}

// Iterator 从 fromSeq（含）开始顺序阅览。它持有段读引用，
// 压缩会保留被迭代器引用的段直到阅览结束。迭代器按"下一期望序号"
// 定位段，因此不依赖段列表的下标，压缩合并/删除段后依然正确。
type Iterator struct {
	log     *Log
	current *segmentIterator
	fromSeq uint64
	nextSeq uint64 // 下一个期望返回的序号
}

// ReadFrom 创建一个顺序阅览迭代器，fromSeq 从 1 开始。
func (l *Log) ReadFrom(fromSeq uint64) (*Iterator, error) {
	if fromSeq == 0 {
		return nil, ErrInvalidSequence
	}
	l.lock.RLock()
	defer l.lock.RUnlock()
	if l.closed {
		return nil, ErrClosed
	}
	idx := sort.Search(len(l.segments), func(i int) bool {
		_, _, mx, size, _ := l.segments[i].snapshotState()
		return size > 0 && mx >= fromSeq
	})
	if idx >= len(l.segments) {
		// 起始位置还没交付：返回一个暂时为空的迭代器，后续 Next 再追。
		return &Iterator{log: l, fromSeq: fromSeq, nextSeq: fromSeq}, nil
	}
	seg := l.segments[idx]
	it, err := l.iterateSegment(seg, fromSeq)
	if err != nil {
		return nil, err
	}
	return &Iterator{log: l, current: it, fromSeq: fromSeq, nextSeq: fromSeq}, nil
}

// Next 返回下一个完整批次；当前没有更多已交付内容时 ok=false。
// 已交付的新内容在下次调用 Next 时自然可见（包括段滚动、压缩之后）。
func (it *Iterator) Next() (b DeliveredBatch, ok bool) {
	for {
		if it.current != nil {
			b, ok := it.current.next()
			if ok {
				if b.Seq >= it.fromSeq {
					it.nextSeq = b.Seq + 1
					return b, true
				}
				continue
			}
			// 当前段读完：释放引用，按"下一期望序号"重新定位段。
			it.current.close()
			it.current = nil
		}
		it.log.lock.RLock()
		if it.log.closed || it.nextSeq >= it.log.nextSeq {
			it.log.lock.RUnlock()
			return DeliveredBatch{}, false
		}
		seg := it.log.findSegmentLocked(it.nextSeq)
		if seg == nil {
			it.log.lock.RUnlock()
			return DeliveredBatch{}, false
		}
		next2, err := it.log.iterateSegment(seg, it.nextSeq)
		it.log.lock.RUnlock()
		if err != nil {
			return DeliveredBatch{}, false
		}
		it.current = next2
	}
}

// Close 释放迭代器持有的段读引用。
func (it *Iterator) Close() {
	if it.current != nil {
		it.current.close()
		it.current = nil
	}
}

// Close 关闭日志，释放文件句柄与进程锁。
// 会等待在途的后台压缩完成并刷新清单；仍被长期迭代器占用的退役段
// 不在 Close 路径上无限等待，其文件作为孤儿留给下次 Open 清理。
func (l *Log) Close() error {
	// 等待可能在途的后台压缩退出（compactMu 与令牌都会释放），
	// 避免它在文件句柄关闭后还在写。
	l.compactMu.Lock()
	l.compactMu.Unlock()

	l.lock.Lock()
	if l.closed {
		l.lock.Unlock()
		return ErrClosed
	}
	l.closed = true
	manifestErr := l.persistManifest()
	l.lock.Unlock()

	// 有界等待异步段回收：正常情况下读者已退出，这里立即返回；
	// 若仍有迭代器长期占用，不阻塞关闭，孤儿文件下次 Open 清理。
	done := make(chan struct{})
	go func() {
		l.reapers.Wait()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(reaperCloseWait):
	}

	var err error
	for _, s := range l.segments {
		if e := s.Close(); e != nil && err == nil {
			err = e
		}
	}
	if e := l.groups.close(); e != nil && err == nil {
		err = e
	}
	if manifestErr != nil && err == nil {
		err = manifestErr
	}
	if e := l.flock.release(); e != nil && err == nil {
		err = e
	}
	return err
}
