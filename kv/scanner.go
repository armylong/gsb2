package kv

import (
	"encoding/binary"
	"hash"
	"io"
)

// frameScanner 在一个只追加文件上顺序扫描帧。
//
// 它解决两类磁盘损坏：
//  1. 尾部半写（进程在写一条帧的中途被杀）：读到 EOF，由上层截断损坏尾部。
//  2. 中段位翻转：CRC 不匹配后，退回本帧起点、重新搜索 magic，
//     跳过损坏区域，保证后续完好帧仍然可读。
//
// 所有恢复路径都带“必须前进”保证：候选重同步点必须严格位于坏帧起点之后，
// 杜绝损坏区域内恰好出现伪 magic 时的无限循环。
type frameScanner struct {
	r       io.ReadSeeker
	size    int64 // 文件总大小，用于拒绝超出文件边界的长度字段
	offset  int64 // 已消费到的文件偏移（下一帧的起点）
	last    bool  // 是否为活动段（最后一个文件）：中段损坏也按尾部截断处理
	readErr error
	corrupt bool // 是否遇到过损坏帧

	hdr [frameHdrSize]byte

	lastTyp     byte
	lastPayload []byte
}

// newFrameScannerSize 在调用方已知文件大小时构造扫描器，长度校验可拒绝
// 超出文件边界的损坏 length 字段，避免无界内存分配。
func newFrameScannerSize(r io.ReadSeeker, size int64, last bool) *frameScanner {
	return &frameScanner{r: r, size: size, last: last}
}

// Scan 读出下一帧，成功时可通过 Typ()/Payload() 取结果并返回 true。
func (s *frameScanner) Scan() bool {
	for {
		frameStart := s.offset
		if _, err := io.ReadFull(s.r, s.hdr[:]); err != nil {
			if err == io.EOF {
				s.readErr = io.EOF // 干净的文件尾
			} else if err == io.ErrUnexpectedEOF {
				s.readErr = errFrameTruncated
				s.offset = frameStart // 截断点回到坏帧起点
			} else {
				s.readErr = err
			}
			return false
		}
		s.offset += int64(frameHdrSize)

		if binary.BigEndian.Uint32(s.hdr[0:4]) != frameMagic {
			if !s.resync(frameStart) {
				return false
			}
			continue
		}
		length := binary.BigEndian.Uint32(s.hdr[4:8])
		// length = 1(type) + len(payload)。hdr 之后文件里只剩 payload + CRC，
		// 共 (length-1) + 4 字节。
		remain := int64(length) - 1 + frameCRCSize
		if length == 0 || length > maxFramePayload ||
			(s.size > 0 && s.offset+remain > s.size) {
			s.corrupt = true
			if !s.resync(frameStart) {
				return false
			}
			continue
		}

		body := make([]byte, remain)
		if _, err := io.ReadFull(s.r, body); err != nil {
			s.readErr = errFrameTruncated
			s.offset = frameStart // 截断点回到坏帧起点
			return false
		}
		s.offset += int64(len(body))

		wantCRC := binary.BigEndian.Uint32(body[len(body)-4:])
		// CRC 覆盖 length + type + payload：
		//   hdr[4:9]                 = length(4) + type(1)
		//   body[:len(body)-4]       = payload
		// 与 encodeFrame 的 h.Write(buf[4:total-4]) 逐字节一致。
		h := crcPool.Get().(hash.Hash32)
		h.Reset()
		h.Write(s.hdr[4:frameHdrSize])
		h.Write(body[:len(body)-frameCRCSize])
		got := h.Sum32()
		crcPool.Put(h)
		if got != wantCRC {
			if !s.resync(frameStart) {
				return false
			}
			continue
		}

		s.lastTyp = s.hdr[8]
		s.lastPayload = body[:len(body)-frameCRCSize]
		return true
	}
}

// resync 从 frameStart 之后重新定位到下一个 magic 对齐位置。
// 定位失败（EOF 或 I/O 错误）返回 false，readErr 已被设置。
func (s *frameScanner) resync(frameStart int64) bool {
	s.corrupt = true
	if s.last {
		// 活动段不做跨越搜索：活动段的任何损坏都按“尾部不可信”截断，
		// 因为该段之后不存在需要保护的完好数据。
		s.offset = frameStart
		s.readErr = errFrameCRC
		return false
	}
	if _, err := s.r.Seek(frameStart, io.SeekStart); err != nil {
		s.readErr = err
		return false
	}

	// 有界地读取坏帧起点之后的全部字节。文件大小已知时严格限制读取量，
	// 未知时退化为 ReadAll（仅测试构造场景）。
	var rest []byte
	var err error
	if s.size > frameStart {
		rest = make([]byte, s.size-frameStart)
		_, err = io.ReadFull(s.r, rest)
		if err == io.ErrUnexpectedEOF || err == io.EOF {
			err = nil // 文件实际比 stat 更短，按现有字节继续
		}
	} else {
		rest, err = io.ReadAll(s.r)
	}
	if err != nil {
		s.readErr = err
		return false
	}

	// 前进保证：只接受 frameStart 之后的 magic，避免在坏帧内部原地打转。
	idx := indexMagicAfter(rest, 1)
	if idx < 0 {
		s.offset = frameStart + int64(len(rest))
		s.readErr = io.EOF // 损坏区域一直延伸到文件尾
		return false
	}
	pos := frameStart + int64(idx)
	if _, err := s.r.Seek(pos, io.SeekStart); err != nil {
		s.readErr = err
		return false
	}
	s.offset = pos
	return true
}

// indexMagicAfter 在 buf[from:] 中查找 frameMagic 的偏移，未找到返回 -1。
func indexMagicAfter(buf []byte, from int) int {
	if from < 0 {
		from = 0
	}
	m0 := byte(frameMagic >> 24)
	for i := from; i+4 <= len(buf); i++ {
		if buf[i] == m0 && binary.BigEndian.Uint32(buf[i:i+4]) == frameMagic {
			return i
		}
	}
	return -1
}

func (s *frameScanner) Typ() byte       { return s.lastTyp }
func (s *frameScanner) Payload() []byte { return s.lastPayload }
func (s *frameScanner) Err() error      { return s.readErr }
func (s *frameScanner) Offset() int64   { return s.offset }
func (s *frameScanner) Corrupt() bool   { return s.corrupt }
func (s *frameScanner) markCorrupt()    { s.corrupt = true }
