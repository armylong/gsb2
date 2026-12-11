package handoff

import (
	"encoding/binary"
	"hash/crc32"
)

// 磁盘格式
//
// 一个存储目录 = 一个 Store（独占 flock）。目录内容：
//
//	lock             flock 独占锁
//	wal              预写日志：append-only 记录段，尾部可能有断电残片
//	snapshot_1/2     快照（双槽交替写），必须以 recCheckpoint 结尾
//	snapshot_*.tmp   快照提交临时文件；崩溃残留会在 Open 时删除
//
// 多字节整数一律小端。
//
// 记录布局（WAL 与快照同构）：
//
//	magic   4B  "CHW1"（WAL）或 "CHS1"（快照）
//	txn     8B  事务号
//	kind    1B
//	aux     8B  随 kind 变化
//	plen    4B  payload 字节数（<= maxPayload）
//	payload plen
//	crc     4B  对 magic..payload 计算 CRC-32C
//
// 一条记录是否完整落盘只由它自己的 CRC 判定。恢复时从头顺序解码，遇到第一条
// 不完整或 CRC 不符的记录即停止，其后字节视为断电残片并被截断。
//
// 幂等性：
//   - handoff 记录带 oldEpoch/newEpoch/key：重放时若工位 epoch 已 >= newEpoch，
//     跳过该记录；重启后按同一 key 再次 Handoff 会命中 key，返回原 Reader，
//     不追加第二条交接记录。
//   - tombstone 记录带 readerID；readerID 永不复用，重放只移除该读者。
//   - trim 记录带清理水位；重放只前进不后退，已清理数据不会从旧快照复活。

// groupFinalBit 设在记录头 aux 的最高位，标记"同一事务的最后一条记录"。
// 一个事务可拆成多条 WAL 记录（例如大批量 AppendBatch 按 maxPayload 切分）；
// 恢复时只应用见到 final 标记的完整组，尾组残缺则连同其后字节一起截断，保证
// 事务级原子性。
const groupFinalBit = uint64(1) << 63

const (
	walMagic  = "CHW1"
	snapMagic = "CHS1"

	headerLen  = 25
	maxPayload = 2 << 20 // 单条记录 payload 上限
	// maxItemData 是单条采集项数据上限。
	maxItemData = 1 << 20
	// maxNameLen 是工位名、领取人、幂等键的长度上限。它们出现在交接记录与快照
	// 中；若不设限，超长字段会生成超过 maxPayload 的记录，重开时会被当作尾部
	// 残片丢弃，等于静默丢失已确认的交接。
	maxNameLen = 512

	snapPrefix    = "snapshot_"
	snapTmpSuffix = ".tmp"
	walName       = "wal"
	lockName      = "lock"
	snapSlots     = 2
)

const (
	recGenesis       byte = 1  // 创建工位
	recInsertBatch   byte = 2  // 追加采集项（一条可含多项）
	recAck           byte = 3  // 确认读到的位置
	recHandoff       byte = 4  // 交接
	recTombstone     byte = 5  // 释放/回收读者
	recTrim          byte = 6  // 清理已消费前缀
	recDeleteStation byte = 7  // 删除工位
	recSnapMeta      byte = 20 // 快照：nextReaderID
	recSnapGenesis   byte = 21 // 快照：工位元数据
	recSnapReader    byte = 22 // 快照：读者进度/归属/幂等键
	recSnapKey       byte = 24 // 快照：交接幂等键 -> readerID
	recCheckpoint    byte = 23 // 快照：提交标记（文件最后一条）
)

type record struct {
	txn     uint64
	kind    byte
	aux     uint64
	payload []byte
}

func encodeRecord(magic string, r record) []byte {
	n := headerLen + len(r.payload) + 4
	b := make([]byte, n)
	copy(b[0:4], magic)
	binary.LittleEndian.PutUint64(b[4:], r.txn)
	b[12] = r.kind
	binary.LittleEndian.PutUint64(b[13:], r.aux)
	binary.LittleEndian.PutUint32(b[21:], uint32(len(r.payload)))
	copy(b[headerLen:], r.payload)
	sum := crc32.Update(0, crcTable, b[:headerLen])
	sum = crc32.Update(sum, crcTable, r.payload)
	binary.LittleEndian.PutUint32(b[headerLen+len(r.payload):], sum)
	return b
}

// decodeRecordAt 解码 data[off:] 处的一条记录。ok=false 表示不完整或 CRC 不符。
func decodeRecordAt(data []byte, off int, magic string) (record, int, bool) {
	if off+headerLen > len(data) || string(data[off:off+4]) != magic {
		return record{}, 0, false
	}
	plen := int(binary.LittleEndian.Uint32(data[off+21:]))
	if plen < 0 || plen > maxPayload || off+headerLen+plen+4 > len(data) {
		return record{}, 0, false
	}
	body := data[off+headerLen : off+headerLen+plen]
	want := binary.LittleEndian.Uint32(data[off+headerLen+plen:])
	got := crc32.Update(0, crcTable, data[off:off+headerLen])
	got = crc32.Update(got, crcTable, body)
	if got != want {
		return record{}, 0, false
	}
	return record{
		txn:     binary.LittleEndian.Uint64(data[off+4:]),
		kind:    data[off+12],
		aux:     binary.LittleEndian.Uint64(data[off+13:]),
		payload: body,
	}, headerLen + plen + 4, true
}

