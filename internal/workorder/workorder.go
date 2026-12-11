// Package workorder 实现可重放的线路维护工单。
//
// 工单是一份自描述的二进制文件，记录一串按序应用的站序变更操作。
// 两个绘图班可以各自重放同一份工单：只要起始版本一致，重放产生的
// 发布序列与结果版本就完全确定。
//
// 文件布局：
//
//	头部 magic "TSWO" + version uint16 + 操作数 uint64
//	操作序列，每条：
//	  op        uint8
//	  routeLen  uint16 + routeID
//	  stopLen   uint16 + stopID（按操作需要，可出现两次）
//	  position  int32（插入位置，-1 表示追加到末尾）
package workorder

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
)

const (
	magic   = "TSWO"
	version = 1
)

// Op 是工单操作种类。
type Op uint8

const (
	OpUnknown Op = 0
	// OpInsertStop 在 position 处把 stopID 插入线路站序。
	OpInsertStop Op = 1
	// OpRemoveStop 从线路站序移除 stopID 的一次出现。
	OpRemoveStop Op = 2
	// OpMoveStop 把 stopID 移动到 position。
	OpMoveStop Op = 3
	// OpSwapStops 交换两个站点在站序中的位置（position 字段忽略）。
	OpSwapStops Op = 4
)

// Change 是工单中的一条站序变更。
type Change struct {
	Op       Op
	RouteID  string
	StopID   string
	StopID2  string // 仅 OpSwapStops 使用
	Position int32  // -1 表示末尾
}

// ErrCorrupt 表示工单文件损坏。
var ErrCorrupt = errors.New("workorder: corrupt file")

// Writer 顺序写工单。
type Writer struct {
	f      *os.File
	w      *bufio.Writer
	count  uint64
	closed bool
}

// Create 创建工单文件。
func Create(path string) (*Writer, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return nil, err
	}
	w := &Writer{f: f, w: bufio.NewWriterSize(f, 1<<20)}
	hdr := make([]byte, 4+2+8)
	copy(hdr[:4], magic)
	binary.BigEndian.PutUint16(hdr[4:6], version)
	// 操作数先占位，Close 时回填。
	if _, err := w.w.Write(hdr); err != nil {
		_ = f.Close()
		return nil, err
	}
	return w, nil
}

func writeStr(dst []byte, s string) ([]byte, error) {
	if len(s) > 0xFFFF {
		return nil, fmt.Errorf("workorder: string too long: %q", s)
	}
	var l [2]byte
	binary.BigEndian.PutUint16(l[:], uint16(len(s)))
	dst = append(dst, l[:]...)
	return append(dst, s...), nil
}

// Append 写入一条变更。
func (w *Writer) Append(c Change) error {
	if w.closed {
		return errors.New("workorder: writer closed")
	}
	buf := []byte{byte(c.Op)}
	var err error
	if buf, err = writeStr(buf, c.RouteID); err != nil {
		return err
	}
	if buf, err = writeStr(buf, c.StopID); err != nil {
		return err
	}
	if c.Op == OpSwapStops {
		if buf, err = writeStr(buf, c.StopID2); err != nil {
			return err
		}
	}
	var pos [4]byte
	binary.BigEndian.PutUint32(pos[:], uint32(c.Position))
	buf = append(buf, pos[:]...)
	if _, err := w.w.Write(buf); err != nil {
		return err
	}
	w.count++
	return nil
}

// Count 返回已写入的操作数。
func (w *Writer) Count() uint64 { return w.count }

// Close 回填操作数并关闭。
func (w *Writer) Close() error {
	if w.closed {
		return nil
	}
	w.closed = true
	if err := w.w.Flush(); err != nil {
		return err
	}
	var cnt [8]byte
	binary.BigEndian.PutUint64(cnt[:], w.count)
	if _, err := w.f.WriteAt(cnt[:], 6); err != nil {
		return err
	}
	if err := w.f.Sync(); err != nil {
		return err
	}
	return w.f.Close()
}

// Reader 顺序读工单。
type Reader struct {
	f     *os.File
	r     *bufio.Reader
	count uint64
	seen  uint64
}

// Open 打开工单并读取头部。
func Open(path string) (*Reader, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	r := &Reader{f: f, r: bufio.NewReaderSize(f, 1<<20)}
	hdr := make([]byte, 14)
	if _, err := io.ReadFull(r.r, hdr); err != nil {
		_ = f.Close()
		return nil, err
	}
	if string(hdr[:4]) != magic {
		_ = f.Close()
		return nil, fmt.Errorf("%w: bad magic", ErrCorrupt)
	}
	if binary.BigEndian.Uint16(hdr[4:6]) != version {
		_ = f.Close()
		return nil, fmt.Errorf("%w: unsupported version", ErrCorrupt)
	}
	r.count = binary.BigEndian.Uint64(hdr[6:14])
	return r, nil
}

// Count 返回工单声明的操作总数。
func (r *Reader) Count() uint64 { return r.count }

func (r *Reader) readStr() (string, error) {
	var l [2]byte
	if _, err := io.ReadFull(r.r, l[:]); err != nil {
		return "", err
	}
	n := int(binary.BigEndian.Uint16(l[:]))
	buf := make([]byte, n)
	if _, err := io.ReadFull(r.r, buf); err != nil {
		return "", err
	}
	return string(buf), nil
}

// Next 读取下一条变更；io.EOF 表示工单结束。
func (r *Reader) Next() (Change, error) {
	if r.seen >= r.count {
		return Change{}, io.EOF
	}
	var op [1]byte
	if _, err := io.ReadFull(r.r, op[:]); err != nil {
		return Change{}, err
	}
	c := Change{Op: Op(op[0])}
	var err error
	if c.RouteID, err = r.readStr(); err != nil {
		return Change{}, err
	}
	if c.StopID, err = r.readStr(); err != nil {
		return Change{}, err
	}
	if c.Op == OpSwapStops {
		if c.StopID2, err = r.readStr(); err != nil {
			return Change{}, err
		}
	}
	var pos [4]byte
	if _, err := io.ReadFull(r.r, pos[:]); err != nil {
		return Change{}, err
	}
	c.Position = int32(binary.BigEndian.Uint32(pos[:]))
	r.seen++
	return c, nil
}

// Close 关闭工单。
func (r *Reader) Close() error { return r.f.Close() }
