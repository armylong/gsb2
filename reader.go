package inslog

import (
	"encoding/binary"
	"io"
	"os"
)

// Record 是一条已确认的记录。未知类型同样可经 Raw/RawPayload 原样取出。
type Record struct {
	Type    uint8
	ID      uint64
	Payload []byte
	// Offset 是该帧在所属文件内的绝对字节偏移。
	Offset int64
	// FrameLen 是该帧的总线长度（帧头+载荷+CRC 尾）。
	FrameLen int64
}

// Sensor 把 TypeSensor 载荷解码为结构化读数。
func (r Record) Sensor() (Sensor, error) { return UnmarshalSensor(r.Payload) }

// Event 把 TypeEvent 载荷解码为结构化事件。
func (r Record) Event() (Event, error) { return UnmarshalEvent(r.Payload) }

// DeviceStatus 把 TypeDeviceStatus 载荷解码为结构化状态。
func (r Record) DeviceStatus() (DeviceStatus, error) { return UnmarshalDeviceStatus(r.Payload) }

// Reader 顺序读取一个流的已确认日志。EOF 标记帧对调用者不可见。
type Reader struct {
	f       *os.File
	base    int64 // 会话内全局偏移基数
	pos     int64 // 当前在日志文件内的偏移
	cur     Header
	remain  int64
	crc     hash32
	started bool
}

// NextFrame 前进到下一帧并返回帧头。干净结束返回 io.EOF。
// 之后必须消费完载荷（CopyPayload/Read）并调用 CheckCRC，或调用 Skip。
func (r *Reader) NextFrame() (Header, error) {
	if err := r.finishFrame(); err != nil {
		return Header{}, err
	}
	var hdr [HeaderLen]byte
	if _, err := io.ReadFull(r.f, hdr[:]); err != nil {
		return Header{}, err
	}
	if binary.BigEndian.Uint16(hdr[0:2]) != Magic {
		return Header{}, ErrBadMagic
	}
	if hdr[2] != Version {
		return Header{}, ErrBadVersion
	}
	n := binary.BigEndian.Uint64(hdr[12:20])
	if n > MaxPayload {
		return Header{}, ErrFrameTooLarge
	}
	r.cur = Header{Type: hdr[3], ID: binary.BigEndian.Uint64(hdr[4:12]), Length: n}
	r.remain = int64(n)
	r.crc = newCRC()
	r.started = true
	if r.cur.Type == TypeEOF {
		if err := r.Skip(); err != nil {
			return Header{}, err
		}
		return Header{}, io.EOF
	}
	return r.cur, nil
}

// finishFrame 确保上一帧被完整消费（包括 CRC 尾）。
func (r *Reader) finishFrame() error {
	if !r.started {
		return nil
	}
	if r.remain > 0 {
		return ErrPayloadNotFullyRead
	}
	var tr [CRCLen]byte
	if _, err := io.ReadFull(r.f, tr[:]); err != nil {
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			return nil
		}
		return err
	}
	return nil
}

// Read 读取当前帧载荷并累计 CRC，遵循标准 io.Reader 契约：
// 载荷耗尽的当次读若有数据则返回 nil，后续调用才返回 io.EOF；
// 日志在载荷耗尽前结束（损坏）时返回 io.ErrUnexpectedEOF。
func (r *Reader) Read(p []byte) (int, error) {
	if r.remain <= 0 {
		return 0, io.EOF
	}
	if int64(len(p)) > r.remain {
		p = p[:r.remain]
	}
	n, err := r.f.Read(p)
	r.remain -= int64(n)
	if n > 0 {
		r.crc.Write(p[:n])
	}
	if err == io.EOF && r.remain > 0 {
		err = io.ErrUnexpectedEOF
	}
	return n, err
}

