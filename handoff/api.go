package handoff

import (
	"errors"
	"sort"
)

// Record 是一条采集项。Seq 在工位内单调递增，Data 是写入时的内容副本。
type Record struct {
	Seq  uint64
	Data []byte
}

// Reader 是某个工位某一代的领取人凭证。它由 Handoff 返回；Reader 是不可变的，
// 其是否仍是当前领取人由 IsCurrent 查询。
//
// 旧 Reader 在交接后仍可 ReadRange/Next（"新旧读者同时在线"），但 Ack 会返回
// ErrStaleReader，并且不会改变当前领取人的进度。
type Reader struct {
	store   *Store
	station string
	id      uint64
	epoch   uint64
}

// ID 返回该读者的全局唯一编号。编号永不复用。
func (r *Reader) ID() uint64 { return r.id }

// Station 返回所属工位。
func (r *Reader) Station() string { return r.station }

// Epoch 返回创建时的交接代数。
func (r *Reader) Epoch() uint64 { return r.epoch }

// IsCurrent 报告该读者是否仍是工位的当前领取人。
func (r *Reader) IsCurrent() bool {
	s := r.store
	s.mu.Lock()
	defer s.mu.Unlock()
	stn, ok := s.st.stations[r.station]
	if !ok || stn.epoch != r.epoch || stn.currentReader != r.id {
		return false
	}
	rs, ok := stn.readers[r.id]
	return ok && rs.epoch == stn.epoch
}

// Progress 返回该读者已确认到的位置（下一个未确认序号）。
func (r *Reader) Progress() (uint64, error) {
	s := r.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.syncErr != nil {
		return 0, s.syncErr
	}
	stn, ok := s.st.stations[r.station]
	if !ok {
		return 0, keyedErr(ErrStationNotFound, "%q", r.station)
	}
	rs, ok := stn.readers[r.id]
	if !ok {
		return 0, ErrReleased
	}
	return rs.progress, nil
}

// ---- 工位 ----

// CreateStation 创建工位。已存在返回 ErrStationExists。
func (s *Store) CreateStation(name string) error {
	if err := validateStation(name); err != nil {
		return err
	}
	return s.writeTxn(func() ([]recSpec, error) {
		if _, ok := s.st.stations[name]; ok {
			return nil, keyedErr(ErrStationExists, "%q", name)
		}
		s.st.createStation(name)
		return []recSpec{{kind: recGenesis, payload: encGenesis(name)}}, nil
	})
}

// EnsureStation 在工位不存在时创建它；已存在则返回 nil。
func (s *Store) EnsureStation(name string) error {
	if err := validateStation(name); err != nil {
		return err
	}
	s.mu.Lock()
	_, ok := s.st.stations[name]
	s.mu.Unlock()
	if ok {
		return nil
	}
	err := s.CreateStation(name)
	if err == nil {
		return nil
	}
	if errors.Is(err, ErrStationExists) {
		return nil
	}
	return err
}

func validateStation(name string) error {
	if name == "" {
		return keyedErr(ErrBadRange, "empty station name")
	}
	if len(name) > maxNameLen {
		return keyedErr(ErrBadRange, "station name longer than %d bytes", maxNameLen)
	}
	return nil
}

// DeleteStation 删除工位及其全部数据与读者。已删除后其 Reader 的读取返回
// ErrStationNotFound。删除记录落盘后，重开不会复活该工位。
func (s *Store) DeleteStation(name string) error {
	return s.writeTxn(func() ([]recSpec, error) {
		if _, ok := s.st.stations[name]; !ok {
			return nil, keyedErr(ErrStationNotFound, "%q", name)
		}
		delete(s.st.stations, name)
		return []recSpec{{kind: recDeleteStation, payload: encDeleteStation(name)}}, nil
	})
}

// ---- 写入采集项 ----

// Append 追加一条采集项，返回其序号。成功返回表示已落盘。
func (s *Store) Append(station string, data []byte) (uint64, error) {
	seqs, err := s.AppendBatch(station, [][]byte{data})
	if err != nil {
		return 0, err
	}
	return seqs, nil
}

