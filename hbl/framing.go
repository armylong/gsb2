// Package hbl 实现港池水位记录流的流式接收与解析。
//
// 帧格式（全部为文本行，字节精确）：
//
//	#!HBL/1 <k=v; k=v>
//	<payload，共 LEN 字节，可包含任意字节，包括换行与伪造的记录边界>
//	#!END LEN CRC32
//
// LEN 为 payload 字节数，CRC32 为 payload 的 IEEE CRC32（八位十六进制）。
// 长度前缀保证维护说明中任何内容都不会被误判为帧边界；CRC 保证截断与
// 篡改可被定位。读取端按字节流方式工作，不要求一次拿到完整帧。
package hbl

import (
	"bytes"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"strconv"
	"strings"
)

// MagicHead / MagicEnd 是帧首尾标记。
const (
	MagicHead = "#!HBL/1"
	MagicEnd  = "#!END"
)

// 单帧 payload 的保护性上限。NOTE 帧允许更大（见 Parser.MaxNote），
// 因为它会被流式处理、不整体落内存。
const (
	DefaultMaxPayload = 1 << 20 // 1 MiB，READING 等结构化记录
	DefaultMaxNote    = 64 << 20
	headerMaxBytes    = 4096
	trailerMaxBytes   = 128
)

// FrameType 标识帧的记录类型。
type FrameType string

const (
	FrameReading      FrameType = "READING"       // 水位读数
	FrameGaugeChange  FrameType = "GAUGE_CHANGE"  // 水尺更换通告
	FrameDatumConfirm FrameType = "DATUM_CONFIRM" // 零点确认
	FrameNote         FrameType = "NOTE"          // 维护说明（自由文本）
)

// FrameHeader 是帧首部解析出的信息。
type FrameHeader struct {
	Type     FrameType
	Len      int64
	Attrs    map[string]string
	HeadLine string // 首部原文（含换行前的整行）
}

// streamReader 包装底层 io.Reader，维护绝对字节位置并提供行读取与
// 定长读取能力。所有缓冲均为有界、复用，payload 不经过这里的缓冲。
type streamReader struct {
	r        io.Reader
	buf      []byte
	lo, hi   int
	consumed int64  // 已经从缓冲消费掉的字节总数（即 buf[lo] 的绝对位置）
	lineBuf  []byte // 跨行拼接用，长度受 ReadLine 的 limit 约束
}

func newStreamReader(r io.Reader) *streamReader {
	return &streamReader{r: r, buf: make([]byte, 0, 64*1024)}
}

// position 返回下一个待读字节的绝对位置。
func (s *streamReader) position() int64 { return s.consumed + int64(s.lo) }

// fill 保证 buf[lo:] 至少有一个字节，返回 false 表示干净 EOF。
func (s *streamReader) fill() (bool, error) {
	if s.lo < s.hi {
		return true, nil
	}
	// 缓冲已耗尽（lo==hi）：把已消费位置结算后复用底层数组。
	s.consumed += int64(s.lo)
	s.lo, s.hi = 0, 0
	for {
		n, err := s.r.Read(s.buf[:cap(s.buf)])
		if n == 0 && err == nil {
			continue // 合法但空的读取，重试
		}
		if n == 0 {
			return false, err // 干净 EOF（或读错误）：缓冲保持空
		}
		s.hi = n
		if err == io.EOF {
			err = nil // 本次有数据，EOF 留到下次读取时上报
		}
		return true, err
	}
}

// ReadLine 读取一行（返回内容不含行尾），lineEnd 为该行结束后下一字节的
// 绝对位置。流末尾存在未以换行结束的残留行时返回 ErrTruncated 与该行内容。
func (s *streamReader) ReadLine(limit int) (line []byte, lineStart, lineEnd int64, err error) {
	lineStart = s.position()
	s.lineBuf = s.lineBuf[:0]
	for {
		if s.lo < s.hi {
			if i := bytes.IndexByte(s.buf[s.lo:s.hi], '\n'); i >= 0 {
				s.lineBuf = append(s.lineBuf, s.buf[s.lo:s.lo+i]...)
				s.lo += i + 1
				return trimCR(s.lineBuf), lineStart, s.position(), nil
			}
			s.lineBuf = append(s.lineBuf, s.buf[s.lo:s.hi]...)
			s.lo = s.hi
			if len(s.lineBuf) > limit {
				return trimCR(s.lineBuf), lineStart, s.position(), ErrLineTooLong
			}
		}
		ok, ferr := s.fill()
		if !ok {
			if ferr == io.EOF && len(s.lineBuf) > 0 {
				return trimCR(s.lineBuf), lineStart, s.position(), ErrTruncated
			}
			return trimCR(s.lineBuf), lineStart, s.position(), ferr
		}
		if ferr != nil {
			return trimCR(s.lineBuf), lineStart, s.position(), ferr
		}
	}
}

// ReadFull 读取恰好 len(p) 字节到 p。
func (s *streamReader) ReadFull(p []byte) (start int64, err error) {
	start = s.position()
	for len(p) > 0 {
		if s.lo < s.hi {
			k := copy(p, s.buf[s.lo:s.hi])
			s.lo += k
			p = p[k:]
			continue
		}
		if _, err = s.fill(); err != nil {
			return start, err
		}
	}
	return start, nil
}

