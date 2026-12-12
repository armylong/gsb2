package milllog

import (
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
)

// 班组状态事件帧（groups.log）：
//
//	magic(4)="MLGR" ver(1) kind(1) nameLen(2) payloadLen(4)
//	name(nameLen) payload(payloadLen) crc32(4)
//
// kind=1 注册（无 payload）；kind=2 确认，payload=seq(8)；kind=3 删除
// （无 payload）；kind=4 快照状态，payload=watermark(8)+npending(4)+
// 每个 pending 的 seq(8)。快照帧直接恢复班组的连续水位与全部缺口，
// 不依赖事件先后顺序。
var groupMagic = [4]byte{'M', 'L', 'G', 'R'}

const (
	groupEventVersion byte = 1
	kindRegister      byte = 1
	kindConfirm       byte = 2
	kindDelete        byte = 3
	kindState         byte = 4

	groupFixedHeader = 12
	groupSnapshotMax = 4 << 20 // 事件日志超过 4MiB 就压一次快照
)

type groupState struct {
	registered bool
	watermark  uint64          // 连续确认高水位
	pending    map[uint64]bool // 已确认但尚未连续的缺口（收到确认 ≠ 可推进）
}

func newGroupState() *groupState {
	return &groupState{pending: make(map[uint64]bool)}
}

type groupStore struct {
	path       string
	snapPath   string
	tmpSnap    string
	f          *os.File
	size       int64
	groups     map[string]*groupState
	pendingCap int
	doSync     bool
}

func openGroupStore(dir string, pendingCap int, doSync bool) (*groupStore, error) {
	path := filepath.Join(dir, "groups.log")
	snapPath := filepath.Join(dir, "groups.snap")
	gs := &groupStore{
		path:       path,
		snapPath:   snapPath,
		tmpSnap:    filepath.Join(dir, "groups.snap.tmp"),
		groups:     make(map[string]*groupState),
		pendingCap: pendingCap,
		doSync:     doSync,
	}
	if err := gs.loadSnapshot(); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	gs.f = f
	if err := gs.replay(); err != nil {
		f.Close()
		return nil, err
	}
	return gs, nil
}

// loadSnapshot 读取快照；快照以原子改名发布，读到撕裂文件直接忽略
// （上一个 groups.log 还在，重放即可追上）。
func (gs *groupStore) loadSnapshot() error {
	f, err := os.Open(gs.snapPath)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	buf := make([]byte, info.Size())
	if _, err := io.ReadFull(f, buf); err != nil {
		return err
	}
	off := 0
	for off < len(buf) {
		frame, n, err := decodeGroupFrame(buf[off:])
		if err != nil {
			// 快照尾部损坏：保留此前已成功解码的状态，而不是整体作废，
			// 避免与"事件日志已截断"叠加时丢失全部班组状态。
			break
		}
		gs.applyFrame(frame)
		off += n
	}
	return nil
}

type groupFrame struct {
	kind      byte
	name      string
	seq       uint64
	watermark uint64   // kindState
	pending   []uint64 // kindState
}

func decodeGroupFrame(buf []byte) (groupFrame, int, error) {
	if len(buf) < groupFixedHeader+4 {
		return groupFrame{}, 0, io.ErrUnexpectedEOF
	}
	var magic [4]byte
	copy(magic[:], buf[0:4])
	if magic != groupMagic {
		return groupFrame{}, 0, errFrameMagic
	}
	if buf[4] != groupEventVersion {
		return groupFrame{}, 0, errFrameVersion
	}
	kind := buf[5]
	nameLen := int(binary.BigEndian.Uint16(buf[6:8]))
	payloadLen := int(binary.BigEndian.Uint32(buf[8:12]))
	total := groupFixedHeader + nameLen + payloadLen + 4
	if total > len(buf) {
		return groupFrame{}, 0, io.ErrUnexpectedEOF
	}
	wantCRC := binary.BigEndian.Uint32(buf[total-4 : total])
	if crc32.Checksum(buf[:total-4], crcTable) != wantCRC {
		return groupFrame{}, 0, errFrameCRC
	}
	payOff := groupFixedHeader + nameLen
	name := string(buf[groupFixedHeader:payOff])
	fr := groupFrame{kind: kind, name: name}
	switch kind {
	case kindConfirm:
		if payloadLen >= 8 {
			fr.seq = binary.BigEndian.Uint64(buf[payOff:])
		}
	case kindState:
		if payloadLen < 12 {
			return groupFrame{}, 0, errFramePayload
		}
		fr.watermark = binary.BigEndian.Uint64(buf[payOff:])
		n := int(binary.BigEndian.Uint32(buf[payOff+8:]))
		if 12+8*n != payloadLen {
			return groupFrame{}, 0, errFramePayload
		}
		fr.pending = make([]uint64, n)
		for i := 0; i < n; i++ {
			fr.pending[i] = binary.BigEndian.Uint64(buf[payOff+12+8*i:])
		}
	}
	return fr, total, nil
}

