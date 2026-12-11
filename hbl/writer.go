package hbl

import (
	"fmt"
	"hash/crc32"
	"io"
	"sort"
	"strings"
)

// Writer 把记录按帧格式写入底层流。写入是流式的：NOTE 等大帧通过
// WriteNote 直接拷贝 Reader，不会整体读进内存。
type Writer struct {
	w io.Writer
}

// NewWriter 创建帧写入器。
func NewWriter(w io.Writer) *Writer { return &Writer{w: w} }

func encodeHeader(typ FrameType, n int64, extra map[string]string) string {
	attrs := make([]string, 0, len(extra)+2)
	attrs = append(attrs, "type="+string(typ), fmt.Sprintf("len=%d", n))
	keys := make([]string, 0, len(extra))
	for k := range extra {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		attrs = append(attrs, k+"="+extra[k])
	}
	return MagicHead + " " + strings.Join(attrs, "; ") + "\n"
}

// WriteFrame 写一帧已完整持有的 payload（结构化记录用）。
func (w *Writer) WriteFrame(typ FrameType, payload []byte, extra map[string]string) error {
	if _, err := io.WriteString(w.w, encodeHeader(typ, int64(len(payload)), extra)); err != nil {
		return err
	}
	if _, err := w.w.Write(payload); err != nil {
		return err
	}
	_, err := fmt.Fprintf(w.w, "%s %d %08x\n", MagicEnd, len(payload), crc32.ChecksumIEEE(payload))
	return err
}

// WriteNote 流式写一帧 NOTE：payload 从 r 拷贝 declaredLen 字节。
// 调用方必须保证 r 恰好提供 declaredLen 字节；实际 CRC 以拷贝到的内容计算，
// 长度不足会返回错误且写出一帧无法自洽的内容（上层应中止该流）。
func (w *Writer) WriteNote(r io.Reader, declaredLen int64, extra map[string]string) error {
	if declaredLen < 0 {
		return fmt.Errorf("hbl: NOTE 长度不能为负")
	}
	if _, err := io.WriteString(w.w, encodeHeader(FrameNote, declaredLen, extra)); err != nil {
		return err
	}
	h := crc32.NewIEEE()
	mw := io.MultiWriter(w.w, h)
	n, err := io.CopyN(mw, r, declaredLen)
	if err != nil {
		return err
	}
	_, err = fmt.Fprintf(w.w, "%s %d %08x\n", MagicEnd, n, h.Sum32())
	return err
}
