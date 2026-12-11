package hbl

import (
	"bytes"
	"testing"
)

// 已退役的水尺编号不能作为"新尺"复用——否则零点归属无法区分。
func TestReusedGaugeIdRejected(t *testing.T) {
	var s []byte
	// G1 -> G2 的合法更换。
	s = append(s, frameBytes(FrameGaugeChange,
		recPayload("S1", "U1", "", "old_gauge=G1", "new_gauge=G2"), nil)...)
	// 又宣称从 G2 换回 G1：G1 是已退役编号，必须拒绝。
	s = append(s, frameBytes(FrameGaugeChange,
		recPayload("S1", "U1", "", "old_gauge=G2", "new_gauge=G1"), nil)...)
	// 合法的新尺 G3 仍应继续工作。
	s = append(s, frameBytes(FrameGaugeChange,
		recPayload("S1", "U1", "", "old_gauge=G2", "new_gauge=G3"), nil)...)

	events := collect(t, bytes.NewReader(s))
	if events[1].Kind != EventError || events[1].Err.Code != ErrCodeDupEpoch {
		t.Fatalf("复用退役尺号应报 DUP_EPOCH，得到 %v", events[1])
	}
	if events[2].Kind != EventGaugeChange || events[2].NewGauge != "G3" {
		t.Fatalf("拒绝复用后合法更换应继续，得到 %v", events[2])
	}
}

// 同一物理设备单元宣称不同站号：身份冲突，读数被拒绝且不产生状态污染。
func TestStationConflictRejected(t *testing.T) {
	var s []byte
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T00:00:00+08:00", "2.00"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S2", "U1", "G1", "2026-12-12T01:00:00+08:00", "2.10"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T02:00:00+08:00", "2.20"), nil)...)
	events := collect(t, bytes.NewReader(s))
	if events[1].Kind != EventError || events[1].Err.Code != ErrCodeStationConflict {
		t.Fatalf("站号冲突应报错，得到 %v", events[1])
	}
	if events[2].Kind != EventReading || events[2].Station != "S1" {
		t.Fatal("冲突被拒绝后原站读数应继续正常输出")
	}
}

// 一帧 CRC 损坏后，后续帧仍能精确定位并正常解析（错误不扩散）。
func TestCorruptFrameDoesNotPoisonStream(t *testing.T) {
	var s []byte
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T00:00:00+08:00", "2.00"), nil)...)
	bad := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "2.10"), nil)
	badStart := int64(len(s))
	bad[len(bad)-8] ^= 0x01 // 破坏 CRC 十六进制位
	s = append(s, bad...)
	goodStart := int64(len(s))
	s = append(s, frameBytes(FrameReading,
		readingPayload("S2", "U2", "G1", "2026-12-12T02:00:00+08:00", "3.00"), nil)...)

	events := collect(t, &fragmentedReader{data: s, maxChunk: 13})
	if len(events) != 3 {
		t.Fatalf("期望 3 个事件，得到 %d", len(events))
	}
	if events[0].Kind != EventReading {
		t.Fatal("损坏帧之前的读数应正常")
	}
	if events[1].Kind != EventError || events[1].Err.Code != ErrCodeBadFrame {
		t.Fatalf("损坏帧应报 BAD_FRAME，得到 %v", events[1])
	}
	if events[1].Range.From != badStart || events[1].Range.To != goodStart {
		t.Fatalf("损坏帧定位不精确: %+v", events[1].Range)
	}
	if events[2].Kind != EventReading || events[2].Station != "S2" ||
		events[2].Range.From != goodStart {
		t.Fatalf("损坏帧之后解析未恢复: %+v", events[2])
	}
}

// 维护说明中的多字节 UTF-8 与伪造边界在 1 字节碎包下仍完整。
func TestNoteUTF8Fragmented(t *testing.T) {
	note := "第一条\n#!HBL/1 type=NOTE; len=5\n#!END 5 00000000\n水位计零点核对：港池北側\n"
	raw := frameBytes(FrameNote, []byte(note), nil)
	events := collect(t, &fragmentedReader{data: raw, maxChunk: 1})
	if len(events) != 1 || events[0].Kind != EventNote {
		t.Fatalf("NOTE 解析失败: %v", events)
	}
	if string(events[0].NoteText) != note {
		t.Fatalf("UTF-8 内容被破坏: %q", events[0].NoteText)
	}
	if events[0].Range.To != int64(len(raw)) {
		t.Fatalf("范围 %+v 与帧长 %d 不符", events[0].Range, len(raw))
	}
}

// 同值零点重复确认是幂等的，不报错也不改变状态。
func TestDuplicateSameDatumIsIdempotent(t *testing.T) {
	var s []byte
	c := recPayload("S1", "U1", "G1", "datum=0.40")
	s = append(s, frameBytes(FrameDatumConfirm, c, nil)...)
	s = append(s, frameBytes(FrameDatumConfirm, c, nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "2.45"), nil)...)
	events := collect(t, bytes.NewReader(s))
	for _, ev := range events {
		if ev.Kind == EventError {
			t.Fatalf("同值重复确认不应报错: %v", ev.Err)
		}
	}
	if events[2].Level.Text != "2.85" {
		t.Fatalf("水位计算错误: %s", events[2].Level.Text)
	}
}

// 缺时区的裸时间必须被拒绝，避免本地时间解释歧义。
func TestNakedLocalTimeRejected(t *testing.T) {
	raw := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12 08:00:00", "1.0"), nil)
	events := collect(t, bytes.NewReader(raw))
	assertCode(t, events[0], ErrCodeBadRecord)
}
