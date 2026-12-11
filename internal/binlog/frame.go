// Package binlog 实现只追加的帧日志。
//
// 帧布局（大端）：
//
//	magic  4 字节 "TSF1"
//	type   1 字节（FrameType）
//	seq    8 字节单调序号（逻辑顺序，物理上允许乱序落盘）
//	txnID 16 字节事务标识（非事务帧为全零）
//	plen   4 字节载荷长度
//	payload
//	crc32  4 字节（IEEE 表，覆盖 magic..payload）
//
// 崩溃模型只涉及日志尾部：最后一帧可能只落了一部分。读取器在尾部遇到
// 不完整头部或 CRC 失败时截断；若损坏帧之后还有数据，则属于真正的存储
// 损坏，返回 ErrCorrupt。
package binlog

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"sort"
	"sync"
)

const (
	magic      = "TSF1"
	headerSize = 4 + 1 + 8 + 16 + 4
	footerSize = 4
	frameMin   = headerSize + footerSize
)

// FrameType 标识帧载荷的种类。
type FrameType uint8

const (
	FrameUnknown FrameType = 0
	// FrameAddTable 登记一张不可变 SSTable。
	FrameAddTable FrameType = 1
	// FrameCommit 登记一次成功发布（一个新修订版本）。
	FrameCommit FrameType = 2
	// FramePin / FrameUnpin 维护命名版本保留点。
	FramePin FrameType = 3
	// FrameUnpin 解除命名保留点。
	FrameUnpin FrameType = 4
	// FrameDropTable 标记一张表已被压缩清理淘汰。
	FrameDropTable FrameType = 5
	// FrameDropRevision 标记一个修订版本已被历史清理回收。
	FrameDropRevision FrameType = 6
)

// TxnID 标识一次编辑事务；零值表示非事务帧。
type TxnID [16]byte

// Frame 是日志中的一帧。
type Frame struct {
	Type    FrameType
	Seq     uint64
	TxnID   TxnID
	Payload []byte
}

var crcTable = crc32.MakeTable(crc32.IEEE)

// ErrCorrupt 表示日志出现非尾部的结构性损坏。
var ErrCorrupt = errors.New("binlog: corrupt frame log")

// Writer 只追加写帧。写操作串行化，调用方负责通过 Sync 保证持久性。
type Writer struct {
	mu  sync.Mutex
	f   *os.File
	w   *bufio.Writer
	dir *os.File
}

// OpenWriter 打开（不存在则创建）日志文件。
func OpenWriter(path, dirPath string) (*Writer, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	if _, err := f.Seek(0, io.SeekEnd); err != nil {
		_ = f.Close()
		return nil, err
	}
	dir, err := os.Open(dirPath)
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return &Writer{f: f, w: bufio.NewWriterSize(f, 64*1024), dir: dir}, nil
}

// Append 写入一帧。物理写入顺序即调用顺序，Seq 由调用方分配，
// 因此调用方可以构造物理乱序、逻辑有序（按 Seq）的日志。
func (w *Writer) Append(fr Frame) error {
	w.mu.Lock()
	defer w.mu.Unlock()

	if len(fr.Payload) > int(^uint32(0)>>1) {
		return errors.New("binlog: frame payload too large")
	}
	var hdr [headerSize]byte
	copy(hdr[0:4], magic)
	hdr[4] = byte(fr.Type)
	binary.BigEndian.PutUint64(hdr[5:13], fr.Seq)
	copy(hdr[13:29], fr.TxnID[:])
	binary.BigEndian.PutUint32(hdr[29:33], uint32(len(fr.Payload)))

	if _, err := w.w.Write(hdr[:]); err != nil {
		return err
	}
	if _, err := w.w.Write(fr.Payload); err != nil {
		return err
	}
	crc := crc32.New(crcTable)
	_, _ = crc.Write(hdr[:])
	_, _ = crc.Write(fr.Payload)
	var tail [4]byte
	binary.BigEndian.PutUint32(tail[:], crc.Sum32())
	if _, err := w.w.Write(tail[:]); err != nil {
		return err
	}
	return nil
}

