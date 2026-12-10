// Package inslog 保存巡检终端离线收集的读数。
//
// 终端通过不稳定链路把一个记录文件分块上传：块可能乱序、重复、或缺尾。
// 本包把收到的原始字节先写入 per-stream 的暂存文件(staging)，只把连续前缀上
// 校验完整的帧提交到 append-only 日志，并通过原子检查点记录确认位置，从而：
//
//   - 任意分块方式产出的日志与一次性写入逐字节等价；
//   - 缺尾时只交付此前已确认的记录，并给出未确认字节范围；
//   - 续传/重传不产生重复记录；
//   - 全部处理为流式，常驻内存与输入大小无关。
package inslog

import (
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
)

// 线格式常量。所有多字节整数使用大端序。
const (
	// Magic 是每个帧头的两字节魔数 "IX"。
	Magic uint16 = 0x4958
	// Version 是当前线格式版本。
	Version uint8 = 1
	// HeaderLen 固定帧头长度：魔数2 + 版本1 + 类型1 + ID8 + 载荷长8。
	HeaderLen = 20
	// CRCLen 帧尾 IEEE CRC-32 长度，校验范围为载荷字节。
	CRCLen = 4
	// MaxPayload 单帧载荷上限（1 TiB），仅用于防御畸形长度字段。
	MaxPayload uint64 = 1 << 40
)

// 帧类型。0 保留为文件结束标记；1..3 为本库已知类型；
// 其余取值（4..255）均为未知类型，库不解释其载荷，按原始字节无损转存。
const (
	TypeEOF          uint8 = 0
	TypeSensor       uint8 = 1
	TypeEvent        uint8 = 2
	TypeDeviceStatus uint8 = 3
)

// 线格式错误。
var (
	// ErrBadMagic 帧头魔数不匹配，通常意味着流错位或数据损坏。
	ErrBadMagic = errors.New("inslog: bad frame magic")
	// ErrBadVersion 线格式版本不受支持。
	ErrBadVersion = errors.New("inslog: unsupported frame version")
	// ErrFrameTooLarge 载荷长度超过 MaxPayload。
	ErrFrameTooLarge = errors.New("inslog: frame payload too large")
	// ErrCRC 帧载荷与 CRC-32 校验码不一致。
	ErrCRC = errors.New("inslog: crc mismatch")
	// ErrPayloadNotFullyRead 未读完整个载荷就请求校验/跳帧。
	ErrPayloadNotFullyRead = errors.New("inslog: frame payload not fully read")
)

// Header 是一个帧的头部信息。
type Header struct {
	Type   uint8
	ID     uint64
	Length uint64
}

// FrameLen 返回帧的总线长度。
func (h Header) FrameLen() int64 {
	return int64(HeaderLen) + int64(h.Length) + int64(CRCLen)
}

// MarshalFrame 把类型、ID 与载荷编码为完整线格式帧。
func MarshalFrame(typ uint8, id uint64, payload []byte) []byte {
	buf := make([]byte, HeaderLen+len(payload)+CRCLen)
	binary.BigEndian.PutUint16(buf[0:2], Magic)
	buf[2] = Version
	buf[3] = typ
	binary.BigEndian.PutUint64(buf[4:12], id)
	binary.BigEndian.PutUint64(buf[12:20], uint64(len(payload)))
	copy(buf[HeaderLen:HeaderLen+len(payload)], payload)
	binary.BigEndian.PutUint32(buf[HeaderLen+len(payload):], crc32.ChecksumIEEE(payload))
	return buf
}

// WriteFrame 把一个帧写入 w，避免为大载荷分配整帧缓冲。
func WriteFrame(w io.Writer, typ uint8, id uint64, payload []byte) error {
	var hdr [HeaderLen]byte
	binary.BigEndian.PutUint16(hdr[0:2], Magic)
	hdr[2] = Version
	hdr[3] = typ
	binary.BigEndian.PutUint64(hdr[4:12], id)
	binary.BigEndian.PutUint64(hdr[12:20], uint64(len(payload)))
	if _, err := w.Write(hdr[:]); err != nil {
		return err
	}
	if len(payload) > 0 {
		if _, err := w.Write(payload); err != nil {
			return err
		}
	}
	var tr [CRCLen]byte
	binary.BigEndian.PutUint32(tr[:], crc32.ChecksumIEEE(payload))
	_, err := w.Write(tr[:])
	return err
}

