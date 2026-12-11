package hbl

import (
	"bytes"
	"fmt"
	"hash/crc32"
	"io"
	"sort"
	"strings"
	"testing"
)

// frameBytes 构造一帧完整字节（与 Writer 输出同构，测试中独立实现以便交叉验证）。
func frameBytes(typ FrameType, payload []byte, extra map[string]string) []byte {
	keys := make([]string, 0, len(extra))
	for k := range extra {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	attrs := []string{"type=" + string(typ), fmt.Sprintf("len=%d", len(payload))}
	for _, k := range keys {
		attrs = append(attrs, k+"="+extra[k])
	}
	var b bytes.Buffer
	fmt.Fprintf(&b, "%s %s\n", MagicHead, strings.Join(attrs, "; "))
	b.Write(payload)
	fmt.Fprintf(&b, "%s %d %08x\n", MagicEnd, len(payload), crc32.ChecksumIEEE(payload))
	return b.Bytes()
}

func kvPayload(kv ...string) []byte {
	return []byte(strings.Join(kv, "\n") + "\n")
}

// recPayload 构造结构化记录 payload：前三个裸 token 自动补成
// station=/unit=/gauge=，其余参数必须是完整 k=v。
func recPayload(station, unit, gauge string, kv ...string) []byte {
	fields := []string{"station=" + station, "unit=" + unit}
	if gauge != "" {
		fields = append(fields, "gauge="+gauge)
	}
	return kvPayload(append(fields, kv...)...)
}

func readingPayload(station, unit, gauge, ts, reading string) []byte {
	return kvPayload(
		"station="+station,
		"unit="+unit,
		"gauge="+gauge,
		"time="+ts,
		"reading="+reading,
	)
}

// fragmentedReader 每次 Read 最多返回 maxChunk 字节，模拟任意分段传输。
type fragmentedReader struct {
	data     []byte
	pos      int
	maxChunk int
}

func (f *fragmentedReader) Read(p []byte) (int, error) {
	if f.pos >= len(f.data) {
		return 0, io.EOF
	}
	n := f.maxChunk
	if n > len(f.data)-f.pos {
		n = len(f.data) - f.pos
	}
	if n > len(p) {
		n = len(p)
	}
	copy(p, f.data[f.pos:f.pos+n])
	f.pos += n
	if f.pos >= len(f.data) {
		return n, io.EOF // 最后一块同时带回数据与 EOF
	}
	return n, nil
}

func collect(t *testing.T, r io.Reader, opts ...func(*Parser)) []*Event {
	t.Helper()
	p := NewParser(r)
	for _, o := range opts {
		o(p)
	}
	var out []*Event
	err := Drain(p, func(ev *Event) error {
		out = append(out, ev)
		return nil
	})
	if err != nil && err != io.EOF {
		t.Fatalf("Drain 致命错误: %v", err)
	}
	return out
}

func assertCode(t *testing.T, ev *Event, code string) {
	t.Helper()
	if ev.Kind != EventError || ev.Err.Code != code {
		t.Fatalf("期望错误 %s，得到 %v", code, ev)
	}
}
