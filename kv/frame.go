package kv

import (
	"encoding/binary"
	"errors"
	"hash"
	"hash/crc32"
	"sync"
)

// 磁盘帧格式（全部大端序）：
//
//	+--------+----------+------+-------------+---------+
//	| magic4 | length4  | type1|  payload    |  crc32  |
//	+--------+----------+------+-------------+---------+
//	                  length = len(type)+len(payload)
//
// CRC32 (IEEE) 覆盖 length、type 与 payload，即 magic 之后、crc 之前的全部字节。
// magic 让扫描器在遇到半写 / 位翻转后可以重新对齐到下一条完整记录。
const (
	frameMagic   uint32 = 0x4B564547 // "KVEG"
	frameHdrSize        = 4 + 4 + 1  // magic + length + type
	frameCRCSize        = 4
	// maxFramePayload 单条记录上限（type+payload），防止损坏的长度字段导致巨量分配。
	maxFramePayload = 256 * 1024 * 1024
)

// 帧类型。
const (
	recBegin    byte = 1 // 事务开始（可选，恢复时仅用于诊断）
	recPut      byte = 2 // 写：seq(8) txnID(8) keyLen(4) key valLen(4) val
	recDel      byte = 3 // 删：seq(8) txnID(8) keyLen(4) key
	recCommit   byte = 4 // 提交：txnID(8)
	recAbort    byte = 5 // 回滚：txnID(8)
	recSnapPut  byte = 6 // 压缩快照写：seq(8) keyLen(4) key valLen(4) val
	recSnapDel  byte = 7 // 压缩快照删（墓碑）：seq(8) keyLen(4) key
	recSnapMark byte = 8 // 快照边界标记：snapID(8)
)

var (
	errFrameTruncated = errors.New("kv: truncated frame")
	errFrameCRC       = errors.New("kv: frame checksum mismatch")
	errFrameLength    = errors.New("kv: invalid frame length")
)

var crcPool = sync.Pool{
	New: func() any { return crc32.NewIEEE() },
}

// encodeFrame 把 type+payload 编码为完整帧，返回的字节块只被调用方短暂持有。
func encodeFrame(typ byte, payload []byte) []byte {
	if len(payload)+1 > maxFramePayload {
		// 调用方已在上层做尺寸校验，这里是最后一道防线。
		panic(errFrameLength)
	}
	total := frameHdrSize + len(payload) + frameCRCSize
	buf := make([]byte, total)
	binary.BigEndian.PutUint32(buf[0:4], frameMagic)
	binary.BigEndian.PutUint32(buf[4:8], uint32(len(payload)+1))
	buf[8] = typ
	copy(buf[9:], payload)

	h := crcPool.Get().(hash.Hash32)
	h.Reset()
	h.Write(buf[4 : total-4])
	binary.BigEndian.PutUint32(buf[total-4:], h.Sum32())
	crcPool.Put(h)
	return buf
}

// ---- 各记录类型的 payload 编解码 ----

func encodePutPayload(seq, txnID uint64, key, val []byte) []byte {
	p := make([]byte, 8+8+4+len(key)+4+len(val))
	binary.BigEndian.PutUint64(p[0:8], seq)
	binary.BigEndian.PutUint64(p[8:16], txnID)
	binary.BigEndian.PutUint32(p[16:20], uint32(len(key)))
	copy(p[20:20+len(key)], key)
	off := 20 + len(key)
	binary.BigEndian.PutUint32(p[off:off+4], uint32(len(val)))
	copy(p[off+4:], val)
	return p
}

func encodeDelPayload(seq, txnID uint64, key []byte) []byte {
	p := make([]byte, 8+8+4+len(key))
	binary.BigEndian.PutUint64(p[0:8], seq)
	binary.BigEndian.PutUint64(p[8:16], txnID)
	binary.BigEndian.PutUint32(p[16:20], uint32(len(key)))
	copy(p[20:], key)
	return p
}

func encodeSnapPutPayload(seq uint64, key, val []byte) []byte {
	p := make([]byte, 8+4+len(key)+4+len(val))
	binary.BigEndian.PutUint64(p[0:8], seq)
	binary.BigEndian.PutUint32(p[8:12], uint32(len(key)))
	copy(p[12:12+len(key)], key)
	off := 12 + len(key)
	binary.BigEndian.PutUint32(p[off:off+4], uint32(len(val)))
	copy(p[off+4:], val)
	return p
}

func encodeSnapDelPayload(seq uint64, key []byte) []byte {
	p := make([]byte, 8+4+len(key))
	binary.BigEndian.PutUint64(p[0:8], seq)
	binary.BigEndian.PutUint32(p[8:12], uint32(len(key)))
	copy(p[12:], key)
	return p
}

func encodeUint64Payload(v uint64) []byte {
	p := make([]byte, 8)
	binary.BigEndian.PutUint64(p, v)
	return p
}

// mutation 是一条已解析的事务变更记录。
type mutation struct {
	seq   uint64
	txnID uint64
	key   []byte
	val   []byte // nil 表示删除
	del   bool
}

// decodeMutation 解析 recPut / recDel 的 payload，返回的切片从入参拷贝，
// 调用方可以长期持有（恢复路径需要把未提交事务缓存在内存里）。
func decodeMutation(typ byte, p []byte) (mutation, error) {
	if len(p) < 20 {
		return mutation{}, errFrameTruncated
	}
	m := mutation{
		seq:   binary.BigEndian.Uint64(p[0:8]),
		txnID: binary.BigEndian.Uint64(p[8:16]),
		del:   typ == recDel,
	}
	klen := int(binary.BigEndian.Uint32(p[16:20]))
	if 20+klen > len(p) {
		return mutation{}, errFrameTruncated
	}
	m.key = append([]byte(nil), p[20:20+klen]...)
	if typ == recPut {
		off := 20 + klen
		if off+4 > len(p) {
			return mutation{}, errFrameTruncated
		}
		vlen := int(binary.BigEndian.Uint32(p[off : off+4]))
		if off+4+vlen != len(p) {
			return mutation{}, errFrameTruncated
		}
		m.val = append([]byte(nil), p[off+4:]...)
	}
	return m, nil
}

// snapEntry 是一条已解析的快照记录。
type snapEntry struct {
	seq uint64
	key []byte
	val []byte // nil 表示墓碑
	del bool
}

func decodeSnapEntry(typ byte, p []byte) (snapEntry, error) {
	if len(p) < 12 {
		return snapEntry{}, errFrameTruncated
	}
	e := snapEntry{
		seq: binary.BigEndian.Uint64(p[0:8]),
		del: typ == recSnapDel,
	}
	klen := int(binary.BigEndian.Uint32(p[8:12]))
	if 12+klen != len(p) && typ == recSnapDel {
		return snapEntry{}, errFrameTruncated
	}
	if typ == recSnapDel {
		if 12+klen != len(p) {
			return snapEntry{}, errFrameTruncated
		}
		e.key = append([]byte(nil), p[12:]...)
		return e, nil
	}
	if 12+klen+4 > len(p) {
		return snapEntry{}, errFrameTruncated
	}
	e.key = append([]byte(nil), p[12:12+klen]...)
	off := 12 + klen
	vlen := int(binary.BigEndian.Uint32(p[off : off+4]))
	if off+4+vlen != len(p) {
		return snapEntry{}, errFrameTruncated
	}
	e.val = append([]byte(nil), p[off+4:]...)
	return e, nil
}
