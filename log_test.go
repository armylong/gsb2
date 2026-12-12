package milllog

import (
	"errors"
	"fmt"
	"path/filepath"
	"testing"
)

func newTestLog(t *testing.T, opt Options) (*Log, string) {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "log")
	l, err := Open(dir, opt)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	return l, dir
}

func sampleBatch(key string, n int) Batch {
	recs := make([]Record, n)
	for i := 0; i < n; i++ {
		recs[i] = Record{
			Station: fmt.Sprintf("station-%d", i%3),
			Data:    []byte(fmt.Sprintf("downtime payload %d", i)),
			EventAt: int64(1000 + i),
		}
	}
	return Batch{DedupKey: key, EventAt: 999, Records: recs}
}

func TestAppendAndReadBatchAtomic(t *testing.T) {
	l, _ := newTestLog(t, Options{})
	defer l.Close()

	for s := 1; s <= 5; s++ {
		res, err := l.Append(sampleBatch("", 4))
		if err != nil {
			t.Fatalf("append %d: %v", s, err)
		}
		if res.Seq != uint64(s) {
			t.Fatalf("seq = %d, want %d", res.Seq, s)
		}
		if res.RecvOrder != uint64(s) {
			t.Fatalf("recv order = %d, want %d", res.RecvOrder, s)
		}
	}
	if high := l.DurableHigh(); high != 5 {
		t.Fatalf("durable high = %d, want 5", high)
	}

	// 整批读出：记录完整、现场时间保留。
	b, err := l.Read(3)
	if err != nil {
		t.Fatalf("read 3: %v", err)
	}
	if len(b.Records) != 4 || b.EventAt != 999 {
		t.Fatalf("batch content mismatch: %+v", b)
	}
	if b.Records[2].Station != "station-2" || b.Records[2].EventAt != 1002 {
		t.Fatalf("record content mismatch: %+v", b.Records[2])
	}

	// 未交付位置不可读。
	if _, err := l.Read(6); !errors.Is(err, ErrNotDelivered) {
		t.Fatalf("read undelivered: err=%v, want ErrNotDelivered", err)
	}
	if _, err := l.Read(0); !errors.Is(err, ErrInvalidSequence) {
		t.Fatalf("read 0: err=%v", err)
	}
}

func TestIteratorSequential(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 400}) // 强制多段
	defer l.Close()

	const total = 20
	for s := 0; s < total; s++ {
		if _, err := l.Append(sampleBatch("", 3)); err != nil {
			t.Fatalf("append: %v", err)
		}
	}
	if n := len(l.segments); n < 2 {
		t.Fatalf("expected multiple segments, got %d", n)
	}

	it, err := l.ReadFrom(7)
	if err != nil {
		t.Fatalf("read from: %v", err)
	}
	defer it.Close()
	want := uint64(7)
	for {
		b, ok := it.Next()
		if !ok {
			break
		}
		if b.Seq != want {
			t.Fatalf("iter seq = %d, want %d", b.Seq, want)
		}
		if len(b.Records) != 3 {
			t.Fatalf("torn batch read: %d records", len(b.Records))
		}
		want++
	}
	if want != total+1 {
		t.Fatalf("iter ended at %d, want %d", want, total+1)
	}
}

func TestDedupWindow(t *testing.T) {
	l, _ := newTestLog(t, Options{SegmentMaxBytes: 300, DisableSync: true})
	defer l.Close()

	first, err := l.Append(sampleBatch("work-order-77", 2))
	if err != nil {
		t.Fatal(err)
	}
	// 同补充重发：返回同一序号，不产生新记录。
	for i := 0; i < 3; i++ {
		res, err := l.Append(sampleBatch("work-order-77", 2))
		if err != nil {
			t.Fatal(err)
		}
		if !res.DedupHit || res.Seq != first.Seq {
			t.Fatalf("redeliver #%d: %+v", i, res)
		}
	}
	if high := l.DurableHigh(); high != 1 {
		t.Fatalf("dedup should not append, high=%d", high)
	}

	// 不同 key 正常追加。
	res, err := l.Append(sampleBatch("work-order-78", 2))
	if err != nil || res.DedupHit || res.Seq != 2 {
		t.Fatalf("distinct key append: %+v err=%v", res, err)
	}
}

func TestValidation(t *testing.T) {
	l, _ := newTestLog(t, Options{MaxBatchBytes: 100, MaxRecordsPerBatch: 2})
	defer l.Close()

	if _, err := l.Append(Batch{}); !errors.Is(err, ErrEmptyBatch) {
		t.Fatalf("empty: %v", err)
	}
	if _, err := l.Append(sampleBatch("", 3)); !errors.Is(err, ErrTooManyRecords) {
		t.Fatalf("too many: %v", err)
	}
	big := Batch{Records: []Record{{Data: make([]byte, 200)}}}
	if _, err := l.Append(big); !errors.Is(err, ErrBatchTooLarge) {
		t.Fatalf("too large: %v", err)
	}
}
