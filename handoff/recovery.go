package handoff

import (
	"io"
	"os"
	"path/filepath"
	"sort"
)

// ---- 快照读取与恢复 ----

type snapshotFile struct {
	path string
	slot int
	txn  uint64
	recs []record
}

// loadSnapshots 读取两个快照槽，返回合法且事务号最大的一个。
//
// 快照文件通过 临时文件 + fsync + rename 原子替换，因此目标文件要么是旧的合法
// 内容、要么是新的合法内容，不存在"写了一半的目标文件"。据此，一个存在的快照
// 文件若校验失败，说明磁盘上确实发生了损坏；此时宁可返回 ErrCorrupt 也不静默
// 回退到更旧快照（后者配合已截断的 WAL 会悄悄丢失已确认写入）。
func loadSnapshots(dir string) (*snapshotFile, error) {
	var best *snapshotFile
	for slot := 0; slot < snapSlots; slot++ {
		path := filepath.Join(dir, snapFileName(slot))
		if _, err := os.Stat(path); os.IsNotExist(err) {
			continue
		}
		sf := readSnapshot(path, slot)
		if sf == nil {
			return nil, keyedErr(ErrCorrupt, "snapshot slot %d is unreadable", slot)
		}
		if best == nil || sf.txn > best.txn {
			best = sf
		}
	}
	return best, nil
}

// readSnapshot 校验并解析一个快照：所有记录 CRC 必须正确，最后一条必须是
// recCheckpoint 且在文件末尾，checkpoint 之前的记录 txn 不得大于 checkpoint 的
// txn。任何不符都视为损坏，返回 nil（回退到另一槽或从头重放 WAL）。
func readSnapshot(path string, slot int) *snapshotFile {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	sf := &snapshotFile{path: path, slot: slot}
	off := 0
	var last record
	for off < len(data) {
		rec, n, ok := decodeRecordAt(data, off, snapMagic)
		if !ok {
			return nil
		}
		if rec.kind == recCheckpoint && off+n != len(data) {
			return nil
		}
		sf.recs = append(sf.recs, rec)
		last = rec
		off += n
	}
	if len(sf.recs) == 0 || last.kind != recCheckpoint {
		return nil
	}
	sf.txn = last.txn
	for _, r := range sf.recs[:len(sf.recs)-1] {
		if r.txn > sf.txn {
			return nil
		}
	}
	return sf
}

func (s *Store) applySnapshot(sf *snapshotFile) error {
	st := newState()
	var gens []snapGenesis
	type readerRec struct {
		station              string
		rid, epoch, progress uint64
		key, owner           string
	}
	var readers []readerRec
	type keyRec struct {
		station string
		rid     uint64
		key     string
	}
	var keys []keyRec
	var batches [][]byte
	for _, r := range sf.recs {
		switch r.kind {
		case recSnapMeta:
			if len(r.payload) != 8 {
				return keyedErr(ErrCorrupt, "snap meta len %d", len(r.payload))
			}
			st.nextReaderID = get8(r.payload)
		case recSnapGenesis:
			g, ok := decSnapGenesis(r.payload)
			if !ok {
				return keyedErr(ErrCorrupt, "snap genesis undecodable len %d", len(r.payload))
			}
			gens = append(gens, g)
		case recSnapReader:
			station, rid, ep, pg, key, owner, ok := decSnapReader(r.payload)
			if !ok {
				return keyedErr(ErrCorrupt, "snap reader undecodable len %d", len(r.payload))
			}
			readers = append(readers, readerRec{station, rid, ep, pg, key, owner})
		case recSnapKey:
			station, rid, key, ok := decSnapKey(r.payload)
			if !ok {
				return keyedErr(ErrCorrupt, "snap key undecodable len %d", len(r.payload))
			}
			keys = append(keys, keyRec{station, rid, key})
		case recInsertBatch:
			batches = append(batches, r.payload)
		case recCheckpoint:
			// 已在 readSnapshot 校验。
		default:
			return keyedErr(ErrCorrupt, "unexpected snapshot kind %d", r.kind)
		}
	}
	for _, g := range gens {
		stn, _ := st.createStation(g.station)
		stn.epoch = g.epoch
		stn.currentReader = g.curRID
		stn.nextSeq = g.nextSeq
		stn.progress = g.progress
		stn.trim = g.trim
	}
	for _, rd := range readers {
		stn, ok := st.stations[rd.station]
		if !ok {
			return ErrCorrupt
		}
		rs := &readerState{
			id: rd.rid, station: rd.station, epoch: rd.epoch, progress: rd.progress,
			owner: rd.owner, key: rd.key,
		}
		stn.readers[rd.rid] = rs
		if rd.rid == stn.currentReader {
			stn.owner = rd.owner
		}
		if rd.rid >= st.nextReaderID {
			st.nextReaderID = rd.rid + 1
		}
	}
	for _, kp := range keys {
		stn, ok := st.stations[kp.station]
		if !ok {
			return ErrCorrupt
		}
		stn.keys[kp.key] = kp.rid
	}
	for bi, payload := range batches {
		station, items, ok := decInsertBatch(payload)
		if !ok {
			return keyedErr(ErrCorrupt, "snapshot batch %d undecodable (len %d)", bi, len(payload))
		}
		stn, ok := st.stations[station]
		if !ok {
			return keyedErr(ErrCorrupt, "snapshot batch %d for unknown station %q", bi, station)
		}
		for _, it := range items {
			stn.appendParsed(it.seq, it.data)
		}
	}
	s.st = st
	return nil
}