// CopyPayload 把当前帧载荷流式拷贝到 w 并完成 CRC 校验。
func (r *Reader) CopyPayload(w io.Writer) (int64, error) {
	buf := make([]byte, copyBufSize)
	n, err := io.CopyBuffer(w, readerFunc(r.Read), buf)
	if err != nil {
		return n, err
	}
	return n, r.CheckCRC()
}

// readerFunc 适配 Read 到 io.Reader（Read 已在末尾返回 io.EOF）。
type readerFunc func(p []byte) (int, error)

func (f readerFunc) Read(p []byte) (int, error) { return f(p) }

// CheckCRC 校验当前帧 CRC 尾。
func (r *Reader) CheckCRC() error {
	if r.remain != 0 {
		return ErrPayloadNotFullyRead
	}
	var tr [CRCLen]byte
	if _, err := io.ReadFull(r.f, tr[:]); err != nil {
		return err
	}
	if binary.BigEndian.Uint32(tr[:]) != r.crc.Sum32() {
		return ErrCRC
	}
	r.pos += r.cur.FrameLen()
	r.started = false
	return nil
}

// Skip 跳过当前帧（不校验 CRC）。
func (r *Reader) Skip() error {
	if r.remain > 0 {
		buf := make([]byte, copyBufSize)
		if _, err := io.CopyBuffer(io.Discard, readerFunc(r.Read), buf); err != nil {
			return err
		}
	}
	var tr [CRCLen]byte
	if _, err := io.ReadFull(r.f, tr[:]); err != nil {
		return err
	}
	r.pos += r.cur.FrameLen()
	r.started = false
	return nil
}

// Next 返回下一条完整记录（载荷已读入内存）。
// 超大载荷请改用 NextFrame + CopyPayload 流式读取。结束返回 io.EOF。
func (r *Reader) Next() (Record, error) {
	hdr, err := r.NextFrame()
	if err != nil {
		return Record{}, err
	}
	payload := make([]byte, hdr.Length)
	if _, err := io.ReadFull(r.f, payload); err != nil {
		return Record{}, err
	}
	r.remain = 0
	r.crc.Write(payload)
	offset := r.pos + r.base
	if err := r.CheckCRC(); err != nil {
		return Record{}, err
	}
	return Record{
		Type:     hdr.Type,
		ID:       hdr.ID,
		Payload:  payload,
		Offset:   offset,
		FrameLen: hdr.FrameLen(),
	}, nil
}

// Raw 在不推进读取位置的前提下，返回指定记录的完整原始帧字节。
func (r *Reader) Raw(rec Record) ([]byte, error) {
	buf := make([]byte, rec.FrameLen)
	if _, err := r.f.ReadAt(buf, rec.Offset-r.base); err != nil {
		return nil, err
	}
	return buf, nil
}

// RawPayload 返回指定记录的原始载荷字节（不含帧头与 CRC）。
func (r *Reader) RawPayload(rec Record) ([]byte, error) {
	off := rec.Offset - r.base + HeaderLen
	buf := make([]byte, rec.FrameLen-HeaderLen-CRCLen)
	if _, err := r.f.ReadAt(buf, off); err != nil {
		return nil, err
	}
	return buf, nil
}

// CopyRaw 把指定记录的完整原始帧流式写入 w，适合大载荷的无损转存。
func (r *Reader) CopyRaw(rec Record, w io.Writer) (int64, error) {
	return io.CopyBuffer(w, io.NewSectionReader(r.f, rec.Offset-r.base, rec.FrameLen), make([]byte, copyBufSize))
}

// Close 关闭底层日志文件。
func (r *Reader) Close() error { return r.f.Close() }

// Count 打开日志并统计已确认记录数（流式，无额外内存开销）。
func (s *Stream) Count() (int64, error) {
	rd, err := s.OpenReader()
	if err != nil {
		return 0, err
	}
	defer rd.Close()
	var n int64
	for {
		if _, err := rd.Next(); err != nil {
			if err == io.EOF {
				return n, nil
			}
			return n, err
		}
		n++
	}
}
