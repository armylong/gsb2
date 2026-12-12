// Package coldstore 是冷库称台本地记录库。
//
// 所有持久化都落在一个 bbolt 文件里。bbolt 提供：
//   - 单写多读、跨进程文件锁（多个长期打开的独立进程可以同时打开同一个库）；
//   - 写事务 copy-on-write 并 fsync，崩溃只会回到上一个完整提交，不存在半写；
//   - 读事务拿到一致性快照，翻页期间数据即使被写事务改动，读到的仍是同一份数据。
//
// 键编码约定：
//   - 序列号 seq 为库内单调递增的提交序号，固定 8 字节大端，保证字典序即时间序；
//   - 复合键为 字段1 || 字段2 ...，字符串字段用其原始 UTF-8 字节并以 0x00 结尾
//     （业务标识不允许包含 NUL，见 validateID），数值字段定长大端。
package coldstore

import (
	"encoding/binary"
	"errors"
	"fmt"
)

// encU64 / decU64 是序列号、重量等非负整数的定长编解码。
func encU64(b []byte, v uint64) []byte {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], v)
	return append(b, buf[:]...)
}

func decU64(b []byte) uint64 {
	return binary.BigEndian.Uint64(b)
}

// encStr 追加一个以 NUL 结尾的字符串字段。
func encStr(b []byte, s string) []byte {
	b = append(b, s...)
	return append(b, 0)
}

// encI64 用于时间戳（可能为负）。
func encI64(b []byte, v int64) []byte {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], uint64(v))
	return append(b, buf[:]...)
}

func decI64(b []byte) int64 {
	return int64(binary.BigEndian.Uint64(b))
}

// u64Key / i64Key 生成独立的定长键。
func u64Key(v uint64) []byte { return encU64(nil, v) }

// boxVerKey = boxID\0 || seq。
func boxVerKey(boxID string, seq uint64) []byte {
	return encU64(encStr(nil, boxID), seq)
}

// locWKey = location\0 || seq。
func locWKey(loc string, seq uint64) []byte {
	return encU64(encStr(nil, loc), seq)
}

// splitBoxVerKey 拆分 boxVerKey，返回 boxID 与 seq。
func splitBoxVerKey(k []byte) (string, uint64) {
	i := indexNUL(k)
	if i < 0 || len(k) != i+1+8 {
		panic(fmt.Sprintf("coldstore: 非法 box 版本键 %x", k))
	}
	return string(k[:i]), decU64(k[i+1:])
}

// splitLocWKey 拆分 locWKey，返回库位与 seq。
func splitLocWKey(k []byte) (string, uint64) {
	i := indexNUL(k)
	if i < 0 || len(k) != i+1+8 {
		panic(fmt.Sprintf("coldstore: 非法库位重量键 %x", k))
	}
	return string(k[:i]), decU64(k[i+1:])
}

// prefixOf 返回复合键中的字符串前缀（含结尾 NUL），用于 cursor 定位。
func prefixOf(s string) []byte { return encStr(nil, s) }

func indexNUL(b []byte) int {
	for i, c := range b {
		if c == 0 {
			return i
		}
	}
	return -1
}

// validateID 校验业务标识：非空、无 NUL、长度受限。
// NUL 会破坏复合键的前缀结构，因此在入口处统一拒绝。
func validateID(kind, id string) error {
	if id == "" {
		return fmt.Errorf("%w: %s 不能为空", ErrInvalidRequest, kind)
	}
	if len(id) > 256 {
		return fmt.Errorf("%w: %s 长度超过 256", ErrInvalidRequest, kind)
	}
	for i := 0; i < len(id); i++ {
		if id[i] == 0 {
			return fmt.Errorf("%w: %s 不能包含 NUL 字节", ErrInvalidRequest, kind)
		}
	}
	return nil
}

var errShortValue = errors.New("coldstore: 持久化值长度不足，数据可能损坏")
