// Package stream 以固定大小的字节块从输入读取“逻辑行”。
//
// 关键性质：换行切分只在 0x0A 处发生，绝不在一个 UTF-8 多字节序列
// 中间切开。因此无论调用方用多大的 chunkSize（哪怕是 1），读到的行
// 序列（含行号、全局字节偏移）都完全一致——清单的字节在哪里断开，
// 解析结果都一样。
package stream

import (
	"errors"
	"io"
)

// Line 是一条逻辑行：不含行尾的 \n（也去掉紧随其后的 \r）。
type Line struct {
	Text   []byte // 行内容（不保留 \n / \r\n）
	LineNo int64  // 从 1 开始的逻辑行号
	Offset int64  // 本行第一个字节在原始清单中的全局偏移
}

// Reader 逐行产出，内部只持有“不足一行”的残留字节，常驻内存 O(最长行)。
type Reader struct {
	r         io.Reader
	chunkSize int
	buf       []byte // 工作缓冲，长度 chunkSize
	carry     []byte // 上一块末尾不足一行的残留
	off       int64  // 已从底层读走并消费的总字节数
	lineNo    int64  // 下一条逻辑行的行号
	started   bool
}

// NewReader 构造逐行读取器。chunkSize <= 0 时使用默认值 4096。
func NewReader(r io.Reader, chunkSize int) *Reader {
	if chunkSize <= 0 {
		chunkSize = 4096
	}
	return &Reader{r: r, chunkSize: chunkSize, buf: make([]byte, chunkSize)}
}

// Next 返回下一条逻辑行。io.EOF 表示输入正常结束。
func (r *Reader) Next() (Line, error) {
	for {
		// 在 carry 中寻找换行。
		if i := indexByte(r.carry, '\n'); i >= 0 {
			return r.emit(i, true), nil
		}
		// 没有换行：再读一块拼进来。
		n, err := r.r.Read(r.buf)
		if n > 0 {
			r.carry = append(r.carry, r.buf[:n]...)
			r.off += int64(n)
			// 读到内容后立刻再找一次换行，避免无意义的下一轮 Read。
			if i := indexByte(r.carry, '\n'); i >= 0 {
				return r.emit(i, true), nil
			}
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				// 末尾最后一行可能没有换行。
				if len(r.carry) > 0 {
					return r.emit(len(r.carry), false), nil
				}
				return Line{}, io.EOF
			}
			return Line{}, err
		}
	}
}

// emit 从 carry 头部取出一条长度为 idx（含 idx 处的换行判断）的行。
func (r *Reader) emit(idx int, hasNL bool) Line {
	raw := r.carry[:idx]
	// 兼容 CRLF：去掉行尾的 \r。
	if l := len(raw); l > 0 && raw[l-1] == '\r' {
		raw = raw[:l-1]
	}
	lineOff := r.off - int64(len(r.carry))
	if hasNL {
		r.carry = r.carry[idx+1:]
	} else {
		r.carry = r.carry[idx:]
	}
	if !r.started {
		r.started = true
		// 跳过文件开头的 UTF-8 BOM（EF BB BF），只跳一次。
		if len(raw) >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
			raw = raw[3:]
			lineOff += 3
		}
	}
	r.lineNo++
	return Line{Text: append([]byte(nil), raw...), LineNo: r.lineNo, Offset: lineOff}
}

// indexByte 不依赖 bytes 包，语义同 bytes.IndexByte。
func indexByte(b []byte, c byte) int {
	for i, x := range b {
		if x == c {
			return i
		}
	}
	return -1
}
