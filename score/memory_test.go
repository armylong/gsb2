package score

import (
	"bufio"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// 100MB 转写记录：大量短拍 + 少量长歌词，边接边读，
// 解析器自身堆内存峰值必须低于 24MB（事件由流式 Sink 即时消费，不囤积）。
func TestStreamingMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("short mode")
	}
	path := filepath.Join(t.TempDir(), "big.score")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	w := bufio.NewWriterSize(f, 1<<20)
	io.WriteString(w, "@score \"big\"\n@instrument V \"人声\"\n@instrument D \"鼓\"\n@section 1 \"s\"\n@timesig 4/4\n@keysig C\n")
	lyric := "V | c4@4 \"" + strings.Repeat("长歌词 ", 20000) + "\" |\n" // ~200KB 长歌词行
	short := "D | x@1 x@1 x@1 x@1 | x@1 x@1 x@1 x@1 | x@1 x@1 x@1 x@1 | x@1 x@1 x@1 x@1 |\n"
	const target = 100 << 20
	total, lines := 0, 0
	for total < target {
		if lines%997 == 0 {
			io.WriteString(w, lyric)
			total += len(lyric)
		}
		io.WriteString(w, short)
		total += len(short)
		lines++
	}
	io.WriteString(w, "@endsection\n")
	if err := w.Flush(); err != nil {
		t.Fatal(err)
	}
	f.Close()

	var maxHeap uint64
	var events int64
	sink := SinkFunc(func(Event) {
		events++
		if events&0xFFFF == 0 {
			var m runtime.MemStats
			runtime.ReadMemStats(&m)
			if m.HeapAlloc > maxHeap {
				maxHeap = m.HeapAlloc
			}
		}
	})
	sess := New(sink)
	p := sess.NewParser()

	r, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	buf := make([]byte, 64<<10) // 64KB 块，模拟交互端边接边读
	for {
		n, err := r.Read(buf)
		if n > 0 {
			p.Feed(buf[:n])
		}
		if err != nil {
			break
		}
	}
	p.Close()
	runtime.GC()
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	if m.HeapAlloc > maxHeap {
		maxHeap = m.HeapAlloc
	}

	if sess.NumErrors() != 0 {
		t.Fatalf("errors: %v", sess.Errors())
	}
	if events == 0 {
		t.Fatal("no events")
	}
	const limit = 24 << 20
	if maxHeap >= limit {
		t.Fatalf("peak heap %d bytes exceeds 24MB limit", maxHeap)
	}
	t.Logf("events=%d peak heap=%.1fMB", events, float64(maxHeap)/(1<<20))
}
