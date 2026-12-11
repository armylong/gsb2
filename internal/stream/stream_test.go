package stream_test

import (
	"bytes"
	"io"
	"strings"
	"testing"

	"colcheck/internal/stream"
)

func collect(t *testing.T, input string, chunk int) []stream.Line {
	t.Helper()
	sr := stream.NewReader(bytes.NewReader([]byte(input)), chunk)
	var got []stream.Line
	for {
		l, err := sr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("Next 错误: %v", err)
		}
		got = append(got, l)
	}
	return got
}

// TestChunkBoundary 用所有 1..64 的块大小读取同一份含中文、CRLF、
// 无结尾换行的输入，要求行内容、行号、字节偏移完全一致。
func TestChunkBoundary(t *testing.T) {
	input := "卷 1\n宽度 100\r\n色名 蓝 靛蓝棉纱\n说明 含 结束 与 色段 字样\n色段 左 蓝:100"
	var base []stream.Line
	for chunk := 1; chunk <= 64; chunk++ {
		got := collect(t, input, chunk)
		if base == nil {
			base = got
			continue
		}
		if len(got) != len(base) {
			t.Fatalf("chunk=%d 行数 %d != 基准 %d", chunk, len(got), len(base))
		}
		for i := range got {
			if !bytes.Equal(got[i].Text, base[i].Text) ||
				got[i].LineNo != base[i].LineNo ||
				got[i].Offset != base[i].Offset {
				t.Fatalf("chunk=%d 第%d行不一致: %+v != %+v", chunk, i, got[i], base[i])
			}
		}
	}
	if len(base) != 5 {
		t.Fatalf("应有 5 行，实际 %d", len(base))
	}
	if string(base[1].Text) != "宽度 100" {
		t.Fatalf("CRLF 未正确剥离: %q", base[1].Text)
	}
	// 校验全局字节偏移：第三行首字节偏移 = 前两行字节长度之和。
	if base[2].Offset != int64(len("卷 1\n")+len("宽度 100\r\n")) {
		t.Fatalf("字节偏移错误: %d", base[2].Offset)
	}
}

func TestBOM(t *testing.T) {
	input := "\xef\xbb\xbf卷 1\n宽度 10\n"
	got := collect(t, input, 2)
	if string(got[0].Text) != "卷 1" {
		t.Fatalf("BOM 未剥离: %q", got[0].Text)
	}
	if got[0].Offset != 3 {
		t.Fatalf("BOM 后偏移应为 3，实际 %d", got[0].Offset)
	}
}

func TestSplitUTF8AcrossChunks(t *testing.T) {
	// “棉纱”两个汉字各 3 字节，chunk=1 会把每个 UTF-8 序列切开三次，
	// 重组后的行必须仍是合法且内容不变。
	input := "色名 纱 棉纱\n"
	got := collect(t, input, 1)
	if !strings.Contains(string(got[0].Text), "棉纱") {
		t.Fatalf("跨块 UTF-8 重组失败: %q", got[0].Text)
	}
}
