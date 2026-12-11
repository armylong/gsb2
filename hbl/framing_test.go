package hbl

import (
	"bytes"
	"io"
	"testing"
)

func TestWriterReaderRoundtrip(t *testing.T) {
	payload := []byte("station=S1\nunit=U1\ngauge=G1\ntime=2026-12-12T08:00:00+08:00\nreading=1.23\n")
	var buf bytes.Buffer
	w := NewWriter(&buf)
	if err := w.WriteFrame(FrameReading, payload, nil); err != nil {
		t.Fatal(err)
	}
	raw := buf.Bytes()

	events := collect(t, &fragmentedReader{data: raw, maxChunk: 3})
	if len(events) != 1 {
		t.Fatalf("期望 1 个事件，得到 %d", len(events))
	}
	ev := events[0]
	if ev.Kind != EventReading {
		t.Fatalf("期望读数事件，得到 %s", ev.Kind)
	}
	// 字节范围必须精确覆盖整帧，原文可逐字节核对。
	if ev.Range.From != 0 || ev.Range.To != int64(len(raw)) {
		t.Fatalf("范围 %+v 与帧长度 %d 不符", ev.Range, len(raw))
	}
	if !bytes.Equal(ev.Raw, raw) {
		t.Fatalf("Raw 与帧原文不一致\nraw=%q\nev =%q", raw, ev.Raw)
	}
}

func TestByteRangesAreContiguousAcrossFrames(t *testing.T) {
	var stream []byte
	for i := 0; i < 5; i++ {
		stream = append(stream, frameBytes(FrameReading,
			readingPayload("S1", "U1", "G1", "2026-12-12T08:00:0"+itoa(i)+"+08:00", "1.0"), nil)...)
	}
	events := collect(t, &fragmentedReader{data: stream, maxChunk: 7})
	var pos int64
	for i, ev := range events {
		if ev.Range.From != pos {
			t.Fatalf("事件 %d 起点 %d，期望 %d", i, ev.Range.From, pos)
		}
		if !bytes.Equal(ev.Raw, stream[pos:ev.Range.To]) {
			t.Fatalf("事件 %d 原文与流切片不一致", i)
		}
		pos = ev.Range.To
	}
	if pos != int64(len(stream)) {
		t.Fatalf("最终位置 %d 与流长度 %d 不符", pos, len(stream))
	}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var b []byte
	for i > 0 {
		b = append([]byte{byte('0' + i%10)}, b...)
		i /= 10
	}
	return string(b)
}

func TestCRCCorruptionIsLocated(t *testing.T) {
	raw := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "1.0"), nil)
	// 篡改 payload 中间一个字节。
	raw[len(raw)/2] ^= 0xFF
	events := collect(t, bytes.NewReader(raw))
	if len(events) != 1 {
		t.Fatalf("期望 1 个错误事件，得到 %d", len(events))
	}
	assertCode(t, events[0], ErrCodeBadFrame)
	if events[0].Err.Range.To != int64(len(raw)) {
		t.Fatalf("错误范围未覆盖整帧: %+v", events[0].Err.Range)
	}
}

func TestTruncatedStream(t *testing.T) {
	raw := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "1.0"), nil)
	cut := len(raw) - 4 // 尾部被切掉
	events := collect(t, bytes.NewReader(raw[:cut]))
	if len(events) != 1 {
		t.Fatalf("期望 1 个截断事件，得到 %d", len(events))
	}
	assertCode(t, events[0], ErrCodeTruncated)
}

func TestGarbageAndResync(t *testing.T) {
	good := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "1.0"), nil)
	garbage := []byte("随机乱码#!HBL/1 不是合法首部\n更多垃圾\n")
	stream := append(garbage, good...)
	events := collect(t, &fragmentedReader{data: stream, maxChunk: 5})
	if len(events) != 2 {
		t.Fatalf("期望 垃圾+读数 两个事件，得到 %d", len(events))
	}
	assertCode(t, events[0], ErrCodeGarbageSkipped)
	if events[0].Range.From != 0 || events[0].Range.To != int64(len(garbage)) {
		t.Fatalf("垃圾区间 %+v 不等于 [%d,%d)", events[0].Range, 0, len(garbage))
	}
	if events[1].Kind != EventReading {
		t.Fatalf("重新同步后应正常读到读数，得到 %v", events[1])
	}
	if events[1].Range.From != int64(len(garbage)) {
		t.Fatalf("读数起点未接上垃圾区间终点")
	}
}

func TestEmptyStream(t *testing.T) {
	p := NewParser(bytes.NewReader(nil))
	if _, err := p.Next(); err != io.EOF {
		t.Fatalf("空流应返回 EOF，得到 %v", err)
	}
}

func TestPayloadTooLong(t *testing.T) {
	big := make([]byte, 2048)
	raw := frameBytes(FrameReading, big, nil)
	p := NewParser(bytes.NewReader(raw))
	p.MaxPayload = 1024
	events := collect(t, bytes.NewReader(raw), func(q *Parser) { q.MaxPayload = 1024 })
	assertCode(t, events[0], ErrCodePayloadTooLong)
}