// replayWAL 重放 WAL 中 txn > cursorTxn 的完整事务组，返回最后一条已应用组的
// 结束偏移（无残片时等于文件长度）。
//
// 事务组边界：同一事务的多条记录共享事务号，最后一条带 groupFinalBit。只有当
// 见到 final 记录时整组才被应用；这样即便断电只留下组的前几条完整记录，事务
// 也不会部分生效——其字节会被截断丢弃。
func (s *Store) replayWAL(path string) (int64, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	off := 0
	applied := int64(0)
	var prevTxn uint64
	var group []record
	var groupTxn uint64
	for off < len(data) {
		rec, n, ok := decodeRecordAt(data, off, walMagic)
		if !ok {
			// 无法继续解码。断电只会损坏文件尾部；若在残片之后还能找到一条
			// 完整记录，说明损坏发生在中段，必须报错而不是悄悄截断。
			if hasValidRecordAfter(data, off+1) {
				return 0, keyedErr(ErrCorrupt, "wal corrupt at offset %d with valid data after", off)
			}
			break // 真正的尾部残片：截断到 applied（组必须完整）。
		}
		if rec.txn < prevTxn {
			return 0, keyedErr(ErrCorrupt, "wal txn %d went backwards from %d", rec.txn, prevTxn)
		}
		if len(group) > 0 && rec.txn != groupTxn {
			// 上一组缺少 final 标记：视为残缺，丢弃自 applied 起的所有字节。
			break
		}
		final := rec.aux&groupFinalBit != 0
		rec.aux &^= groupFinalBit
		if len(group) == 0 {
			groupTxn = rec.txn
		}
		group = append(group, rec)
		prevTxn = rec.txn
		off += n
		if !final {
			continue
		}
		// 完整组：若覆盖在快照之下则跳过，否则应用。
		if groupTxn > s.cursorTxn {
			for _, g := range group {
				if err := s.applyRecord(g, true); err != nil {
					return 0, keyedErr(err, "replay txn=%d kind=%d", g.txn, g.kind)
				}
			}
			if groupTxn > s.maxTxn {
				s.maxTxn = groupTxn
			}
		}
		group = group[:0]
		applied = int64(off)
	}
	if len(group) > 0 {
		// 末尾组缺少 final 标记：残缺，不应用；applied 停在其前。
		return applied, nil
	}
	return applied, nil
}

// hasValidRecordAfter 报告 buf[start:] 中是否存在一条 magic 与 CRC 都正确的记录。
// 用于区分"尾部残片"与"中段损坏"：断电不会在残片之后留下完整记录。
func hasValidRecordAfter(buf []byte, start int) bool {
	for p := start; p+headerLen <= len(buf); p++ {
		if buf[p] != 'C' { // 记录总是以 "CHW1" 开头。
			continue
		}
		if _, _, ok := decodeRecordAt(buf, p, walMagic); ok {
			return true
		}
	}
	return false
}