// AppendBatch 原子追加一批采集项（同一事务），返回第一条的序号；整批要么全部
// 可见、要么全部不可见（含崩溃恢复后）。空批返回 ErrEmptyBatch。
func (s *Store) AppendBatch(station string, datas [][]byte) (uint64, error) {
	if len(datas) == 0 {
		return 0, ErrEmptyBatch
	}
	var first uint64
	err := s.writeTxn(func() ([]recSpec, error) {
		stn, ok := s.st.stations[station]
		if !ok {
			return nil, keyedErr(ErrStationNotFound, "%q", station)
		}
		var grow int64
		for _, d := range datas {
			if len(d) > maxItemData {
				return nil, keyedErr(ErrItemTooLarge, "item %d bytes > %d", len(d), maxItemData)
			}
			grow += int64(len(d)) + itemRefSize
		}
		if est := s.st.bytes() + grow; est > s.cfg.MemoryLimit {
			return nil, keyedErr(ErrMemoryLimit, "estimated %d bytes > limit %d; run Cleanup or release old readers", est, s.cfg.MemoryLimit)
		}
		first = stn.nextSeq
		var specs []recSpec
		var seqs []uint64
		var batch [][]byte
		size := 0
		flush := func() {
			if len(seqs) == 0 {
				return
			}
			specs = append(specs, recSpec{kind: recInsertBatch, payload: encInsertBatch(station, seqs, batch)})
			seqs = nil
			batch = nil
			size = 0
		}
		for _, d := range datas {
			// 同一批的多个记录共用同一事务边界（writeTxn 一次 fsync）。
			if size+len(d)+12 > maxPayload-sizeofID(station)-4 && len(seqs) > 0 {
				flush()
			}
			seqs = append(seqs, stn.nextSeq)
			batch = append(batch, d)
			stn.addItem(stn.nextSeq, d) // addItem 会推进 nextSeq。
			size += len(d) + 12
		}
		flush()
		return specs, nil
	})
	if err != nil {
		return 0, err
	}
	return first, nil
}

// ---- 交接 ----

