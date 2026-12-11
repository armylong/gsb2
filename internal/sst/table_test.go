package sst

import (
	"bytes"
	"fmt"
	"testing"
)

func TestWriteOpenGetSeekIterate(t *testing.T) {
	dir := t.TempDir()
	path := dir + "/table.sst"
	const n = 20000
	entries := make([]Entry, n)
	for i := 0; i < n; i++ {
		// Keys group by a 2-byte prefix then a big-endian ordinal.
		prefix := []byte{'a' + byte(i%4), 0}
		key := make([]byte, 4+len(prefix))
		copy(key, prefix)
		key[len(prefix)] = byte(i >> 24)
		key[len(prefix)+1] = byte(i >> 16)
		key[len(prefix)+2] = byte(i >> 8)
		key[len(prefix)+3] = byte(i)
		entries[i] = Entry{Key: key, Value: []byte(fmt.Sprintf("v-%08d", i)), Seq: uint64(i + 1)}
	}
	meta, err := WriteFile(path, entries, 2048)
	if err != nil {
		t.Fatal(err)
	}
	if meta.NumEntries != n {
		t.Fatalf("num=%d", meta.NumEntries)
	}
	cache := NewBlockCache(4 << 20)
	tbl, err := Open(path, cache)
	if err != nil {
		t.Fatal(err)
	}
	defer tbl.Close()

	// Exact gets.
	for _, i := range []int{0, 1, 12345, n - 1} {
		got, ok, err := tbl.Get(entries[i].Key)
		if err != nil || !ok {
			t.Fatalf("Get %d ok=%v err=%v", i, ok, err)
		}
		if !bytes.Equal(got.Value, entries[i].Value) || got.Seq != entries[i].Seq {
			t.Fatalf("Get %d mismatch", i)
		}
	}
	if _, ok, _ := tbl.Get([]byte("zzz\x00")); ok {
		t.Fatal("unexpected key")
	}

	// Forward iteration counts all entries in order.
	it, err := tbl.SeekGE([]byte{0})
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	var prev []byte
	for it.Valid() {
		if bytes.Compare(prev, it.Key()) > 0 {
			t.Fatal("keys out of order")
		}
		prev = append(prev[:0], it.Key()...)
		count++
		if !it.Next() {
			break
		}
	}
	if it.Err() != nil {
		t.Fatal(it.Err())
	}
	if count != n {
		t.Fatalf("iter count=%d want %d", count, n)
	}

	// SeekForPrev semantics.
	target := entries[12345].Key
	pit, err := tbl.SeekForPrev(target)
	if err != nil {
		t.Fatal(err)
	}
	if !pit.Valid() || !bytes.Equal(pit.Key(), target) {
		t.Fatalf("SeekForPrev exact failed valid=%v", pit.Valid())
	}
	pit2, err := tbl.SeekForPrev(entries[12345].Key[0 : len(entries[12345].Key)-1]) // one byte shorter -> smaller
	if err != nil {
		t.Fatal(err)
	}
	if !pit2.Valid() || bytes.Compare(pit2.Key(), entries[12345].Key) > 0 {
		t.Fatalf("SeekForPrev bound returned %q > target", pit2.Key())
	}

	// Full verify.
	checked, err := tbl.Verify()
	if err != nil {
		t.Fatal(err)
	}
	if checked != n {
		t.Fatalf("verify checked=%d", checked)
	}
}

func TestBlockCacheLRU(t *testing.T) {
	c := NewBlockCache(100)
	c.Put("a", make([]byte, 60))
	c.Put("b", make([]byte, 60)) // evicts a (120 > 100)
	if _, ok := c.Get("a"); ok {
		t.Fatal("a should be evicted")
	}
	if _, ok := c.Get("b"); !ok {
		t.Fatal("b should remain")
	}
	c.Put("c", make([]byte, 60)) // evicts b (b was recently gotten? Get b moved front; then c push; used=120 -> evict back = a? a already gone; back is b)
	if _, ok := c.Get("b"); ok {
		t.Fatal("b should be evicted after c")
	}
}

func TestDuplicateKeysRejected(t *testing.T) {
	dir := t.TempDir()
	err := func() error {
		_, e := WriteFile(dir+"/dup.sst", []Entry{
			{Key: []byte("k"), Value: []byte("1")},
			{Key: []byte("k"), Value: []byte("2")},
		}, 4096)
		return e
	}()
	if err == nil {
		t.Fatal("expected duplicate key error")
	}
}
