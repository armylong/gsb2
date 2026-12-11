package transitstore

import (
	"encoding/binary"
	"errors"
	"fmt"
)

// 值类型标记，与键前缀正交。
const (
	valStop  byte = 1
	valRoute byte = 2
	valConn  byte = 3
)

// 编码规则：首字节类型标记，其后为类型专属的紧凑二进制结构。
// 字符串一律以 uint16 长度前缀 + UTF-8 字节承载。

func encString(dst []byte, s string) []byte {
	if len(s) > 0xFFFF {
		panic("transitstore: string too long")
	}
	var l [2]byte
	binary.BigEndian.PutUint16(l[:], uint16(len(s)))
	dst = append(dst, l[:]...)
	return append(dst, s...)
}

func decString(buf []byte) (string, int, error) {
	if len(buf) < 2 {
		return "", 0, errors.New("short string header")
	}
	n := int(binary.BigEndian.Uint16(buf[:2]))
	if len(buf) < 2+n {
		return "", 0, errors.New("truncated string")
	}
	return string(buf[2 : 2+n]), 2 + n, nil
}

func encodeStop(s Stop) []byte {
	dst := []byte{valStop}
	dst = encString(dst, s.Name)
	var flag byte
	if s.Removed {
		flag = 1
	}
	dst = append(dst, flag)
	return dst
}

func decodeStop(v []byte) (Stop, error) {
	if len(v) < 1 || v[0] != valStop {
		return Stop{}, errors.New("bad stop value")
	}
	name, n, err := decString(v[1:])
	if err != nil {
		return Stop{}, err
	}
	pos := 1 + n
	if len(v) < pos+1 {
		return Stop{}, errors.New("short stop value")
	}
	return Stop{Name: name, Removed: v[pos] == 1}, nil
}

func encodeRoute(r Route) []byte {
	dst := []byte{valRoute}
	dst = encString(dst, r.Name)
	if len(r.StopIDs) > 0xFFFFFFFF {
		panic("transitstore: too many stops in route")
	}
	var cnt [4]byte
	binary.BigEndian.PutUint32(cnt[:], uint32(len(r.StopIDs)))
	dst = append(dst, cnt[:]...)
	for _, id := range r.StopIDs {
		dst = encString(dst, id)
	}
	return dst
}

func decodeRoute(v []byte) (Route, error) {
	if len(v) < 1 || v[0] != valRoute {
		return Route{}, errors.New("bad route value")
	}
	name, n, err := decString(v[1:])
	if err != nil {
		return Route{}, err
	}
	pos := 1 + n
	if len(v) < pos+4 {
		return Route{}, errors.New("short route value")
	}
	cnt := int(binary.BigEndian.Uint32(v[pos : pos+4]))
	pos += 4
	ids := make([]string, 0, cnt)
	for i := 0; i < cnt; i++ {
		id, m, err := decString(v[pos:])
		if err != nil {
			return Route{}, err
		}
		ids = append(ids, id)
		pos += m
	}
	if pos != len(v) {
		return Route{}, fmt.Errorf("route value has %d trailing bytes", len(v)-pos)
	}
	return Route{Name: name, StopIDs: ids}, nil
}

func encodeConnection(c Connection) []byte {
	dst := []byte{valConn}
	dst = encString(dst, c.FromID)
	dst = encString(dst, c.ToID)
	return dst
}

func decodeConnection(v []byte) (Connection, error) {
	if len(v) < 1 || v[0] != valConn {
		return Connection{}, errors.New("bad connection value")
	}
	from, n, err := decString(v[1:])
	if err != nil {
		return Connection{}, err
	}
	to, m, err := decString(v[1+n:])
	if err != nil {
		return Connection{}, err
	}
	if 1+n+m != len(v) {
		return Connection{}, errors.New("connection value has trailing bytes")
	}
	return Connection{FromID: from, ToID: to}, nil
}