// Discard 跳过 n 字节，按缓冲块推进，不产生与 n 等大的内存分配。
func (s *streamReader) Discard(n int64) (start int64, err error) {
	start = s.position()
	remain := n
	for remain > 0 {
		if s.lo < s.hi {
			k := int64(s.hi - s.lo)
			if k > remain {
				k = remain
			}
			s.lo += int(k)
			remain -= k
			continue
		}
		if _, err = s.fill(); err != nil {
			return start, err
		}
	}
	return start, nil
}

// hashSink 把写入的数据同时喂给 CRC32 与（可选的）下游 Writer，并限制
// 总写入字节数，防止长度字段被伪造为巨值时无界分配/写入。
type hashSink struct {
	w      io.Writer // 可为 nil
	h      uint32
	remain int64
}

func (c *hashSink) Write(p []byte) (int, error) {
	if int64(len(p)) > c.remain {
		return 0, ErrPayloadTooLong
	}
	c.remain -= int64(len(p))
	if c.w != nil {
		if _, err := c.w.Write(p); err != nil {
			return 0, err
		}
	}
	c.h = crc32.Update(c.h, crc32.IEEETable, p)
	return len(p), nil
}

// 帧级错误。解析器不把它们当作致命错误，而是以错误事件上报后重新同步。
var (
	ErrLineTooLong    = errors.New("hbl: 行超过长度上限")
	ErrTruncated      = errors.New("hbl: 流在帧结束前截断")
	ErrPayloadTooLong = errors.New("hbl: payload 超过声明上限")
	ErrBadFrame       = errors.New("hbl: 帧格式错误")
	ErrBadCRC         = errors.New("hbl: CRC 校验失败")
)

// parseHeader 解析首部行。
func parseHeader(line []byte) (FrameHeader, error) {
	var h FrameHeader
	text := string(line)
	h.HeadLine = text
	if !strings.HasPrefix(text, MagicHead) {
		return h, fmt.Errorf("%w: 缺少首部标记 %q", ErrBadFrame, MagicHead)
	}
	rest := strings.TrimSpace(strings.TrimPrefix(text, MagicHead))
	if rest == "" {
		return h, fmt.Errorf("%w: 首部缺少属性", ErrBadFrame)
	}
	h.Attrs = make(map[string]string, 4)
	for _, kv := range strings.Split(rest, ";") {
		kv = strings.TrimSpace(kv)
		if kv == "" {
			continue
		}
		i := strings.IndexByte(kv, '=')
		if i <= 0 {
			return h, fmt.Errorf("%w: 属性 %q 不是 k=v 形式", ErrBadFrame, kv)
		}
		k := strings.TrimSpace(kv[:i])
		v := strings.TrimSpace(kv[i+1:])
		if k == "" {
			return h, fmt.Errorf("%w: 存在空属性名", ErrBadFrame)
		}
		h.Attrs[k] = v
	}
	typ, ok := h.Attrs["type"]
	if !ok {
		return h, fmt.Errorf("%w: 缺少 type 属性", ErrBadFrame)
	}
	switch FrameType(typ) {
	case FrameReading, FrameGaugeChange, FrameDatumConfirm, FrameNote:
	default:
		return h, fmt.Errorf("%w: 未知记录类型 %q", ErrBadFrame, typ)
	}
	h.Type = FrameType(typ)
	ls, ok := h.Attrs["len"]
	if !ok {
		return h, fmt.Errorf("%w: 缺少 len 属性", ErrBadFrame)
	}
	n, err := strconv.ParseInt(ls, 10, 64)
	if err != nil || n < 0 {
		return h, fmt.Errorf("%w: len 属性非法 %q", ErrBadFrame, ls)
	}
	h.Len = n
	return h, nil
}

// parseTrailer 解析尾部行并核对长度与 CRC。
func parseTrailer(line []byte, wantLen int64, wantCRC uint32) error {
	fields := strings.Fields(string(line))
	if len(fields) != 3 || fields[0] != MagicEnd {
		return fmt.Errorf("%w: 尾部应为 %q LEN CRC32", ErrBadFrame, MagicEnd)
	}
	n, err := strconv.ParseInt(fields[1], 10, 64)
	if err != nil || n != wantLen {
		return fmt.Errorf("%w: 尾部长度不匹配", ErrBadFrame)
	}
	got, err := strconv.ParseUint(fields[2], 16, 32)
	if err != nil {
		return fmt.Errorf("%w: 尾部 CRC 不是十六进制数", ErrBadFrame)
	}
	if uint32(got) != wantCRC {
		return fmt.Errorf("%w: 期望 %08x 实际 %08x", ErrBadCRC, wantCRC, got)
	}
	return nil
}

// resync 从当前位置开始寻找下一个首部标记，丢弃之间的垃圾字节。
// 标记必须出现在行首，且该行能解析为合法首部，才算重新同步成功。
// 返回跳过区间的起点与新帧首部行的起点。
func (p *Parser) resync(s *streamReader) (skippedFrom, frameAt int64, h FrameHeader, err error) {
	skippedFrom = s.position()
	for {
		line, lineStart, _, lerr := s.ReadLine(headerMaxBytes)
		if lerr != nil {
			return skippedFrom, s.position(), h, lerr
		}
		if !bytes.HasPrefix(line, []byte(MagicHead)) {
			continue
		}
		h, herr := parseHeader(line)
		if herr != nil {
			continue // 长得像但不是合法首部，继续找
		}
		return skippedFrom, lineStart, h, nil
	}
}