// encodeStateFrame 编码班组快照状态帧（kindState）。
func encodeStateFrame(name string, watermark uint64, pending []uint64) ([]byte, error) {
	if len(name) > 0xFFFF {
		return nil, errFrameDedup
	}
	payloadLen := 12 + 8*len(pending)
	total := groupFixedHeader + len(name) + payloadLen + 4
	buf := make([]byte, total)
	copy(buf[0:4], groupMagic[:])
	buf[4] = groupEventVersion
	buf[5] = kindState
	binary.BigEndian.PutUint16(buf[6:8], uint16(len(name)))
	binary.BigEndian.PutUint32(buf[8:12], uint32(payloadLen))
	pos := groupFixedHeader
	pos += copy(buf[pos:], name)
	binary.BigEndian.PutUint64(buf[pos:], watermark)
	binary.BigEndian.PutUint32(buf[pos+8:], uint32(len(pending)))
	pos += 12
	for _, s := range pending {
		binary.BigEndian.PutUint64(buf[pos:], s)
		pos += 8
	}
	csum := crc32.Checksum(buf[:pos], crcTable)
	binary.BigEndian.PutUint32(buf[pos:], csum)
	return buf, nil
}

func encodeGroupFrame(kind byte, name string, seq uint64) ([]byte, error) {
	if len(name) > 0xFFFF {
		return nil, errFrameDedup
	}
	payloadLen := 0
	if kind == kindConfirm {
		payloadLen = 8
	}
	total := groupFixedHeader + len(name) + payloadLen + 4
	buf := make([]byte, total)
	copy(buf[0:4], groupMagic[:])
	buf[4] = groupEventVersion
	buf[5] = kind
	binary.BigEndian.PutUint16(buf[6:8], uint16(len(name)))
	binary.BigEndian.PutUint32(buf[8:12], uint32(payloadLen))
	pos := groupFixedHeader
	pos += copy(buf[pos:], name)
	if kind == kindConfirm {
		binary.BigEndian.PutUint64(buf[pos:], seq)
		pos += 8
	}
	csum := crc32.Checksum(buf[:pos], crcTable)
	binary.BigEndian.PutUint32(buf[pos:], csum)
	return buf, nil
}

// replay 重放 groups.log，截断撕裂尾部。
func (gs *groupStore) replay() error {
	info, err := gs.f.Stat()
	if err != nil {
		return err
	}
	fileSize := info.Size()
	buf := make([]byte, fileSize)
	if _, err := io.ReadFull(gs.f, buf); err != nil {
		return err
	}
	off := 0
	for off < len(buf) {
		fr, n, err := decodeGroupFrame(buf[off:])
		if err != nil {
			break // 撕裂尾部
		}
		gs.applyFrame(fr)
		off += n
	}
	if int64(off) != fileSize {
		if err := gs.f.Truncate(int64(off)); err != nil {
			return err
		}
		if err := syncFile(gs.f); err != nil {
			return err
		}
	}
	gs.size = int64(off)
	return nil
}

