package lamp

import (
	"fmt"
	"runtime"
	"strings"
	"testing"
)

// TestLongRemarkMemory streams several hundred MiB of short batches with
// multi-line, multi-hundred-KiB remarks and asserts that the reader's live
// heap stays far below the input size. The handler keeps nothing, and the
// provenance store holds one small entry per distinct lamp.
func TestLongRemarkMemory(t *testing.T) {
	if testing.Short() {
		t.Skip("long memory test")
	}
	const totalMB = 512 // acceptance-scale run
	const remarkKB = 512
	remark := strings.Repeat("行内容 with \"\"quotes\"\", commas, and\n", remarkKB*1024/38)
	d := Dialect{Batch: "mem", Columns: []string{"lamp", "qty", "remark"}}

	runtime.GC()
	var before runtime.MemStats
	runtime.ReadMemStats(&before)

	store := NewMemoryStore()
	var items, errs, bytesRead int64
	im := New(Options{Store: store, Handler: func(ev Event) error {
		switch ev.Kind {
		case EventItem:
			items++
		case EventError:
			errs++
		}
		return nil
	}})

	batches := totalMB * 1024 * 1024 / (remarkKB * 1024)
	chunk := 64 << 10
	var peak uint64
	readBatch := func(seq int) error {
		b, err := im.BeginBatch(d)
		if err != nil {
			return err
		}
		row := []byte(fmt.Sprintf("L%d,2,\"%s\"\n", seq, remark))
		for off := 0; off < len(row); off += chunk {
			end := off + chunk
			if end > len(row) {
				end = len(row)
			}
			if err := b.Feed(row[off:end]); err != nil {
				return err
			}
			bytesRead += int64(end - off)
			var ms runtime.MemStats
			runtime.ReadMemStats(&ms)
			if ms.HeapAlloc > peak {
				peak = ms.HeapAlloc
			}
		}
		return b.Close()
	}
	for i := 0; i < batches; i++ {
		if err := readBatch(i); err != nil {
			t.Fatalf("batch %d: %v", i, err)
		}
	}
	if items != int64(batches) {
		t.Fatalf("items=%d want %d (errors %d)", items, batches, errs)
	}
	var after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&after)
	base := before.HeapAlloc
	if peak > base && peak-base > 32<<20 {
		t.Fatalf("peak heap %d MiB above baseline (%d MiB) for %d MiB input",
			(peak-base)>>20, base>>20, bytesRead>>20)
	}
	retained := int64(after.HeapAlloc) - int64(before.HeapAlloc)
	if retained > 32<<20 {
		t.Fatalf("retained heap grew by %d MiB", retained>>20)
	}
	t.Logf("read %d MiB in %d batches; peak heap above baseline %d MiB, retained %d KiB",
		bytesRead>>20, batches, (peak-base)>>20, retained>>10)
}

// BenchmarkLongRemark reports throughput with a 512 KiB remark per row.
func BenchmarkLongRemark(b *testing.B) {
	remark := strings.Repeat("行内容 with \"\"quotes\"\", commas, and\n", 512*1024/40)
	row := []byte("L,2,\"" + remark + "\"\n")
	d := Dialect{Batch: "bench", Columns: []string{"lamp", "qty", "remark"}}
	im := New(Options{})
	b.SetBytes(int64(len(row)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		bt, err := im.BeginBatch(d)
		if err != nil {
			b.Fatal(err)
		}
		for off := 0; off < len(row); off += 32 << 10 {
			end := off + 32<<10
			if end > len(row) {
				end = len(row)
			}
			if err := bt.Feed(row[off:end]); err != nil {
				b.Fatal(err)
			}
		}
		if err := bt.Close(); err != nil {
			b.Fatal(err)
		}
	}
}