// applyRecord 把一条已解码记录应用到当前内存状态。replay=true 表示来自恢复
// 重放，启用重放特有的幂等与容错规则。
func (s *Store) applyRecord(r record, replay bool) error {
	switch r.kind {
	case recGenesis:
		station, ok := decGenesis(r.payload)
		if !ok {
			return ErrCorrupt
		}
		s.st.createStation(station)
	case recInsertBatch:
		station, items, ok := decInsertBatch(r.payload)
		if !ok {
			return ErrCorrupt
		}
		stn, ok := s.st.stations[station]
		if !ok {
			return keyedErr(ErrCorrupt, "insert for unknown station %q", station)
		}
		for _, it := range items {
			stn.appendParsed(it.seq, it.data)
		}
	case recAck:
		station, rid, upto, ok := decAck(r.payload)
		if !ok {
			return ErrCorrupt
		}
		stn, ok := s.st.stations[station]
		if !ok {
			return keyedErr(ErrCorrupt, "ack for unknown station %q", station)
		}
		if _, ok := stn.readers[rid]; ok {
			if err := applyAck(stn, rid, upto); err != nil && !replay {
				return err
			}
		}
		// 已回收读者的确认在重放中直接忽略，防止已确认数据复活。
	case recHandoff:
		h, ok := decHandoff(r.payload)
		if !ok {
			return ErrCorrupt
		}
		stn, ok := s.st.stations[h.station]
		if !ok {
			return keyedErr(ErrCorrupt, "handoff for unknown station %q", h.station)
		}
		if stn.epoch >= h.newEpoch {
			return nil // 已生效：幂等跳过，绝不生成第二段交接。
		}
		applyHandoff(stn, h, s)
	case recTombstone:
		station, rid, ok := decTombstone(r.payload)
		if !ok {
			return ErrCorrupt
		}
		stn, ok := s.st.stations[station]
		if !ok {
			return keyedErr(ErrCorrupt, "tombstone for unknown station %q", station)
		}
		if rs, ok := stn.readers[rid]; ok {
			if rs.key != "" {
				delete(stn.keys, rs.key)
			}
			delete(stn.readers, rid)
		}
	case recTrim:
		station, through, ok := decTrim(r.payload)
		if !ok {
			return ErrCorrupt
		}
		stn, ok := s.st.stations[station]
		if !ok {
			return keyedErr(ErrCorrupt, "trim for unknown station %q", station)
		}
		stn.trimTo(through)
	case recDeleteStation:
		station, ok := decDeleteStation(r.payload)
		if !ok {
			return ErrCorrupt
		}
		delete(s.st.stations, station)
	default:
		return keyedErr(ErrCorrupt, "unexpected record kind %d in wal", r.kind)
	}
	return nil
}

// applyAck 实现确认规则：读者必须存在且仍属于当前代（epoch 相等）；确认位置
// 不得超过已写入的 nextSeq；进度只前进不后退。
func applyAck(stn *stationState, rid, upto uint64) error {
	rs, ok := stn.readers[rid]
	if !ok {
		return keyedErr(ErrStaleReader, "reader %d is already released", rid)
	}
	if rs.epoch != stn.epoch {
		return keyedErr(ErrStaleReader, "reader %d epoch %d superseded by %d", rid, rs.epoch, stn.epoch)
	}
	if upto > stn.nextSeq {
		return keyedErr(ErrBadRange, "ack %d beyond written seq %d", upto, stn.nextSeq)
	}
	if upto > rs.progress {
		rs.progress = upto
	}
	if upto > stn.progress {
		stn.progress = upto
	}
	return nil
}

// applyHandoff 应用一次交接：旧读者保留但确认作废；新读者成为当前领取人；
// 进度取较大者，保证不回退。
func applyHandoff(stn *stationState, h handoffData, s *Store) {
	if h.oldRID != 0 {
		if rs, ok := stn.readers[h.oldRID]; ok && h.oldProg > rs.progress {
			rs.progress = h.oldProg
		}
	}
	newRS, ok := stn.readers[h.newRID]
	if !ok {
		newRS = &readerState{id: h.newRID, station: h.station}
		stn.readers[h.newRID] = newRS
	}
	newRS.epoch = h.newEpoch
	newRS.owner = h.owner
	newRS.key = h.key
	newRS.progress = h.newProg
	if newRS.progress < stn.progress {
		newRS.progress = stn.progress
	}
	if newRS.progress > stn.progress {
		stn.progress = newRS.progress
	}
	if h.newRID >= s.st.nextReaderID {
		s.st.nextReaderID = h.newRID + 1
	}
	stn.epoch = h.newEpoch
	stn.currentReader = h.newRID
	stn.owner = h.owner
	// 幂等键只属于当前代：新一代交接后旧键失效，避免用旧键"重试"时错误地返回
	// 前一代的读者。
	stn.keys = make(map[string]uint64, 1)
	if h.key != "" {
		stn.keys[h.key] = h.newRID
	}
}