// FrameReader 顺序读取帧。底层 io.Reader 必须按帧连续提供字节。
//
// 典型用法：
//
//	fr := inslog.NewFrameReader(r)
//	h, err := fr.Next()
//	// 通过 fr.Read 流式消费 h.Length 字节载荷（同时累计 CRC）
//	_, _ = io.Copy(io.Discard, fr)
//	if err := fr.CheckCRC(); err != nil { ... }
type FrameReader struct {
	r      io.Reader
	rawHdr [HeaderLen]byte
	hdr    Header
	remain int64
	crc    hash32
}

type hash32 interface {
	io.Writer
	Sum32() uint32
}

// NewFrameReader 包装一个顺序字节流。
func NewFrameReader(r io.Reader) *FrameReader {
	return &FrameReader{r: r}
}

func newCRC() hash32 { return crc32.NewIEEE() }

// Next 读取下一帧头。返回 io.EOF 表示底层流干净结束；
// 返回 io.ErrUnexpectedEOF 表示帧头不完整（断尾的正常表现）。
func (fr *FrameReader) Next() (Header, error) {
	if _, err := io.ReadFull(fr.r, fr.rawHdr[:]); err != nil {
		return Header{}, err
	}
	if binary.BigEndian.Uint16(fr.rawHdr[0:2]) != Magic {
		return Header{}, ErrBadMagic
	}
	if fr.rawHdr[2] != Version {
		return Header{}, ErrBadVersion
	}
	typ := fr.rawHdr[3]
	id := binary.BigEndian.Uint64(fr.rawHdr[4:12])
	n := binary.BigEndian.Uint64(fr.rawHdr[12:20])
	if n > MaxPayload {
		return Header{}, ErrFrameTooLarge
	}
	fr.hdr = Header{Type: typ, ID: id, Length: n}
	fr.remain = int64(n)
	fr.crc = crc32.NewIEEE()
	return fr.hdr, nil
}

// Header 返回当前帧头（Next 成功后有效）。
func (fr *FrameReader) Header() Header { return fr.hdr }

// Read 读取当前帧载荷，读取过程累计 CRC。遵循 io.Reader 契约：
// 载荷耗尽的当次读若有数据则返回 nil，后续调用才返回 io.EOF。
// 若底层流在载荷耗尽前结束（断尾），返回 io.ErrUnexpectedEOF。
func (fr *FrameReader) Read(p []byte) (int, error) {
	if fr.remain <= 0 {
		return 0, io.EOF
	}
	if int64(len(p)) > fr.remain {
		p = p[:fr.remain]
	}
	n, err := fr.r.Read(p)
	fr.remain -= int64(n)
	if n > 0 {
		fr.crc.Write(p[:n])
	}
	if err == io.EOF && fr.remain > 0 {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}

// CheckCRC 读取帧尾并校验载荷 CRC。调用前必须读完全部载荷。
func (fr *FrameReader) CheckCRC() error {
	if fr.remain != 0 {
		return ErrPayloadNotFullyRead
	}
	var trailer [CRCLen]byte
	if _, err := io.ReadFull(fr.r, trailer[:]); err != nil {
		return err
	}
	if binary.BigEndian.Uint32(trailer[:]) != fr.crc.Sum32() {
		return ErrCRC
	}
	return nil
}

// Skip 丢弃当前帧剩余载荷并消费 CRC 尾（不校验），用于跳过无需处理的帧。
func (fr *FrameReader) Skip() error {
	if fr.remain > 0 {
		if _, err := io.CopyN(io.Discard, fr, fr.remain); err != nil {
			return err
		}
	}
	var trailer [CRCLen]byte
	_, err := io.ReadFull(fr.r, trailer[:])
	return err
}
