// Package codes defines the on-disk key/value encodings shared by the WAL,
// memtable and SSTable layers.
//
// A location addresses a mark or text inside a book/volume/page:
//
//	bookID | volumeID | page | slot
//
// A user key is the location plus the entry kind (text revision vs. damage
// mark). An internal key appends a descending commit sequence so that the
// newest version of an entry sorts before older versions.
package codes

import (
	"encoding/binary"
	"errors"
	"fmt"
)

// Entry kinds.
const (
	KindText   byte = 1 // 文字校订
	KindDamage byte = 2 // 纸边缺损标记
)

// UserKeyLen is book(8)+volume(4)+page(4)+slot(4)+kind(1).
const UserKeyLen = 21

// InternalKeyLen is UserKeyLen + SeqLen.
const InternalKeyLen = UserKeyLen + 8

// SeqLen is the width of the inverted sequence suffix.
const SeqLen = 8

// MaxSeq is the largest assignable commit sequence.
const MaxSeq uint64 = 1 << 62

// UserKey is the logical identity of a versioned entry.
type UserKey struct {
	BookID   uint64
	VolumeID uint32
	Page     uint32
	Slot     uint32
	Kind     byte
}

// EncodeUserKey writes a fixed-width, lexicographically ordered location key.
func EncodeUserKey(k UserKey, out []byte) []byte {
	var buf [UserKeyLen]byte
	binary.BigEndian.PutUint64(buf[0:8], k.BookID)
	binary.BigEndian.PutUint32(buf[8:12], k.VolumeID)
	binary.BigEndian.PutUint32(buf[12:16], k.Page)
	binary.BigEndian.PutUint32(buf[16:20], k.Slot)
	buf[20] = k.Kind
	return append(out, buf[:]...)
}

// DecodeUserKey parses a UserKeyLen-prefix of b.
func DecodeUserKey(b []byte) (UserKey, error) {
	if len(b) < UserKeyLen {
		return UserKey{}, errors.New("codes: short user key")
	}
	return UserKey{
		BookID:   binary.BigEndian.Uint64(b[0:8]),
		VolumeID: binary.BigEndian.Uint32(b[8:12]),
		Page:     binary.BigEndian.Uint32(b[12:16]),
		Slot:     binary.BigEndian.Uint32(b[16:20]),
		Kind:     b[20],
	}, nil
}

// EncodeInternalKey appends an inverted sequence so that for equal user keys,
// newer versions (larger seq) sort first in ascending byte order.
func EncodeInternalKey(uk UserKey, seq uint64, out []byte) []byte {
	out = EncodeUserKey(uk, out)
	var sbuf [SeqLen]byte
	binary.BigEndian.PutUint64(sbuf[:], seq^0xFFFFFFFFFFFFFFFF)
	return append(out, sbuf[:]...)
}

// DecodeInternalKey parses a full internal key.
func DecodeInternalKey(b []byte) (uk UserKey, seq uint64, err error) {
	if len(b) < InternalKeyLen {
		return UserKey{}, 0, errors.New("codes: short internal key")
	}
	uk, err = DecodeUserKey(b)
	if err != nil {
		return UserKey{}, 0, err
	}
	seq = binary.BigEndian.Uint64(b[UserKeyLen:InternalKeyLen]) ^ 0xFFFFFFFFFFFFFFFF
	return uk, seq, nil
}

// EncodeRangeBounds returns start/end internal-key prefixes for a range scan
// over [start, end] (inclusive on both ends).
func EncodeRangeBounds(start, end UserKey) (lo, hi []byte) {
	lo = EncodeUserKey(start, nil)
	hi = EncodeUserKey(end, nil)
	// The internal key suffix is an inverted seq; an all-ones suffix is the
	// smallest possible suffix, so lo includes every version of start.
	for i := 0; i < SeqLen; i++ {
		lo = append(lo, 0xFF)
	}
	// An all-zero suffix is the largest possible suffix, so hi includes every
	// version of end when compared against whole internal keys.
	hi = append(hi, make([]byte, SeqLen)...)
	return lo, hi
}

// UserPrefix returns the fixed-width user-key prefix of an internal key.
func UserPrefix(internal []byte) []byte {
	if len(internal) < UserKeyLen {
		return internal
	}
	return internal[:UserKeyLen]
}

// SameUserKey reports whether two internal keys address the same entry.
func SameUserKey(a, b []byte) bool {
	if len(a) < UserKeyLen || len(b) < UserKeyLen {
		return false
	}
	for i := 0; i < UserKeyLen; i++ {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// Value flags.
const (
	FlagTombstone byte = 1 << 0 // entry removed (撤销的旧标记/文字)
)

// Value is the payload stored under an internal key.
type Value struct {
	Flags     byte
	AuthorID  uint64
	Revision  uint64 // 区间说明/修订版本号（应用层单调）
	Text      string // 校订后文字或标记说明
	Note      string // 区间说明
	CreatedAt int64  // unix seconds
}

// EncodeValue serializes a value with a small length-prefixed layout.
func EncodeValue(v Value) []byte {
	out := make([]byte, 0, 32+len(v.Text)+len(v.Note))
	out = append(out, v.Flags)
	var tmp [8]byte
	binary.LittleEndian.PutUint64(tmp[:], v.AuthorID)
	out = append(out, tmp[:]...)
	binary.LittleEndian.PutUint64(tmp[:], v.Revision)
	out = append(out, tmp[:]...)
	binary.LittleEndian.PutUint64(tmp[:], uint64(v.CreatedAt))
	out = append(out, tmp[:]...)
	out = appendUvar(out, uint64(len(v.Text)))
	out = append(out, v.Text...)
	out = appendUvar(out, uint64(len(v.Note)))
	out = append(out, v.Note...)
	return out
}

// DecodeValue parses a value produced by EncodeValue.
func DecodeValue(b []byte) (Value, error) {
	if len(b) < 25 {
		return Value{}, errors.New("codes: short value")
	}
	v := Value{Flags: b[0]}
	off := 1
	v.AuthorID = binary.LittleEndian.Uint64(b[off : off+8])
	off += 8
	v.Revision = binary.LittleEndian.Uint64(b[off : off+8])
	off += 8
	v.CreatedAt = int64(binary.LittleEndian.Uint64(b[off : off+8]))
	off += 8
	n, k := binary.Uvarint(b[off:])
	if k <= 0 {
		return Value{}, fmt.Errorf("codes: bad text length")
	}
	off += k
	if uint64(len(b)-off) < n {
		return Value{}, errors.New("codes: truncated text")
	}
	v.Text = string(b[off : off+int(n)])
	off += int(n)
	if off >= len(b) {
		return Value{}, errors.New("codes: missing note length")
	}
	n, k = binary.Uvarint(b[off:])
	if k <= 0 {
		return Value{}, fmt.Errorf("codes: bad note length")
	}
	off += k
	if uint64(len(b)-off) < n {
		return Value{}, errors.New("codes: truncated note")
	}
	v.Note = string(b[off : off+int(n)])
	return v, nil
}

func appendUvar(out []byte, x uint64) []byte {
	var buf [binary.MaxVarintLen64]byte
	n := binary.PutUvarint(buf[:], x)
	return append(out, buf[:n]...)
}
