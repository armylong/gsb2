package milllog

import (
	"fmt"
	"testing"
)

// TestIteratorSurvivesMultipleCompactions 验证一个长期打开的迭代器
// 在段被反复合并/删除后，仍能按序号连续读到全部批次、无缺号无重复。
func TestIteratorSurvivesMultipleCompactions(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 300, AutoCompact: false, DisableSync: true})
	defer l.Close()
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}

	// 先写一批，打开迭代器但暂不读完，让它持有早期段的读引用。
	for i := 0; i < 6; i++ {
		if _, err := l.Append(sampleBatch(fmt.Sprintf("k%d", i), 2)); err != nil {
			t.Fatal(err)
		}
	}
	it, err := l.ReadFrom(1)
	if err != nil {
		t.Fatal(err)
	}
	defer it.Close()

	// 读前 3 个后停住，迭代器停在第一段附近。
	seen := uint64(0)
	for i := 0; i < 3; i++ {
		b, ok := it.Next()
		if !ok || b.Seq != seen+1 {
			t.Fatalf("early read mismatch b=%+v ok=%v seen=%d", b, ok, seen)
		}
		seen = b.Seq
	}

	// 继续大量写入并反复确认、压缩，段结构被彻底改写。
	for round := 0; round < 4; round++ {
		for i := 0; i < 12; i++ {
			if _, err := l.Append(sampleBatch(fmt.Sprintf("r%d-k%d", round, i), 2)); err != nil {
				t.Fatal(err)
			}
		}
		high := l.DurableHigh()
		wm, _ := l.Watermark("A")
		for s := wm + 1; s <= high; s++ {
			if err := l.Confirm("A", s); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := l.Compact(); err != nil {
			t.Fatalf("compact round %d: %v", round, err)
		}
	}

	// 迭代器接着读，必须严格连续到最终高水位。
	high := l.DurableHigh()
	for {
		b, ok := it.Next()
		if !ok {
			break
		}
		if b.Seq != seen+1 {
			t.Fatalf("sequence break: want %d got %d", seen+1, b.Seq)
		}
		if len(b.Records) != 2 {
			t.Fatalf("torn batch at seq %d", b.Seq)
		}
		seen = b.Seq
	}
	if seen != high {
		t.Fatalf("iterator ended at %d, high=%d", seen, high)
	}
}

// TestReadFromAfterCompaction 验证从中间序号在压缩后仍能精确定位。
func TestReadFromAfterCompaction(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 256, AutoCompact: false, DisableSync: true})
	defer l.Close()
	if err := l.RegisterGroup("A"); err != nil {
		t.Fatal(err)
	}
	writeAcrossSegments(t, l, 30, "k")
	high := l.DurableHigh()
	for s := uint64(1); s <= high; s++ {
		if err := l.Confirm("A", s); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := l.Compact(); err != nil {
		t.Fatal(err)
	}

	const start = uint64(17)
	it, err := l.ReadFrom(start)
	if err != nil {
		t.Fatal(err)
	}
	defer it.Close()
	want := start
	for {
		b, ok := it.Next()
		if !ok {
			break
		}
		if b.Seq != want {
			t.Fatalf("ReadFrom after compact: want %d got %d", want, b.Seq)
		}
		want++
	}
	if want-1 != high {
		t.Fatalf("ReadFrom read %d..%d, want up to %d", start, want-1, high)
	}
}