var crcTable = crc32.MakeTable(crc32.Castagnoli)

// ---- 基础编解码 ----

func put2(b []byte, v uint16) { binary.LittleEndian.PutUint16(b, v) }
func put4(b []byte, v uint32) { binary.LittleEndian.PutUint32(b, v) }
func put8(b []byte, v uint64) { binary.LittleEndian.PutUint64(b, v) }
func get2(b []byte) uint16    { return binary.LittleEndian.Uint16(b) }
func get4(b []byte) uint32    { return binary.LittleEndian.Uint32(b) }
func get8(b []byte) uint64    { return binary.LittleEndian.Uint64(b) }

// 所有记录的 payload 以工位名字符串开头：idLen(4) id。
func appendID(p []byte, id string) []byte {
	p = append(p, 0, 0, 0, 0)
	put4(p[len(p)-4:], uint32(len(id)))
	return append(p, id...)
}

func readID(p []byte) (id string, rest []byte, ok bool) {
	if len(p) < 4 {
		return "", nil, false
	}
	n := int(get4(p[0:]))
	if n < 0 || 4+n > len(p) {
		return "", nil, false
	}
	return string(p[4 : 4+n]), p[4+n:], true
}

// recGenesis: id
func encGenesis(id string) []byte { return appendID(nil, id) }

func decGenesis(p []byte) (id string, ok bool) {
	id, rest, ok := readID(p)
	return id, ok && len(rest) == 0
}

// recInsertBatch: id count(4) then count × [seq(8) len(4) data]
func encInsertBatch(id string, seqs []uint64, datas [][]byte) []byte {
	p := appendID(nil, id)
	p = append(p, 0, 0, 0, 0)
	put4(p[len(p)-4:], uint32(len(seqs)))
	for i := range seqs {
		hdr := make([]byte, 12)
		put8(hdr, seqs[i])
		put4(hdr[8:], uint32(len(datas[i])))
		p = append(p, hdr...)
		p = append(p, datas[i]...)
	}
	return p
}

type insertItem struct {
	seq  uint64
	data []byte
}

func decInsertBatch(p []byte) (id string, items []insertItem, ok bool) {
	id, p, ok = readID(p)
	if !ok || len(p) < 4 {
		return "", nil, false
	}
	count := int(get4(p[0:]))
	p = p[4:]
	items = make([]insertItem, 0, count)
	for i := 0; i < count; i++ {
		if len(p) < 12 {
			return "", nil, false
		}
		seq := get8(p)
		n := int(get4(p[8:]))
		if n < 0 || len(p) < 12+n {
			return "", nil, false
		}
		items = append(items, insertItem{seq: seq, data: p[12 : 12+n]})
		p = p[12+n:]
	}
	if len(p) != 0 {
		return "", nil, false
	}
	return id, items, true
}

// recAck: id rid(8) upto(8)
func encAck(id string, rid, upto uint64) []byte {
	p := appendID(nil, id)
	b := make([]byte, 16)
	put8(b, rid)
	put8(b[8:], upto)
	return append(p, b...)
}

func decAck(p []byte) (id string, rid, upto uint64, ok bool) {
	id, p, ok = readID(p)
	if !ok || len(p) != 16 {
		return "", 0, 0, false
	}
	return id, get8(p), get8(p[8:]), true
}

// recHandoff: id oldEpoch(8) newEpoch(8) oldRID(8) newRID(8) oldProg(8) newProg(8)
// ownerLen(4) keyLen(4) owner key
type handoffData struct {
	station            string
	oldEpoch, newEpoch uint64
	oldRID, newRID     uint64
	oldProg, newProg   uint64
	owner, key         string
}

func encHandoff(h handoffData) []byte {
	p := appendID(nil, h.station)
	b := make([]byte, 48+8+len(h.owner)+len(h.key))
	put8(b[0:], h.oldEpoch)
	put8(b[8:], h.newEpoch)
	put8(b[16:], h.oldRID)
	put8(b[24:], h.newRID)
	put8(b[32:], h.oldProg)
	put8(b[40:], h.newProg)
	put4(b[48:], uint32(len(h.owner)))
	put4(b[52:], uint32(len(h.key)))
	copy(b[56:], h.owner)
	copy(b[56+len(h.owner):], h.key)
	return append(p, b...)
}