// ---- 快照写入 ----

// writeSnapshotLocked 生成快照到空闲槽：临时文件 + fsync + rename + 目录 fsync，
// 然后截断 WAL。先写快照再截断 WAL，任何一步崩溃都可从旧快照 + 完整 WAL 恢复。
//
// 快照记录逐条流式写入临时文件，不把整个快照物化到内存，因此大库做快照时的
// 额外内存是有界的（只有当前一批采集项）。进入与返回时持有 s.mu。
func (s *Store) writeSnapshotLocked() error {
	if s.wal == nil || s.syncErr != nil {
		return s.syncErr
	}
	txn := s.maxTxn
	slot := (s.snapStep + 1) % snapSlots
	path := filepath.Join(s.dir, snapFileName(slot))
	tmp := path + snapTmpSuffix
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	werr := s.streamSnapshotLocked(f, txn)
	if werr == nil {
		werr = f.Sync()
	}
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		os.Remove(tmp)
		return werr
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := syncDir(s.dir); err != nil {
		return err
	}
	s.cursorTxn = txn
	s.snapStep = slot
	// 截断失败（未复位 WAL）不影响正确性：重开会跳过 txn <= cursorTxn 的记录。
	if err := s.wal.reset(); err == nil {
		s.bytesSinceSnap = 0
	} else {
		s.bytesSinceSnap = s.wal.size()
	}
	return nil
}

// streamSnapshotLocked 把当前状态按记录顺序写入 w。每工位只写仍可消费的项
// （seq >= trim），因此快照大小与存活数据量成正比，而不是与历史总量成正比。
func (s *Store) streamSnapshotLocked(w io.Writer, txn uint64) error {
	write := func(kind byte, payload []byte) error {
		_, err := w.Write(encodeRecord(snapMagic, record{txn: txn, kind: kind, payload: payload}))
		return err
	}
	if err := write(recSnapMeta, encSnapMeta(s.st.nextReaderID)); err != nil {
		return err
	}
	names := make([]string, 0, len(s.st.stations))
	for name := range s.st.stations {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		stn := s.st.stations[name]
		if err := write(recSnapGenesis, encSnapGenesis(snapGenesis{
			station: stn.name,
			epoch:   stn.epoch, curRID: stn.currentReader,
			nextSeq: stn.nextSeq, progress: stn.progress, trim: stn.trim,
		})); err != nil {
			return err
		}
		for _, k := range sortedKeys(stn.keys) {
			if err := write(recSnapKey, encSnapKey(stn.name, stn.keys[k], k)); err != nil {
				return err
			}
		}
		for _, rid := range sortedReaderIDs(stn.readers) {
			rs := stn.readers[rid]
			if err := write(recSnapReader, encSnapReader(stn.name, rs.id, rs.epoch, rs.progress, rs.key, rs.owner)); err != nil {
				return err
			}
		}
		// 采集项按批打包，避免每条一个记录的 29B 头开销；一批写完即可释放。
		var seqs []uint64
		var datas [][]byte
		size := 0
		flush := func() error {
			if len(seqs) == 0 {
				return nil
			}
			err := write(recInsertBatch, encInsertBatch(stn.name, seqs, datas))
			seqs = seqs[:0]
			datas = datas[:0]
			size = 0
			return err
		}
		for _, it := range stn.live() {
			d := stn.data(it)
			// 批记录编码后的 payload 必须 <= maxPayload（sizeofID 已含 4 字节长度域，
			// 加 count 的 4 字节）。
			if size+len(d)+12+sizeofID(stn.name)+4 > maxPayload && len(seqs) > 0 {
				if err := flush(); err != nil {
					return err
				}
			}
			seqs = append(seqs, it.seq)
			datas = append(datas, d)
			size += len(d) + 12
		}
		if err := flush(); err != nil {
			return err
		}
	}
	return write(recCheckpoint, nil)
}

// sortedKeys / sortedReaderIDs 返回稳定排序后的键，保证快照字节可复现。

func sortedKeys(m map[string]uint64) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}

func sortedReaderIDs(m map[uint64]*readerState) []uint64 {
	ids := make([]uint64, 0, len(m))
	for id := range m {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}
