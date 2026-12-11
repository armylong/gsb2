package hbl

import (
	"io"
)

// RawFrame 按事件的字节范围从可定位输入中回读完整帧原文。
// 解析大 NOTE 帧时事件不携带 Raw（内存保护），需要原文时用本函数回读；
// 典型用法是把输入流同时落盘，再以 *os.File 调用。
func RawFrame(rs io.ReadSeeker, r Range) ([]byte, error) {
	if r.To < r.From {
		return nil, ErrBadFrame
	}
	if _, err := rs.Seek(r.From, io.SeekStart); err != nil {
		return nil, err
	}
	out := make([]byte, r.To-r.From)
	if _, err := io.ReadFull(rs, out); err != nil {
		return nil, err
	}
	return out, nil
}

// Drain 消费解析器直到 io.EOF，对每个事件调用 fn。fn 返回错误会中止消费。
func Drain(p *Parser, fn func(*Event) error) error {
	for {
		ev, err := p.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if err := fn(ev); err != nil {
			return err
		}
	}
}
