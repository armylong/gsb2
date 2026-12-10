package wal_test

import (
	"os"
	"path/filepath"
	"sync"
	"testing"

	"weighbatch/internal/wal"
)

func TestAppendScanRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "wal.log")
	w, err := wal.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		if err := w.Append("evt", map[string]int{"i": i}, true); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	res, err := wal.Scan(path)
	if err != nil {
		t.Fatal(err)
	}
	if res.Corrupt != nil {
		t.Fatalf("unexpected corrupt: %v", res.Corrupt)
	}
	if len(res.Records) != 10 {
		t.Fatalf("records=%d want 10", len(res.Records))
	}
	if res.GoodBytes != res.Size {
		t.Fatalf("good=%d size=%d", res.GoodBytes, res.Size)
	}
	for i, env := range res.Records {
		if env.Type != "evt" {
			t.Fatalf("type=%q", env.Type)
		}
		if string(env.Data) != `{"i":`+itoa(i)+`}` {
			t.Fatalf("data=%s", env.Data)
		}
	}
}

func TestScanTornTailTruncation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "wal.log")
	w, err := wal.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := w.Append("good", map[string]string{"a": "b"}, true); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	// 追加一个声明 4096 载荷但只写了 5 字节的半帧(模拟断电)。
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		t.Fatal(err)
	}
	partial := []byte{0x00, 0x00, 0x10, 0x00, 0x01, 0x02, 0x03, 0x04, 'x', 'y', 'z', '1', '2'}
	if _, err := f.Write(partial); err != nil {
		t.Fatal(err)
	}
	if err := f.Sync(); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()

	res, err := wal.Scan(path)
	if err != nil {
		t.Fatal(err)
	}
	if res.Corrupt != nil {
		t.Fatalf("torn tail should not be corruption: %v", res.Corrupt)
	}
	if len(res.Records) != 1 {
		t.Fatalf("good records=%d want 1", len(res.Records))
	}
	if res.TornBytes != int64(len(partial)) {
		t.Fatalf("torn=%d want %d", res.TornBytes, len(partial))
	}
	if err := wal.TruncateTo(path, res.GoodBytes); err != nil {
		t.Fatal(err)
	}
	res2, err := wal.Scan(path)
	if err != nil {
		t.Fatal(err)
	}
	if res2.TornBytes != 0 || len(res2.Records) != 1 || res2.Corrupt != nil {
		t.Fatalf("after truncate: %+v", res2)
	}
	// 截断后仍可继续追加。
	w2, err := wal.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := w2.Append("after", nil, true); err != nil {
		t.Fatal(err)
	}
	_ = w2.Close()
	res3, err := wal.Scan(path)
	if err != nil || len(res3.Records) != 2 {
		t.Fatalf("post-truncate append failed: %v %+v", err, res3)
	}
}

func TestScanCRCMismatchIsCorruption(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "wal.log")
	w, _ := wal.Open(path)
	if err := w.Append("evt", map[string]string{"k": "v"}, true); err != nil {
		t.Fatal(err)
	}
	_ = w.Close()
	// 翻转载荷中的一个字节。
	f, _ := os.OpenFile(path, os.O_RDWR, 0o644)
	if _, err := f.WriteAt([]byte{0xFF}, 8+5); err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	res, err := wal.Scan(path)
	if err != nil {
		t.Fatal(err)
	}
	if res.Corrupt == nil {
		t.Fatal("expected CRC corruption, got nil")
	}
}

func TestConcurrentAppend(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "wal.log")
	w, err := wal.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	const goroutines, per = 20, 50
	var wg sync.WaitGroup
	for g := 0; g < goroutines; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < per; i++ {
				if err := w.Append("c", map[string]int{"g": g, "i": i}, true); err != nil {
					t.Errorf("append: %v", err)
					return
				}
			}
		}(g)
	}
	wg.Wait()
	_ = w.Close()
	res, err := wal.Scan(path)
	if err != nil {
		t.Fatal(err)
	}
	if res.Corrupt != nil {
		t.Fatalf("corrupt: %v", res.Corrupt)
	}
	if len(res.Records) != goroutines*per {
		t.Fatalf("records=%d want %d", len(res.Records), goroutines*per)
	}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	var b [20]byte
	pos := len(b)
	for i > 0 {
		pos--
		b[pos] = byte('0' + i%10)
		i /= 10
	}
	return string(b[pos:])
}