// Handoff 把工位交接给 owner，返回新领取人的 Reader。
//
// key 是调用方提供的幂等键（同一工位内唯一，不可为空）：同一 key 的重复交接
// （例如断电后重试）返回同一个 Reader、同一个 epoch，不会产生第二段交接记录。
// 新读者从工位当前进度起算；旧读者仍可读取，但其确认随即失效。
//
// 成功返回表示交接已落盘：重启后 owner 仍是当前领取人。若返回错误，调用方可用
// 同一 key 重试。
func (s *Store) Handoff(station, owner, key string) (*Reader, error) {
	if key == "" {
		return nil, ErrBadKey
	}
	if owner == "" {
		return nil, keyedErr(ErrBadKey, "empty owner")
	}
	if len(key) > maxNameLen {
		return nil, keyedErr(ErrBadKey, "key longer than %d bytes", maxNameLen)
	}
	if len(owner) > maxNameLen {
		return nil, keyedErr(ErrBadKey, "owner longer than %d bytes", maxNameLen)
	}
	var out *Reader
	err := s.writeTxn(func() ([]recSpec, error) {
		stn, ok := s.st.stations[station]
		if !ok {
			return nil, keyedErr(ErrStationNotFound, "%q", station)
		}
		if rid, ok := stn.keys[key]; ok {
			if rs, ok := stn.readers[rid]; ok {
				// 幂等命中：不再写第二条交接记录。
				out = &Reader{store: s, station: station, id: rs.id, epoch: rs.epoch}
				return nil, nil
			}
			delete(stn.keys, key)
		}
		newRID := s.st.nextReaderID
		s.st.nextReaderID++
		newEpoch := stn.epoch + 1
		oldRID := stn.currentReader
		h := handoffData{
			station:  station,
			oldEpoch: stn.epoch, newEpoch: newEpoch,
			oldRID: oldRID, newRID: newRID,
			oldProg: stn.progress, newProg: stn.progress,
			owner: owner, key: key,
		}
		applyHandoff(stn, h, s)
		out = &Reader{store: s, station: station, id: newRID, epoch: newEpoch}
		return []recSpec{{kind: recHandoff, aux: handoffAux(h.oldEpoch, h.newEpoch), payload: encHandoff(h)}}, nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ---- 读取与确认 ----

// ReadRange 读取工位中序号 >= from 的最多 limit 条采集项。低于已清理水位的
// from 会被抬升到清理水位（调用方可通过返回记录的首个 Seq 判断）。from 之后
// 没有数据时返回空切片。
func (r *Reader) ReadRange(from uint64, limit int) ([]Record, error) {
	if limit <= 0 {
		return nil, keyedErr(ErrBadRange, "limit must be > 0")
	}
	s := r.store
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.syncErr != nil {
		return nil, s.syncErr
	}
	if s.closed {
		return nil, ErrClosed
	}
	stn, ok := s.st.stations[r.station]
	if !ok {
		return nil, keyedErr(ErrStationNotFound, "%q", r.station)
	}
	if _, ok := stn.readers[r.id]; !ok {
		return nil, ErrReleased
	}
	if from < stn.trim {
		from = stn.trim
	}
	if from >= stn.nextSeq {
		return nil, nil
	}
	live := stn.live()
	i := sort.Search(len(live), func(i int) bool { return live[i].seq >= from })
	n := len(live) - i
	if n > limit {
		n = limit
	}
	recs := make([]Record, 0, n)
	for _, it := range live[i : i+n] {
		d := stn.data(it)
		cp := make([]byte, len(d))
		copy(cp, d)
		recs = append(recs, Record{Seq: it.seq, Data: cp})
	}
	return recs, nil
}

// Next 从该读者的确认位置起读取最多 limit 条。旧读者同样可用。
func (r *Reader) Next(limit int) ([]Record, error) {
	progress, err := r.Progress()
	if err != nil {
		return nil, err
	}
	return r.ReadRange(progress, limit)
}

// Ack 确认该读者已处理完序号 < upto 的全部采集项。成功后进度已落盘，重开后
// 依然有效。
//
// 若该读者已被交接取代（epoch 落后）则返回 ErrStaleReader 且不改变当前领取人
// 的进度；若 upto 超过已写入的序号返回 ErrBadRange。重复确认同一位置是无操作。
func (r *Reader) Ack(upto uint64) error {
	s := r.store
	var cleanup bool
	err := s.writeTxn(func() ([]recSpec, error) {
		stn, ok := s.st.stations[r.station]
		if !ok {
			return nil, keyedErr(ErrStationNotFound, "%q", r.station)
		}
		if _, ok := stn.readers[r.id]; !ok {
			return nil, ErrReleased
		}
		if err := applyAck(stn, r.id, upto); err != nil {
			return nil, err
		}
		var recs []recSpec
		if upto > 0 {
			recs = append(recs, recSpec{kind: recAck, payload: encAck(r.station, r.id, upto)})
		}
		s.acksSinceClean++
		if s.acksSinceClean >= s.cfg.CleanupEvery {
			s.acksSinceClean = 0
			if through := stn.cleanupWatermark(); through > stn.trim {
				stn.trimTo(through)
				recs = append(recs, recSpec{kind: recTrim, payload: encTrim(r.station, through)})
				cleanup = true
			}
		}
		return recs, nil
	})
	if err != nil {
		return err
	}
	if cleanup {
		s.mu.Lock()
		if stn, ok := s.st.stations[r.station]; ok {
			stn.maybeCompact()
		}
		s.mu.Unlock()
	}
	return nil
}

// Release 释放读者（例如该领取人下班/确认完成后归档）。释放后其确认被拒绝，
// 其未确认的读取范围不再阻塞清理。重复释放是安全的空操作。
//
// 释放当前领取人会让工位暂时没有领取人；下一次 Handoff 仍会前进一代。
func (r *Reader) Release() error {
	s := r.store
	return s.writeTxn(func() ([]recSpec, error) {
		stn, ok := s.st.stations[r.station]
		if !ok {
			return nil, nil // 工位已删除，等价于已释放。
		}
		rs, ok := stn.readers[r.id]
		if !ok {
			return nil, nil
		}
		if rs.key != "" {
			delete(stn.keys, rs.key)
		}
		delete(stn.readers, r.id)
		return []recSpec{{kind: recTombstone, payload: encTombstone(r.station, r.id)}}, nil
	})
}

// ---- 清理 ----

// Cleanup 清理工位中所有未释放读者都已确认的采集项前缀，返回删除条数。清理
// 记录成功落盘后才返回，重开后被清理的数据不会复活。
//
// 只要还有未释放读者没确认某项，该项就不会被删；因此"仍可消费的项不会消失"。
func (s *Store) Cleanup(station string) (int, error) {
	var removed int
	err := s.writeTxn(func() ([]recSpec, error) {
		stn, ok := s.st.stations[station]
		if !ok {
			return nil, keyedErr(ErrStationNotFound, "%q", station)
		}
		through := stn.cleanupWatermark()
		if through <= stn.trim {
			return nil, nil
		}
		removed = stn.trimTo(through)
		return []recSpec{{kind: recTrim, payload: encTrim(station, through)}}, nil
	})
	if err != nil {
		return 0, err
	}
	if removed > 0 {
		s.mu.Lock()
		if stn, ok := s.st.stations[station]; ok {
			stn.maybeCompact()
		}
		s.mu.Unlock()
	}
	return removed, nil
}

// ---- 观测 ----

// StationStats 是单个工位的快照视图。
type StationStats struct {
	Name          string
	Epoch         uint64
	Owner         string
	CurrentReader uint64
	NextSeq       uint64
	Progress      uint64
	Trim          uint64
	LiveItems     int
	Readers       int
}

// Stats 是 Store 的整体视图，用于运维与内存预算核对。
type Stats struct {
	Stations        []StationStats
	MemoryBytes     int64 // 库自身持有的内存估算（arena + 索引 + 读者）
	WALBytes        int64
	SnapshotTxn     uint64
	MaxTxn          uint64
	DurableTxn      uint64
	LastSnapshotErr error
}

func (s *Store) Stats() Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out Stats
	names := make([]string, 0, len(s.st.stations))
	for n := range s.st.stations {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, name := range names {
		stn := s.st.stations[name]
		out.Stations = append(out.Stations, StationStats{
			Name: name, Epoch: stn.epoch, Owner: stn.owner,
			CurrentReader: stn.currentReader, NextSeq: stn.nextSeq,
			Progress: stn.progress, Trim: stn.trim,
			LiveItems: len(stn.live()), Readers: len(stn.readers),
		})
	}
	out.MemoryBytes = s.st.bytes()
	if s.wal != nil {
		out.WALBytes = s.wal.size()
	}
	out.SnapshotTxn = s.cursorTxn
	out.MaxTxn = s.maxTxn
	out.DurableTxn = s.durableTxn
	out.LastSnapshotErr = s.lastSnapshotErr
	return out
}
