package sst

import (
	"os"
	"path/filepath"
	"testing"
)

func buildTable(t *testing.T, path string, entries []Entry) {
	t.Helper()
	b, err := NewBuilder(path, 64) // 小数据块，强制多块
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if err := b.Add(e); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := b.Close(); err != nil {
		t.Fatal(err)
	}
}

func sampleEntries(n int) []Entry {
	out := make([]Entry, 0, n)
	for i := 0; i < n; i++ {
		out = append(out, Entry{
			Key:   keyAt(i),
			Rev:   uint64(i%3 + 1),
			Value: []byte{byte(i), byte(i >> 8)},
		})
	}
	return out
}

func keyAt(i int) string {
	return "key-" + string(rune('a'+i/26)) + string(rune('a'+i%26))
}

func TestLookupAndIterator(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "t.sst")
	entries := sampleEntries(200)
	buildTable(t, path, entries)

	r, err := OpenReader(1, path, NewCache(1024*1024))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()

	// 点查：每个键在 rev=3 下都应命中且值正确。
	for i, e := range entries {
		got, err := r.Lookup(e.Key, 3)
		if err != nil {
			t.Fatal(err)
		}
		if got == nil || got.Key != e.Key || string(got.Value) != string(e.Value) {
			t.Fatalf("lookup %d wrong: %+v", i, got)
		}
	}

	// rev 过滤：rev=1 时只应看到 i%3==0 的条目。
	hitCount := 0
	it, err := r.NewIterator()
	if err != nil {
		t.Fatal(err)
	}
	for it.Next() {
		if it.Entry().Rev <= 1 {
			hitCount++
		}
	}
	if err := it.Err(); err != nil {
		t.Fatal(err)
	}
	want := 0
	for _, e := range entries {
		if e.Rev <= 1 {
			want++
		}
	}
	if hitCount != want {
		t.Fatalf("rev-filter count=%d want=%d", hitCount, want)
	}
}

func TestTombstonesAndMissingKeys(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "t.sst")
	entries := []Entry{
		{Key: "k1", Rev: 1, Value: []byte("v1")},
		{Key: "k1", Rev: 2, Tombstone: true},
		{Key: "k2", Rev: 1, Value: []byte("v2")},
	}
	buildTable(t, path, entries)
	r, _ := OpenReader(7, path, NewCache(0))
	defer r.Close()

	e, err := r.Lookup("k1", 2)
	if err != nil {
		t.Fatal(err)
	}
	if e == nil || !e.Tombstone {
		t.Fatalf("expected tombstone, got %+v", e)
	}
	e1, _ := r.Lookup("k1", 1)
	if e1 == nil || e1.Tombstone || string(e1.Value) != "v1" {
		t.Fatalf("historical value lost: %+v", e1)
	}
	miss, err := r.Lookup("nope", 9)
	if err != nil || miss != nil {
		t.Fatalf("missing key lookup: %+v err=%v", miss, err)
	}
}

func TestBlockCacheEviction(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "t.sst")
	buildTable(t, path, sampleEntries(500))
	cache := NewCache(256) // 极小缓存，强制淘汰
	r, err := OpenReader(3, path, cache)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	// 反复点查不应报错，且缓存字节始终受限。
	for i := 0; i < 500; i++ {
		if _, err := r.Lookup(keyAt(i), 3); err != nil {
			t.Fatal(err)
		}
	}
	cache.mu.Lock()
	defer cache.mu.Unlock()
	if cache.bytes > cache.capBytes {
		t.Fatalf("cache %d exceeds cap %d", cache.bytes, cache.capBytes)
	}
}

func TestCorruptTableDetected(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "t.sst")
	buildTable(t, path, sampleEntries(50))
	raw, _ := os.ReadFile(path)
	// 破坏第一个数据块内部（文件头之后）。
	raw[20] ^= 0xFF
	_ = os.WriteFile(path, raw, 0o644)
	r, err := OpenReader(9, path, NewCache(1024))
	if err != nil {
		return // 页脚/索引阶段就报错也可以
	}
	defer r.Close()
	if _, err := r.Lookup(keyAt(0), 3); err == nil {
		t.Fatal("expected block corruption error")
	}
}
