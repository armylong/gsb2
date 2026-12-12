package milllog

import (
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
)

// frameMagic 标识一个批次帧。
var frameMagic = [4]byte{'M', 'L', 'O', 'G'}

const frameVersion byte = 1

// frameFlag 位定义（目前保留）。
const (
	flagNone byte = 0
)

const frameFixedHeader = 40 // magic(4)+ver(1)+flags(1)+seq(8)+recv(8)+event(8)+nrec(4)+dedupLen(2)+payloadLen(4)

// Record 是一条工位相关的停机/恢复记录。
//   - Station  工位标识（例如 "卷取部 3#"）
//   - Data     任意业务载荷（停机原因、备注等），库不解释其内容
//   - EventAt  现场时间（事件实际发生时间），由录入方提供
type Record struct {
	Station string
	Data    []byte
	EventAt int64
}

// 单条 record 的固定头：eventAt(8)+stationLen(2)+dataLen(4) = 14
const recordFixedHeader = 14

var (
	errFrameShort   = errors.New("milllog: frame truncated")
	errFrameMagic   = errors.New("milllog: bad frame magic")
	errFrameVersion = errors.New("milllog: unsupported frame version")
	errFrameCRC     = errors.New("milllog: frame checksum mismatch")
	errFramePayload = errors.New("milllog: corrupt frame payload")
	errFrameDedup   = errors.New("milllog: dedup key too long")
	errFrameRecord  = errors.New("milllog: record too large")
)

var crcTable = crc32.MakeTable(crc32.Castagnoli)

type encodedBatch struct {
	Seq       uint64
	RecvOrder uint64
	EventAt   int64
	DedupKey  string
	Records   []Record
}

// encodeBatch 把一个批次编码为自校验帧（不含外层长度前缀）。
// 整帧一起返回，保证"整批写入"要么完整落盘，要么在恢复时被截断丢弃。
func encodeBatch(b encodedBatch) ([]byte, error) {
	if len(b.DedupKey) > 0xFFFF {
		return nil, errFrameDedup
	}
	payloadSize := 0
	for _, r := range b.Records {
		if len(r.Station) > 0xFFFF || len(r.Data) > 0xFFFFFFFF {
			return nil, errFrameRecord
		}
		payloadSize += recordFixedHeader + len(r.Station) + len(r.Data)
	}
	if payloadSize > 0xFFFFFFFF {
		return nil, errFrameRecord
	}

	total := frameFixedHeader + len(b.DedupKey) + payloadSize + 4 // 尾部 CRC32
	buf := make([]byte, total)
	pos := 0

	copy(buf[0:4], frameMagic[:])
	pos += 4
	buf[pos] = frameVersion
	pos++
	buf[pos] = flagNone
	pos++
	binary.BigEndian.PutUint64(buf[pos:], b.Seq)
	pos += 8
	binary.BigEndian.PutUint64(buf[pos:], b.RecvOrder)
	pos += 8
	binary.BigEndian.PutUint64(buf[pos:], uint64(b.EventAt))
	pos += 8
	binary.BigEndian.PutUint32(buf[pos:], uint32(len(b.Records)))
	pos += 4
	binary.BigEndian.PutUint16(buf[pos:], uint16(len(b.DedupKey)))
	pos += 2
	binary.BigEndian.PutUint32(buf[pos:], uint32(payloadSize))
	pos += 4

	pos += copy(buf[pos:], b.DedupKey)

	for _, r := range b.Records {
		binary.BigEndian.PutUint64(buf[pos:], uint64(r.EventAt))
		pos += 8
		binary.BigEndian.PutUint16(buf[pos:], uint16(len(r.Station)))
		pos += 2
		pos += copy(buf[pos:], r.Station)
		binary.BigEndian.PutUint32(buf[pos:], uint32(len(r.Data)))
		pos += 4
		pos += copy(buf[pos:], r.Data)
	}

	csum := crc32.Checksum(buf[:pos], crcTable)
	binary.BigEndian.PutUint32(buf[pos:], csum)
	return buf, nil
}

// decodedBatch 是帧解码结果。
type decodedBatch struct {
	Seq       uint64
	RecvOrder uint64
	EventAt   int64
	DedupKey  string
	Records   []Record
}

// decodeBatch 校验并解码一个完整帧（不含外层长度前缀）。
// 任何不完整或校验失败都返回错误，调用方据此把尾部当作撕裂帧截断。
func decodeBatch(frame []byte) (decodedBatch, error) {
	if len(frame) < frameFixedHeader+4 {
		return decodedBatch{}, errFrameShort
	}
	var magic [4]byte
	copy(magic[:], frame[0:4])
	if magic != frameMagic {
		return decodedBatch{}, errFrameMagic
	}
	if frame[4] != frameVersion {
		return decodedBatch{}, errFrameVersion
	}
	wantCRC := binary.BigEndian.Uint32(frame[len(frame)-4:])
	if crc32.Checksum(frame[:len(frame)-4], crcTable) != wantCRC {
		return decodedBatch{}, errFrameCRC
	}

	pos := 6
	seq := binary.BigEndian.Uint64(frame[pos:])
	pos += 8
	recv := binary.BigEndian.Uint64(frame[pos:])
	pos += 8
	eventAt := int64(binary.BigEndian.Uint64(frame[pos:]))
	pos += 8
	nrec := binary.BigEndian.Uint32(frame[pos:])
	pos += 4
	dedupLen := int(binary.BigEndian.Uint16(frame[pos:]))
	pos += 2
	payloadLen := int(binary.BigEndian.Uint32(frame[pos:]))
	pos += 4

	if pos+dedupLen+payloadLen+4 != len(frame) {
		return decodedBatch{}, errFramePayload
	}
	dedup := string(frame[pos : pos+dedupLen])
	pos += dedupLen
	payloadEnd := pos + payloadLen

	records := make([]Record, 0, nrec)
	for i := uint32(0); i < nrec; i++ {
		if pos+recordFixedHeader > payloadEnd {
			return decodedBatch{}, errFramePayload
		}
		recEventAt := int64(binary.BigEndian.Uint64(frame[pos:]))
		pos += 8
		stationLen := int(binary.BigEndian.Uint16(frame[pos:]))
		pos += 2
		if pos+stationLen > payloadEnd {
			return decodedBatch{}, errFramePayload
		}
		station := string(frame[pos : pos+stationLen])
		pos += stationLen
		if pos+4 > payloadEnd {
			return decodedBatch{}, errFramePayload
		}
		dataLen := int(binary.BigEndian.Uint32(frame[pos:]))
		pos += 4
		if pos+dataLen > payloadEnd {
			return decodedBatch{}, errFramePayload
		}
		data := make([]byte, dataLen)
		copy(data, frame[pos:pos+dataLen])
		pos += dataLen
		records = append(records, Record{
			Station: station,
			Data:    data,
			EventAt: recEventAt,
		})
	}
	if pos != payloadEnd {
		return decodedBatch{}, errFramePayload
	}
	return decodedBatch{
		Seq:       seq,
		RecvOrder: recv,
		EventAt:   eventAt,
		DedupKey:  dedup,
		Records:   records,
	}, nil
}

// readFullAt 从 r 的 off 处精确读满 len(p)；文件尾部返回 io.ErrUnexpectedEOF，
// 这正是撕裂帧的判别信号。
func readFullAt(r io.ReaderAt, p []byte, off int64) error {
	_, err := io.ReadFull(io.NewSectionReader(r, off, int64(len(p))), p)
	return err
}