// Flush 将缓冲数据送入内核。
func (w *Writer) Flush() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.w.Flush()
}

// Sync 刷盘并 fsync 目录，保证此前写入的帧在断电后仍可见。
func (w *Writer) Sync() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.w.Flush(); err != nil {
		return err
	}
	if err := w.f.Sync(); err != nil {
		return err
	}
	return w.dir.Sync()
}

// Close 关闭日志。
func (w *Writer) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.w.Flush(); err != nil {
		return err
	}
	err1 := w.f.Close()
	err2 := w.dir.Close()
	if err1 != nil {
		return err1
	}
	return err2
}

// TruncateTail 把日志截到 validSize（用于丢弃尾部半帧），并 fsync。
func (w *Writer) TruncateTail(validSize int64) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.w.Flush(); err != nil {
		return err
	}
	if err := w.f.Truncate(validSize); err != nil {
		return err
	}
	if _, err := w.f.Seek(validSize, io.SeekStart); err != nil {
		return err
	}
	w.w.Reset(w.f)
	return w.f.Sync()
}

// ReadResult 是一次日志读取的结果。
type ReadResult struct {
	Frames []Frame
	// ValidSize 是最后一个完整帧之后的偏移；之后的字节属于尾部半帧。
	ValidSize int64
	// Torn 为 true 时日志尾部存在被截断的半帧（崩溃预期行为）。
	Torn bool
}

// Read 读取并校验整条日志。帧按 Seq 升序返回；同一 Seq 出现多次时
// 保留先读到的那一帧（重复帧视为重放）。
func Read(path string) (ReadResult, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return ReadResult{}, nil
		}
		return ReadResult{}, err
	}
	res := ReadResult{}
	off := 0
	for off < len(data) {
		start := off
		if len(data)-off < frameMin {
			// 头部或尾部都不完整：尾部半帧。
			res.Torn = true
			break
		}
		if string(data[off:off+4]) != magic {
			return ReadResult{}, fmt.Errorf("%w: bad magic at offset %d", ErrCorrupt, off)
		}
		plen := int(binary.BigEndian.Uint32(data[off+29 : off+33]))
		end := off + headerSize + plen + footerSize
		if end > len(data) {
			// 声明长度超出文件：尾部半帧。
			res.Torn = true
			break
		}
		wantCRC := binary.BigEndian.Uint32(data[end-4 : end])
		gotCRC := crc32.Checksum(data[off:end-4], crcTable)
		if wantCRC != gotCRC {
			// CRC 失败只允许发生在日志尾部（半截落盘）；后面还有数据
			// 就说明是真正的损坏，无法安全判断版本边界。
			if end < len(data) {
				return ReadResult{}, fmt.Errorf("%w: crc mismatch at offset %d", ErrCorrupt, off)
			}
			res.Torn = true
			break
		}
		fr := Frame{
			Type:    FrameType(data[off+4]),
			Seq:     binary.BigEndian.Uint64(data[off+5 : off+13]),
			Payload: append([]byte(nil), data[off+headerSize:off+headerSize+plen]...),
		}
		copy(fr.TxnID[:], data[off+13:off+29])
		res.Frames = append(res.Frames, fr)
		off = end
		_ = start
	}
	res.ValidSize = int64(off)

	// 物理顺序可能乱序：按 Seq 恢复逻辑顺序；同 Seq 保留首个。
	seen := make(map[uint64]struct{}, len(res.Frames))
	out := make([]Frame, 0, len(res.Frames))
	for _, fr := range res.Frames {
		if _, ok := seen[fr.Seq]; ok {
			continue
		}
		seen[fr.Seq] = struct{}{}
		out = append(out, fr)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	res.Frames = out
	return res, nil
}