func (gs *groupStore) applyFrame(fr groupFrame) {
	name := fr.name
	if fr.kind == kindDelete {
		delete(gs.groups, name)
		return
	}
	st, ok := gs.groups[name]
	if !ok {
		st = newGroupState()
		gs.groups[name] = st
	}
	switch fr.kind {
	case kindRegister:
		st.registered = true
	case kindConfirm:
		gs.advance(st, fr.seq)
	case kindState:
		// 快照状态：直接恢复水位与全部缺口（快照是权威状态）。
		st.registered = true
		st.watermark = fr.watermark
		st.pending = make(map[uint64]bool, len(fr.pending))
		for _, s := range fr.pending {
			st.pending[s] = true
		}
	}
}

// advance 把一次确认并入连续高水位；非连续的先放进 pending 缺口集合。
// 水位只能在"前面所有位置都确认过"时推进——确认号跳格不会让中间
// 没交付的记录被当作已阅览。
func (gs *groupStore) advance(st *groupState, seq uint64) {
	if seq <= st.watermark {
		return
	}
	if seq == st.watermark+1 {
		st.watermark = seq
		for st.pending[st.watermark+1] {
			delete(st.pending, st.watermark+1)
			st.watermark++
		}
		return
	}
	st.pending[seq] = true
}

func (gs *groupStore) appendEvent(kind byte, name string, seq uint64, hook func()) error {
	frame, err := encodeGroupFrame(kind, name, seq)
	if err != nil {
		return err
	}
	if hook != nil && len(frame) > 2 {
		// 先写一半并落盘再崩溃，稳定复现撕裂事件。
		half := len(frame) / 2
		if _, err := gs.f.WriteAt(frame[:half], gs.size); err != nil {
			return err
		}
		_ = syncFile(gs.f)
		hook()
		if _, err := gs.f.WriteAt(frame[half:], gs.size+int64(half)); err != nil {
			return err
		}
	} else {
		if _, err := gs.f.WriteAt(frame, gs.size); err != nil {
			return err
		}
	}
	if gs.doSync {
		if err := syncFile(gs.f); err != nil {
			return err
		}
	}
	gs.size += int64(len(frame))
	gs.applyFrame(groupFrame{kind: kind, name: name, seq: seq})
	if gs.size >= groupSnapshotMax {
		return gs.compact()
	}
	return nil
}

// compact 把当前全部班组状态写成快照并原子发布，然后清空事件日志。
func (gs *groupStore) compact() error {
	tmp, err := os.OpenFile(gs.tmpSnap, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	// 名字排序，保证快照内容确定。
	names := make([]string, 0, len(gs.groups))
	for name, st := range gs.groups {
		if st.registered {
			names = append(names, name)
		}
	}
	sortStrings(names)
	for _, name := range names {
		st := gs.groups[name]
		pending := make([]uint64, 0, len(st.pending))
		for s := range st.pending {
			pending = append(pending, s)
		}
		sortU64(pending)
		// 每个班组一个状态帧：连续水位 + 全部缺口，重放直接还原，
		// 不依赖事件先后顺序。
		fr, err := encodeStateFrame(name, st.watermark, pending)
		if err != nil {
			tmp.Close()
			return err
		}
		if _, err := tmp.Write(fr); err != nil {
			tmp.Close()
			return err
		}
	}
	if err := syncFile(tmp); err != nil {
		tmp.Close()
		return err
	}
	tmp.Close()
	if err := os.Rename(gs.tmpSnap, gs.snapPath); err != nil {
		return err
	}
	if err := syncDir(filepath.Dir(gs.snapPath)); err != nil {
		return err
	}
	if err := gs.f.Truncate(0); err != nil {
		return err
	}
	if gs.doSync {
		if err := syncFile(gs.f); err != nil {
			return err
		}
	}
	gs.size = 0
	// 快照已包含水位和全部 pending 缺口，内存状态保持不变；
	// 事件日志归零后，后续确认在同一状态上继续累积。
	return nil
}

func (gs *groupStore) minWatermark() uint64 {
	min := uint64(0)
	first := true
	for _, st := range gs.groups {
		if !st.registered {
			continue
		}
		if first || st.watermark < min {
			min = st.watermark
			first = false
		}
	}
	if first {
		return 0
	}
	return min
}

func (gs *groupStore) close() error { return gs.f.Close() }
