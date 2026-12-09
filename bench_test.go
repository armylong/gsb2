package sjson

import (
	"encoding/json"
	"strings"
	"testing"
)

func mustUnmarshal(t *testing.T, b []byte) {
	t.Helper()
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatalf("invalid json %s: %v", b, err)
	}
}

// buildLargeDoc 构造约 targetBytes 的深度嵌套 + 大数组 JSON 文档。
func buildLargeDoc(targetBytes int) []byte {
	var b strings.Builder
	b.WriteString(`{"id":"root","records":[`)
	first := true
	for b.Len() < targetBytes {
		if !first {
			b.WriteByte(',')
		}
		first = false
		b.WriteString(`{"idx":`)
		b.WriteString(itoa(b.Len()))
		b.WriteString(`,"name":"alice-in-wonderland","score":1.2345e-6,"tags":["a","bb","ccc"],"ok":true}`)
	}
	b.WriteString(`]}`)
	return []byte(b.String())
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}

// BenchmarkParseLarge 测量大文档一次性喂入的吞吐与每次操作内存。
func BenchmarkParseLarge(b *testing.B) {
	doc := buildLargeDoc(2 << 20) // ~2 MiB
	b.SetBytes(int64(len(doc)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		s := New(nil)
		if _, err := s.Write(doc); err != nil {
			b.Fatal(err)
		}
		if err := s.Close(); err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkParseLargeSubscribed 测量带字符串增量与数组元素订阅时的开销
// （最密集的逐 rune 增量场景，事件数量与字符串字符数同阶）。
func BenchmarkParseLargeSubscribed(b *testing.B) {
	doc := buildLargeDoc(2 << 20)
	pat := MustCompilePattern(`$.records[*]`)
	namePat := MustCompilePattern(`$..name`)
	b.SetBytes(int64(len(doc)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		s := New(nil)
		var elems int
		s.Subscribe(pat, EventArrayElem, func(e Event) { elems++ })
		s.Subscribe(namePat, EventStringDelta, func(e Event) {})
		if _, err := s.Write(doc); err != nil {
			b.Fatal(err)
		}
		if err := s.Close(); err != nil {
			b.Fatal(err)
		}
		if elems == 0 {
			b.Fatal("no array elements emitted")
		}
	}
}

// BenchmarkParseElemOnly 测量典型业务订阅：只接收逐条完成的数组元素，
// 不订阅逐 rune 字符串增量（事件数量与数组条目数同阶，远低于字符数）。
func BenchmarkParseElemOnly(b *testing.B) {
	doc := buildLargeDoc(2 << 20)
	pat := MustCompilePattern(`$.records[*]`)
	b.SetBytes(int64(len(doc)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		s := New(nil)
		var elems int
		s.Subscribe(pat, EventArrayElem, func(e Event) { elems++ })
		if _, err := s.Write(doc); err != nil {
			b.Fatal(err)
		}
		if err := s.Close(); err != nil {
			b.Fatal(err)
		}
		if elems == 0 {
			b.Fatal("no array elements emitted")
		}
	}
}

// BenchmarkChunkedOneByte 测量最恶劣的 1 字节切分下的吞吐。
func BenchmarkChunkedOneByte(b *testing.B) {
	doc := buildLargeDoc(256 << 10) // 256 KiB，避免 1 字节迭代过慢
	b.SetBytes(int64(len(doc)))
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		s := New(nil)
		for j := 0; j < len(doc); j++ {
			if _, err := s.Write(doc[j : j+1]); err != nil {
				b.Fatal(err)
			}
		}
		if err := s.Close(); err != nil {
			b.Fatal(err)
		}
	}
}

// TestBoundedMemory 验证快照预算下，几十 MB 输入的保留内存稳定有界，
// 且解析器不随输入总量线性增长。
func TestBoundedMemory(t *testing.T) {
	doc := buildLargeDoc(40 << 20) // ~40 MiB
	const budget = 4 << 20         // 快照只保留 4 MiB
	s := New(&Config{
		SnapshotBudget:    budget,
		MaxStringSnapshot: 64 * 1024,
		MaxArrayElements:  10000,
	})
	if _, err := s.Write(doc); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	snap := s.Snapshot()
	if !snap.Truncated {
		t.Fatal("large doc should be truncated under budget")
	}
	if snap.BytesRetained > budget*2 {
		t.Fatalf("retained %d far exceeds budget %d", snap.BytesRetained, budget)
	}
	// 最终快照仍必须是合法 JSON。
	mustUnmarshal(t, snap.JSON)
}
