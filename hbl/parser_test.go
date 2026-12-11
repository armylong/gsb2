package hbl

import (
	"bytes"
	"io"
	"strings"
	"testing"
	"time"
)

func TestNoteWithFakeBoundariesAndNewlines(t *testing.T) {
	note := "维护记录：停电更换水尺\n" +
		"现场看到 #!HBL/1 type=READING; len=99 字样\n" +
		"#!END 99 deadbeef 是抄在本子上的，不是真帧\n" +
		"多行说明结束。\n"
	var stream []byte
	stream = append(stream, frameBytes(FrameNote, []byte(note), map[string]string{"ticket": "M-77"})...)
	stream = append(stream, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G2", "2026-12-12T09:00:00+08:00", "2.10"), nil)...)

	events := collect(t, &fragmentedReader{data: stream, maxChunk: 11})
	if len(events) != 2 {
		t.Fatalf("期望 NOTE + READING 两个事件，得到 %d: %v", len(events), events)
	}
	if events[0].Kind != EventNote || string(events[0].NoteText) != note {
		t.Fatalf("NOTE 内容未原样保留: %q", events[0].NoteText)
	}
	if events[1].Kind != EventReading || events[1].Gauge != "G2" {
		t.Fatalf("伪造边界干扰了后续帧解析: %v", events[1])
	}
}

// 需求 1：记录可表达站号、设备更换、时间与读数。
func TestGaugeChangeIsRepresented(t *testing.T) {
	change := kvPayload("station=S1", "unit=U1", "old_gauge=G1", "new_gauge=G2")
	stream := frameBytes(FrameGaugeChange, change, nil)
	events := collect(t, bytes.NewReader(stream))
	if len(events) != 1 || events[0].Kind != EventGaugeChange {
		t.Fatalf("期望更换事件，得到 %v", events)
	}
	if events[0].OldGauge != "G1" || events[0].NewGauge != "G2" {
		t.Fatalf("更换字段错误: %+v", events[0])
	}
}

// 需求 2：多站交错、任意分段，解析结果与整段传输一致。
func TestInterleavedStationsFragmented(t *testing.T) {
	reference := buildInterleavedStream(t)
	whole := collect(t, bytes.NewReader(reference))
	frag := collect(t, &fragmentedReader{data: reference, maxChunk: 1})
	if len(whole) != len(frag) {
		t.Fatalf("事件数不同: %d vs %d", len(whole), len(frag))
	}
	for i := range whole {
		a, b := whole[i], frag[i]
		if a.Kind != b.Kind || a.Station != b.Station || a.Range != b.Range ||
			!bytes.Equal(a.Raw, b.Raw) || a.Reading.Text != b.Reading.Text {
			t.Fatalf("事件 %d 在分段传输下解释不一致", i)
		}
	}
}

func buildInterleavedStream(t *testing.T) []byte {
	var s []byte
	for i := 0; i < 6; i++ {
		station := "S" + itoa(i%2+1)
		unit := "U" + itoa(i%2+1)
		s = append(s, frameBytes(FrameReading,
			readingPayload(station, unit, "G1",
				"2026-12-12T0"+itoa(i)+":00:00+08:00", "1."+itoa(i)), nil)...)
	}
	return s
}

// 需求 2 的核心：两个站同号（换设备后 station 不变、unit 变）的读数
// 不能相互补齐——各自独立成序列，缺行就是缺行。
func TestSameStationDifferentUnitNeverMerges(t *testing.T) {
	var s []byte
	// 旧设备 U1 缺了 02:00、03:00 两行后停电；新设备 U2 续传同站号。
	s = append(s, frameBytes(FrameReading,
		readingPayload("S9", "U1", "G1", "2026-12-12T00:00:00+08:00", "3.00"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S9", "U1", "G1", "2026-12-12T01:00:00+08:00", "3.10"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S9", "U2", "G9", "2026-12-12T02:00:00+08:00", "1.50"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S9", "U2", "G9", "2026-12-12T03:00:00+08:00", "1.52"), nil)...)

	events := collect(t, bytes.NewReader(s))
	var u1, u2 []*Event
	for _, ev := range events {
		switch ev.Unit {
		case "U1":
			u1 = append(u1, ev)
		case "U2":
			u2 = append(u2, ev)
		}
	}
	if len(u1) != 2 || len(u2) != 2 {
		t.Fatalf("两单元应各 2 条独立读数，得到 U1=%d U2=%d", len(u1), len(u2))
	}
	// U1 序列中不存在被 U2 数据填补的行；它在 01:00 后就结束了。
	last := u1[len(u1)-1]
	if last.Time.Hour() != 1 {
		t.Fatalf("U1 被其他设备的数据补齐: %+v", last)
	}
}

// 需求 3：零点确认前只输出可独立核对的原读数（LevelValid=false）。
func TestRawOnlyUntilDatumConfirmed(t *testing.T) {
	var s []byte
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T00:00:00+08:00", "2.35"), nil)...)
	first := collect(t, bytes.NewReader(s))
	ev := first[0]
	if ev.LevelValid {
		t.Fatal("零点未确认时不应给出水位")
	}
	if ev.Reading.Text != "2.35" {
		t.Fatalf("原读数必须保留，得到 %s", ev.Reading.Text)
	}

	// 确认零点 0.40 之后，同一水尺的新读数才能算出水位。
	confirm := kvPayload("station=S1", "unit=U1", "gauge=G1", "datum=0.40")
	s = append(s, frameBytes(FrameDatumConfirm, confirm, nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "2.45"), nil)...)
	events := collect(t, bytes.NewReader(s))
	if events[0].LevelValid {
		t.Fatal("历史读数不可被晚到的确认回填")
	}
	var later *Event
	for _, e := range events {
		if e.Kind == EventReading && e.Time.Hour() == 1 {
			later = e
		}
	}
	if later == nil || !later.LevelValid || later.Level.Text != "2.85" {
		t.Fatalf("确认后读数应得到水位 2.85，得到 %+v", later)
	}
}

// 需求 3：晚到的维护说明（NOTE）绝不修改任何状态。
func TestLateNoteDoesNotMutateState(t *testing.T) {
	var s []byte
	confirm := recPayload("S1", "U1", "G1", "datum=0.40")
	s = append(s, frameBytes(FrameDatumConfirm, confirm, nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "2.45"), nil)...)
	// 一份迟到的、内容声称"零点改成 9.99"的维护说明。
	s = append(s, frameBytes(FrameNote,
		[]byte("补录：零点其实是 9.99，请覆盖\n#!HBL/1 type=DATUM_CONFIRM; len=1\n"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T02:00:00+08:00", "2.50"), nil)...)

	events := collect(t, bytes.NewReader(s))
	for _, ev := range events {
		if ev.Kind == EventReading && !ev.LevelValid {
			t.Fatalf("NOTE 之后读数丢失已确认零点: %+v", ev)
		}
		if ev.Kind == EventReading && ev.Level.Text == "12.49" {
			t.Fatal("NOTE 中的文字被当成零点变更执行了")
		}
	}
}

// 需求 3：同一水尺重复确认不同零点——已确认数据不可被悄悄改掉。
func TestConflictingDatumIsRejected(t *testing.T) {
	var s []byte
	c1 := recPayload("S1", "U1", "G1", "datum=0.40")
	c2 := recPayload("S1", "U1", "G1", "datum=9.99")
	s = append(s, frameBytes(FrameDatumConfirm, c1, nil)...)
	s = append(s, frameBytes(FrameDatumConfirm, c2, nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "2.45"), nil)...)
	events := collect(t, bytes.NewReader(s))
	var errEv *Event
	for _, ev := range events {
		if ev.Kind == EventError {
			errEv = ev
		}
		if ev.Kind == EventReading && ev.Level.Text != "2.85" {
			t.Fatalf("冲突零点污染了已确认数据，水位=%s", ev.Level.Text)
		}
	}
	if errEv == nil || errEv.Err.Code != ErrCodeDupEpoch {
		t.Fatalf("应产生冲突错误事件，得到 %v", errEv)
	}
}

// 需求 4：不可能的设备更换有明确位置，旧读数保留，后续站点继续输出。
func TestImpossibleGaugeChange(t *testing.T) {
	var s []byte
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T00:00:00+08:00", "2.00"), nil)...)
	// 当前尺是 G1，却宣称从 G7 换过来——不可能的更换。
	bad := recPayload("S1", "U1", "", "old_gauge=G7", "new_gauge=G2")
	badFrame := frameBytes(FrameGaugeChange, bad, nil)
	badStart := int64(len(s))
	s = append(s, badFrame...)
	// 另一个站的读数不应受影响。
	s = append(s, frameBytes(FrameReading,
		readingPayload("S2", "U2", "G1", "2026-12-12T00:05:00+08:00", "5.00"), nil)...)
	// 本站正确的更换与确认仍可继续。
	good := recPayload("S1", "U1", "", "old_gauge=G1", "new_gauge=G2")
	s = append(s, frameBytes(FrameGaugeChange, good, nil)...)
	confirm := recPayload("S1", "U1", "G2", "datum=0.10")
	s = append(s, frameBytes(FrameDatumConfirm, confirm, nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G2", "2026-12-12T01:00:00+08:00", "2.20"), nil)...)

	events := collect(t, bytes.NewReader(s))
	var errEv *Event
	var readings int
	for _, ev := range events {
		if ev.Kind == EventError {
			errEv = ev
		}
		if ev.Kind == EventReading {
			readings++
		}
	}
	if errEv == nil || errEv.Err.Code != ErrCodeGaugeMismatch {
		t.Fatalf("期望 GAUGE_MISMATCH，得到 %v", errEv)
	}
	if errEv.Range.From != badStart || errEv.Range.To != badStart+int64(len(badFrame)) {
		t.Fatalf("错误位置不精确: %+v", errEv.Range)
	}
	if readings != 3 {
		t.Fatalf("旧读数与后续站点读数都应保留，期望 3 条读数，得到 %d", readings)
	}
	last := events[len(events)-1]
	if !last.LevelValid || last.Level.Text != "2.30" {
		t.Fatalf("修复后站点应能继续确认并输出水位，得到 %+v", last)
	}
}

// 零点确认先于任何读数到达（停电恢复的常见顺序）：建立独立的已确认
// 纪元，且零点严格按水尺号隔离，不串到同单元的其他尺。
func TestDatumConfirmCreatesIsolatedEpoch(t *testing.T) {
	var s []byte
	confirm := recPayload("S1", "U1", "GHOST", "datum=1.00")
	s = append(s, frameBytes(FrameDatumConfirm, confirm, nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "GHOST", "2026-12-12T00:00:00+08:00", "2.00"), nil)...)
	// 同单元另一把尺：不应凭空得到 GHOST 的零点。
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T00:05:00+08:00", "2.00"), nil)...)
	events := collect(t, bytes.NewReader(s))
	if events[0].Kind != EventDatumConfirmed {
		t.Fatalf("零点确认应成为确认事件，得到 %v", events[0].Err)
	}
	var ghost, other *Event
	for _, ev := range events {
		if ev.Kind != EventReading {
			continue
		}
		switch ev.Gauge {
		case "GHOST":
			ghost = ev
		case "G1":
			other = ev
		}
	}
	if ghost == nil || !ghost.LevelValid || ghost.Level.Text != "3.00" {
		t.Fatalf("GHOST 读数应得到确认水位 3.00，得到 %+v", ghost)
	}
	if other == nil || other.LevelValid {
		t.Fatalf("零点串到了其他水尺: %+v", other)
	}
}

// 读数先于更换通告到达：临时纪元可被后到的更换通告追认。
func TestProvisionalEpochRatified(t *testing.T) {
	var s []byte
	// G2 的读数先到（G1 此前存在）。
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T00:00:00+08:00", "2.00"), nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G2", "2026-12-12T01:00:00+08:00", "2.10"), nil)...)
	change := recPayload("S1", "U1", "", "old_gauge=G1", "new_gauge=G2")
	s = append(s, frameBytes(FrameGaugeChange, change, nil)...)
	events := collect(t, bytes.NewReader(s))
	var prov, ratified *Event
	for _, ev := range events {
		if ev.Kind == EventReading && ev.Gauge == "G2" {
			prov = ev
		}
		if ev.Kind == EventGaugeChange {
			ratified = ev
		}
	}
	if !prov.Provisional {
		t.Fatal("先到的 G2 读数应标记为临时")
	}
	if ratified == nil {
		t.Fatal("更换通告应成功追认临时纪元")
	}
}

// 缺字段、坏时间、越界读数都定位为 BAD_RECORD / BAD_VALUE，不中断解析。
func TestMalformedRecords(t *testing.T) {
	missing := kvPayload("station=S1", "unit=U1", "gauge=G1") // 无 time/reading
	badTime := kvPayload("station=S1", "unit=U1", "gauge=G1",
		"time=2026-12-12 08:00:00", "reading=1.0") // 无时区偏移
	huge := kvPayload("station=S1", "unit=U1", "gauge=G1",
		"time=2026-12-12T08:00:00+08:00", "reading=9e9")
	good := readingPayload("S2", "U2", "G1", "2026-12-12T08:00:00+08:00", "1.0")

	var s []byte
	s = append(s, frameBytes(FrameReading, missing, nil)...)
	s = append(s, frameBytes(FrameReading, badTime, nil)...)
	s = append(s, frameBytes(FrameReading, huge, nil)...)
	s = append(s, frameBytes(FrameReading, good, nil)...)
	events := collect(t, bytes.NewReader(s))
	assertCode(t, events[0], ErrCodeBadRecord)
	assertCode(t, events[1], ErrCodeBadRecord)
	assertCode(t, events[2], ErrCodeBadValue)
	if events[3].Kind != EventReading {
		t.Fatalf("坏记录之后解析应继续，得到 %v", events[3])
	}
}

func TestLocalTimeInterpretation(t *testing.T) {
	raw := frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T08:00:00+08:00", "1.0"), nil)
	ev := collect(t, bytes.NewReader(raw))[0]
	want := time.Date(2026, 12, 12, 8, 0, 0, 0, time.FixedZone("+08:00", 8*3600))
	if !ev.Time.Equal(want) || ev.TimeOffset != 8*3600 {
		t.Fatalf("本地时间解释错误: %v off=%d", ev.Time, ev.TimeOffset)
	}
}

func TestDecimalExactArithmetic(t *testing.T) {
	var s []byte
	confirm := recPayload("S1", "U1", "G1", "datum=0.1")
	s = append(s, frameBytes(FrameDatumConfirm, confirm, nil)...)
	s = append(s, frameBytes(FrameReading,
		readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "0.2"), nil)...)
	events := collect(t, bytes.NewReader(s))
	ev := events[len(events)-1]
	if ev.Level.Text != "0.3" {
		t.Fatalf("定点运算应得到精确 0.3，得到 %s", ev.Level.Text)
	}
}

// 首批读数在流尚未结束时即可使用（Next 逐帧返回，不等待 EOF）。
func TestFirstReadingsAvailableBeforeEOF(t *testing.T) {
	pr, pw := io.Pipe()
	p := NewParser(pr)
	go func() {
		w := NewWriter(pw)
		_ = w.WriteFrame(FrameReading,
			readingPayload("S1", "U1", "G1", "2026-12-12T00:00:00+08:00", "1.0"), nil)
		// 保持管道开启，模拟流未结束。
		time.Sleep(200 * time.Millisecond)
		_ = w.WriteFrame(FrameReading,
			readingPayload("S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "1.1"), nil)
		_ = pw.Close()
	}()
	ev, err := p.Next()
	if err != nil || ev.Kind != EventReading {
		t.Fatalf("首批读数未在 EOF 前可用: %v %v", ev, err)
	}
	if ev.Reading.Text != "1.0" {
		t.Fatalf("首帧读数错误: %s", ev.Reading.Text)
	}
	rest := 0
	_ = Drain(p, func(e *Event) error { rest++; return nil })
	if rest != 1 {
		t.Fatalf("后续事件丢失: %d", rest)
	}
}

func TestWriterNoteStreaming(t *testing.T) {
	text := strings.Repeat("维护说明\n", 100)
	var buf bytes.Buffer
	w := NewWriter(&buf)
	if err := w.WriteNote(strings.NewReader(text), int64(len(text)), nil); err != nil {
		t.Fatal(err)
	}
	events := collect(t, bytes.NewReader(buf.Bytes()))
	if len(events) != 1 || events[0].Kind != EventNote {
		t.Fatalf("流式 NOTE 往返失败: %v", events)
	}
	if string(events[0].NoteText) != text {
		t.Fatal("NOTE 文本不一致")
	}
}
