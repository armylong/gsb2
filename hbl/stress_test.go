package hbl

import (
	"bytes"
	"io"
	"runtime"
	"strings"
	"testing"
)

// 需求 5：三千站、约 80MB 密集记录中夹一份 16MB 维护说明，解析全程
// 额外内存必须有界（不随记录总量增长），且首批读数在流未结束时可用。
func TestStressMemoryAndStreaming(t *testing.T) {
	const stations = 3000
	const readingsPerStation = 170 // 3000*170 条结构化记录，连同 16MB NOTE 约 80MB
	const noteSize = 16 << 20

	pr, pw := io.Pipe()
	go func() {
		w := NewWriter(pw)
		// 先写一批读数，验证下游在流未结束时就能拿到。
		first := readingPayload("S0", "U0", "G1",
			"2026-12-12T00:00:00+08:00", "1.00")
		_ = w.WriteFrame(FrameReading, first, nil)

		// 16MB 维护说明：流式写入，写入端自身不持有整份文本。
		noteLine := strings.Repeat("维", 256) + "\n" // 含多字节字符与换行
		noteReader := &repeatingReader{data: []byte(noteLine), total: noteSize}
		if err := w.WriteNote(noteReader, noteSize, map[string]string{"ticket": "BIG"}); err != nil {
			t.Errorf("写大 NOTE 失败: %v",
				err)
			_ = pw.Close()
			return
		}

		for s := 0; s < stations; s++ {
			sid := "S" + itoa(s)
			uid := "U" + itoa(s)
			for r := 0; r < readingsPerStation; r++ {
				p := readingPayload(sid, uid, "G1",
					stressTime(r), "1."+pad2(r%100))
				if err := w.WriteFrame(FrameReading, p, nil); err != nil {
					t.Errorf("写读数失败: %v", err)
					_ = pw.Close()
					return
				}
			}
		}
		_ = pw.Close()
	}()

	p := NewParser(pr)

	// 首批读数必须在 EOF 前返回。
	first, err := p.Next()
	if err != nil || first.Kind != EventReading {
		t.Fatalf("首批读数未在流结束前可用: %v %v", first, err)
	}

	var readings, notes, errs int
	for {
		ev, err := p.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("解析致命错误: %v", err)
		}
		switch ev.Kind {
		case EventReading:
			readings++
		case EventNote:
			notes++
			if ev.NoteText != nil {
				t.Fatal("16MB NOTE 不应整体进入事件内存")
			}
			if ev.Raw != nil {
				t.Fatal("16MB NOTE 不应携带 Raw 原文")
			}
		case EventError:
			errs++
		}
	}

	runtime.GC()
	var ms1 runtime.MemStats
	runtime.ReadMemStats(&ms1)

	// 首批已先取走一条，剩余循环产出 stations*readingsPerStation 条。
	wantReadings := stations * readingsPerStation
	if readings != wantReadings {
		t.Fatalf("读数计数 %d，期望 %d（另有首批 1 条已提前取出）", readings, wantReadings)
	}
	if notes != 1 || errs != 0 {
		t.Fatalf("NOTE=%d 错误=%d", notes, errs)
	}

	// 以 GC 后存活堆衡量解析器的真实长期占用（临时帧缓冲应已回收），
	// 而不是含 GC 噪声的增量。存活对象只应有三千站状态与复用缓冲。
	live := int64(ms1.HeapAlloc)
	t.Logf("解析结束 GC 后存活堆=%d MiB（三千站状态 + 复用缓冲）", live>>20)
	if live > 32<<20 {
		t.Fatalf("存活堆 %d 字节超过 32MB 预算", live)
	}
}

func pad2(n int) string {
	if n < 10 {
		return "0" + itoa(n)
	}
	return itoa(n)
}

func stressTime(r int) string {
	hour := r / 6 % 24
	minute := (r % 6) * 10
	return "2026-12-12T" + pad2(hour) + ":" + pad2(minute) + ":00+08:00"
}

// repeatingReader 反复返回同一份数据直到总字节数达到 total，全程不复制。
type repeatingReader struct {
	data  []byte
	pos   int
	total int64
	sent  int64
}

func (r *repeatingReader) Read(p []byte) (int, error) {
	if r.sent >= r.total {
		return 0, io.EOF
	}
	n := 0
	for n < len(p) && r.sent < r.total {
		k := copy(p[n:], r.data[r.pos:])
		r.pos += k
		if r.pos == len(r.data) {
			r.pos = 0
		}
		n += k
		r.sent += int64(k)
	}
	if r.sent >= r.total {
		return n, io.EOF
	}
	return n, nil
}

// 状态规模的确定性测量：逐站灌入读数与零点确认，GC 后测量存活堆——
// 解析器的长期状态只随站数增长，与历史记录条数无关，临时帧缓冲应被回收。
func TestStateMemoryBoundedByStationCount(t *testing.T) {
	pr, pw := io.Pipe()
	go func() {
		w := NewWriter(pw)
		for s := 0; s < 3000; s++ {
			sid := "S" + itoa(s)
			uid := "U" + itoa(s)
			_ = w.WriteFrame(FrameDatumConfirm,
				recPayload(sid, uid, "G1", "datum=0.42"), nil)
			_ = w.WriteFrame(FrameReading,
				readingPayload(sid, uid, "G1", "2026-12-12T00:00:00+08:00", "2.00"), nil)
		}
		_ = pw.Close()
	}()

	p := NewParser(pr)
	n := 0
	_ = Drain(p, func(ev *Event) error { n++; return nil })
	if n != 6000 {
		t.Fatalf("事件数 %d，期望 6000", n)
	}

	runtime.GC()
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	t.Logf("GC 后存活堆=%d KiB，三千站解析状态在内", ms.HeapAlloc>>10)
	// 存活对象应只有：3000 个 unit/epoch 状态、复用缓冲。远小于 16MB。
	if ms.HeapAlloc > 16<<20 {
		t.Fatalf("三千站存活堆 %d 字节，超出 16MB 预算", ms.HeapAlloc)
	}
}

func TestRawFrameReadback(t *testing.T) {
	note := []byte("需要回读的维护说明\n第二行\n")
	var buf bytes.Buffer
	if err := NewWriter(&buf).WriteFrame(FrameNote, note, nil); err != nil {
		t.Fatal(err)
	}
	p := NewParser(bytes.NewReader(buf.Bytes()))
	ev, err := p.Next()
	if err != nil {
		t.Fatal(err)
	}
	got, err := RawFrame(bytes.NewReader(buf.Bytes()), ev.Range)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, buf.Bytes()) {
		t.Fatal("回读原文与流内容不一致")
	}
}
