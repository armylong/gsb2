package hbl

import (
	"bytes"
	"strings"
	"testing"
)

func TestMalformedHeaderVariants(t *testing.T) {
	good := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "1.0"), nil)
	cases := map[string][]byte{
		"缺魔数":    []byte("type=READING; len=1\n"),
		"坏属性":    []byte(MagicHead + " type=READING; badtoken\n"),
		"未知类型":   []byte(MagicHead + " type=WAT; len=1\n"),
		"缺len":   []byte(MagicHead + " type=READING\n"),
		"len非数字": []byte(MagicHead + " type=READING; len=xx\n"),
		"len为负":  []byte(MagicHead + " type=READING; len=-3\n"),
		"缺type":  []byte(MagicHead + " len=1\n"),
	}
	for name, bad := range cases {
		t.Run(name, func(t *testing.T) {
			stream := append(append([]byte{}, bad...), good...)
			events := collect(t, bytes.NewReader(stream))
			if len(events) != 2 {
				t.Fatalf("期望 坏首部事件+读数，得到 %d", len(events))
			}
			assertCode(t, events[0], ErrCodeGarbageSkipped)
			if events[1].Kind != EventReading {
				t.Fatal("重同步后应恢复解析")
			}
		})
	}
}

func TestMalformedTrailerVariants(t *testing.T) {
	payload := readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "1.0")
	head := MagicHead + " type=READING; len=" + itoa(len(payload)) + "\n"
	cases := map[string]string{
		"尾部字段数错":   head + string(payload) + MagicEnd + " 1\n",
		"尾部魔数错":    head + string(payload) + "#!XXX " + itoa(len(payload)) + " 00000000\n",
		"长度不符":     head + string(payload) + MagicEnd + " 999 00000000\n",
		"CRC非十六进制": head + string(payload) + MagicEnd + " " + itoa(len(payload)) + " zzzzzzzz\n",
	}
	for name, frame := range cases {
		t.Run(name, func(t *testing.T) {
			events := collect(t, bytes.NewReader([]byte(frame)))
			if len(events) != 1 {
				t.Fatalf("期望单个错误事件，得到 %d", len(events))
			}
			assertCode(t, events[0], ErrCodeBadFrame)
		})
	}
}

func TestRecordFieldErrors(t *testing.T) {
	cases := map[string][]byte{
		"字段重复": kvPayload("station=S1", "station=S2", "unit=U1", "gauge=G1",
			"time=2026-12-12T08:00:00+08:00", "reading=1.0"),
		"无等号行": kvPayload("station=S1", "garbage", "unit=U1", "gauge=G1"),
		"缺站号": kvPayload("unit=U1", "gauge=G1",
			"time=2026-12-12T08:00:00+08:00", "reading=1.0"),
		"读数非数":  readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "abc"),
		"读数NaN": readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "NaN"),
		"读数Inf": readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "+Inf"),
	}
	for name, p := range cases {
		t.Run(name, func(t *testing.T) {
			events := collect(t, bytes.NewReader(frameBytes(FrameReading, p, nil)))
			if events[0].Kind != EventError {
				t.Fatalf("期望错误事件，得到 %v", events[0])
			}
		})
	}
}

func TestScientificNotationFallback(t *testing.T) {
	// 科学计数法无法走定点整数，应退回浮点且 Exact=false，但仍可计算。
	var s []byte
	s = append(s, frameBytes(FrameDatumConfirm,
		recPayload("S1", "U1", "G1", "datum=0.5"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "1e2"), nil)...)
	events := collect(t, bytes.NewReader(s))
	ev := events[1]
	if !ev.LevelValid || ev.Level.Val != 100.5 {
		t.Fatalf("科学计数法回退浮点失败: %+v", ev.Level)
	}
	if ev.Level.Exact {
		t.Fatal("科学计数法结果不应标记为定点精确")
	}
}

func TestNegativeDecimalArithmetic(t *testing.T) {
	// 负零点（水尺零点在基准面之上时 datum 为负）走定点精确路径。
	var s []byte
	s = append(s, frameBytes(FrameDatumConfirm,
		recPayload("S1", "U1", "G1", "datum=-0.15"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "3.20"), nil)...)
	events := collect(t, bytes.NewReader(s))
	ev := events[1]
	if !ev.Level.Exact || ev.Level.Text != "3.05" {
		t.Fatalf("负数定点运算错误: %+v", ev.Level)
	}
}

func TestOversizedHeaderLineRejected(t *testing.T) {
	// 超长首部行触发 ErrLineTooLong 路径，其后仍可重同步。
	long := strings.Repeat("x", headerMaxBytes+10) + "\n"
	good := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "1.0"), nil)
	stream := append([]byte(long), good...)
	p := NewParser(bytes.NewReader(stream))
	ev, err := p.Next()
	if err != nil {
		t.Fatalf("超长行应转错误事件而非致命错误: %v", err)
	}
	if ev.Kind != EventError {
		t.Fatalf("期望错误事件，得到 %v", ev.Kind)
	}
}

func TestEventKindString(t *testing.T) {
	if EventReading.String() != "READING" || EventError.String() != "ERROR" {
		t.Fatal("EventKind.String 错误")
	}
	if (EventKind(99)).String() != "UNKNOWN" {
		t.Fatal("未知 kind 应返回 UNKNOWN")
	}
}

func TestParseErrorString(t *testing.T) {
	e := &ParseError{Code: "X", Message: "m", Range: Range{From: 1, To: 2}}
	if !strings.Contains(e.Error(), "X @[1,2): m") {
		t.Fatalf("错误文本格式不符: %q", e.Error())
	}
}

func TestRawFrameRejectsBadRange(t *testing.T) {
	if _, err := RawFrame(bytes.NewReader(nil), Range{From: 5, To: 2}); err == nil {
		t.Fatal("倒置范围应报错")
	}
}