func decHandoff(p []byte) (h handoffData, ok bool) {
	h.station, p, ok = readID(p)
	if !ok || len(p) < 56 {
		return h, false
	}
	h.oldEpoch = get8(p[0:])
	h.newEpoch = get8(p[8:])
	h.oldRID = get8(p[16:])
	h.newRID = get8(p[24:])
	h.oldProg = get8(p[32:])
	h.newProg = get8(p[40:])
	on := int(get4(p[48:]))
	kn := int(get4(p[52:]))
	if on < 0 || kn < 0 || 56+on+kn != len(p) {
		return h, false
	}
	h.owner = string(p[56 : 56+on])
	h.key = string(p[56+on:])
	return h, true
}

// recTombstone: id rid(8)
func encTombstone(id string, rid uint64) []byte {
	p := appendID(nil, id)
	b := make([]byte, 8)
	put8(b, rid)
	return append(p, b...)
}

func decTombstone(p []byte) (id string, rid uint64, ok bool) {
	id, p, ok = readID(p)
	if !ok || len(p) != 8 {
		return "", 0, false
	}
	return id, get8(p), true
}

// recTrim: id through(8)
func encTrim(id string, through uint64) []byte {
	p := appendID(nil, id)
	b := make([]byte, 8)
	put8(b, through)
	return append(p, b...)
}

func decTrim(p []byte) (id string, through uint64, ok bool) {
	id, p, ok = readID(p)
	if !ok || len(p) != 8 {
		return "", 0, false
	}
	return id, get8(p), true
}

// recDeleteStation: id
func encDeleteStation(id string) []byte { return appendID(nil, id) }

func decDeleteStation(p []byte) (id string, ok bool) {
	id, rest, ok := readID(p)
	return id, ok && len(rest) == 0
}

// recSnapMeta: nextReaderID(8)
func encSnapMeta(nextReaderID uint64) []byte {
	b := make([]byte, 8)
	put8(b, nextReaderID)
	return b
}

// recSnapGenesis: id epoch(8) curRID(8) nextSeq(8) progress(8) trim(8)
type snapGenesis struct {
	station           string
	epoch, curRID     uint64
	nextSeq, progress uint64
	trim              uint64
}

func encSnapGenesis(g snapGenesis) []byte {
	p := appendID(nil, g.station)
	b := make([]byte, 40)
	put8(b[0:], g.epoch)
	put8(b[8:], g.curRID)
	put8(b[16:], g.nextSeq)
	put8(b[24:], g.progress)
	put8(b[32:], g.trim)
	return append(p, b...)
}

func decSnapGenesis(p []byte) (g snapGenesis, ok bool) {
	g.station, p, ok = readID(p)
	if !ok || len(p) != 40 {
		return g, false
	}
	g.epoch = get8(p[0:])
	g.curRID = get8(p[8:])
	g.nextSeq = get8(p[16:])
	g.progress = get8(p[24:])
	g.trim = get8(p[32:])
	return g, true
}

// recSnapReader: id rid(8) epoch(8) progress(8) keyLen(4) ownerLen(4) key owner
func encSnapReader(station string, rid, epoch, progress uint64, key, owner string) []byte {
	p := appendID(nil, station)
	b := make([]byte, 32+len(key)+len(owner))
	put8(b[0:], rid)
	put8(b[8:], epoch)
	put8(b[16:], progress)
	put4(b[24:], uint32(len(key)))
	put4(b[28:], uint32(len(owner)))
	copy(b[32:], key)
	copy(b[32+len(key):], owner)
	return append(p, b...)
}

func decSnapReader(p []byte) (station string, rid, epoch, progress uint64, key, owner string, ok bool) {
	station, p, ok = readID(p)
	if !ok || len(p) < 28 {
		return "", 0, 0, 0, "", "", false
	}
	rid = get8(p[0:])
	epoch = get8(p[8:])
	progress = get8(p[16:])
	kn := int(get4(p[24:]))
	on := int(get4(p[28:]))
	if kn < 0 || on < 0 || 32+kn+on != len(p) {
		return "", 0, 0, 0, "", "", false
	}
	return station, rid, epoch, progress, string(p[32 : 32+kn]), string(p[32+kn:]), true
}

// recSnapKey: id rid(8) keyLen(4) key
func encSnapKey(station string, rid uint64, key string) []byte {
	p := appendID(nil, station)
	b := make([]byte, 12+len(key))
	put8(b[0:], rid)
	put4(b[8:], uint32(len(key)))
	copy(b[12:], key)
	return append(p, b...)
}

func decSnapKey(p []byte) (station string, rid uint64, key string, ok bool) {
	station, p, ok = readID(p)
	if !ok || len(p) < 12 {
		return "", 0, "", false
	}
	rid = get8(p[0:])
	n := int(get4(p[8:]))
	if n < 0 || 12+n != len(p) {
		return "", 0, "", false
	}
	return station, rid, string(p[12:]), true
}

// handoffAux 把老/新 epoch 打包进记录头 aux，便于日志工具快速识别。
func handoffAux(oldEpoch, newEpoch uint64) uint64 {
	return oldEpoch<<32 | (newEpoch & 0xffffffff)
}

// sizeofID 返回 appendID 编码后的字节数（不含 id 内容）。
func sizeofID(id string) int { return 4 + len(id) }
