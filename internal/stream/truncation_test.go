package stream_test

import (
	"bytes"
	"io"
	"testing"

	"colcheck/internal/stream"
)

// TestTruncatedUTF8 覆盖“清单在 UTF-8 多字节序列中间断开/结束”的情形：
// 读取器不能 panic，残余字节作为最后一行原样返回（不自行造字），
// 且逐字节读取与整块读取行为一致。
func TestTruncatedUTF8(t *testing.T) {
	// “纱”= E7 BA 97，只给出前两个字节后 EOF。
	input := []byte("色名 A 甲\n色段 左 \xe7\xba")
	collect := func(chunk int) []stream.Line {
		sr := stream.NewReader(bytes.NewReader(input), chunk)
		var lines []stream.Line
		for {
			l, err := sr.Next()
			if err == io.EOF {
				return lines
			}
			if err != nil {
				t.Fatalf("chunk=%d 意外错误: %v", chunk, err)
			}
			lines = append(lines, l)
		}
	}
	one := collect(1)
	big := collect(4096)
	if len(one) != len(big) || len(one) != 2 {
		t.Fatalf("行数不一致: %d vs %d", len(one), len(big))
	}
	for i := range one {
		if !bytes.Equal(one[i].Text, big[i].Text) {
			t.Fatalf("第%d行内容不一致: %q vs %q", i, one[i].Text, big[i].Text)
		}
	}
	// 最后一行保留原始残字节，交给上层按 UTF-8 规则诊断，而不是静默改写。
	if !bytes.HasSuffix(one[1].Text, []byte{0xe7, 0xba}) {
		t.Fatalf("残字节未原样保留: % x", one[1].Text)
	}
}
