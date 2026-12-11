package sstable

import (
	"path/filepath"
	"testing"

	"relib/internal/codes"
)

// Build a table spanning many data blocks with multiple versions per key,
// then verify view-scoped point reads and range iteration.
func TestTableMultiVersionRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.sst")
	cache := NewCache(1 << 20)
	w, err := NewWriter(path, 7)
	if err != nil {
		t.Fatal(err)
	}
	const keys = 500
	const versions = 4
	// Emit keys in sorted internal order: for each user key, newest seq first.
	for i := 0; i < keys; i++ {
		uk := codes.UserKey{BookID: 1, VolumeID: 1, Page: uint32(i / 10), Slot: uint32(i), Kind: codes.KindText}
		for v := versions; v >= 1; v-- {
			seq := uint64(i*10 + v)
			ik := codes.EncodeInternalKey(uk, seq, nil)
			val := codes.EncodeValue(codes.Value{AuthorID: uint64(v), Text: textOf(i, v)})
			if err := w.Add(ik, val); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	r, err := Open(path, 7, cache)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if min, max := r.SeqBounds(); min != 1 || max != uint64((keys-1)*10+versions) {
		t.Fatalf("seq bounds wrong: %d..%d", min, max)
	}

	// Point read at a view that only sees version 2 for key index 10.
	uk := codes.UserKey{BookID: 1, VolumeID: 1, Page: 1, Slot: 10, Kind: codes.KindText}
	view := uint64(10*10 + 2) // seq of v2 of key 10
	raw, seq, ok, err := r.Get(uk, view)
	if err != nil || !ok {
		t.Fatalf("point read failed: ok=%v err=%v", ok, err)
	}
	if seq != view {
		t.Fatalf("wrong version seq: got %d want %d", seq, view)
	}
	val, err := codes.DecodeValue(raw)
	if err != nil || val.Text != textOf(10, 2) {
		t.Fatalf("wrong value: %+v err=%v", val, err)
	}
	// A view older than every version sees nothing.
	if _, _, ok, _ := r.Get(uk, 0); ok {
		t.Fatal("seq 0 view must not see anything")
	}

	// Range iteration over pages 5..6 returns live entries only (one per key).
	start := codes.UserKey{BookID: 1, VolumeID: 1, Page: 5, Slot: 0, Kind: codes.KindText}
	end := codes.UserKey{BookID: 1, VolumeID: 1, Page: 6, Slot: ^uint32(0), Kind: codes.KindText}
	lo, hi := codes.EncodeRangeBounds(start, end)
	it, err := r.RangeIterator(lo, hi)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	var last []byte
	for {
		k, _, ok, err := it.Next()
		if err != nil {
			t.Fatal(err)
		}
		if !ok {
			break
		}
		if last != nil && string(k) <= string(last) {
			t.Fatal("iterator not ascending")
		}
		last = append(last[:0], k...)
		count++
	}
	// Pages 5 and 6 hold 10 user keys each with 4 versions.
	if count != 20*versions {
		t.Fatalf("range count wrong: got %d want %d", count, 20*versions)
	}
}

func TestBloomRejectsAbsent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "t.sst")
	w, err := NewWriter(path, 1)
	if err != nil {
		t.Fatal(err)
	}
	uk := codes.UserKey{BookID: 42, Kind: codes.KindDamage}
	if err := w.Add(codes.EncodeInternalKey(uk, 1, nil), codes.EncodeValue(codes.Value{Text: "x"})); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	r, err := Open(path, 1, NewCache(1<<16))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	absent := codes.UserKey{BookID: 43, Kind: codes.KindDamage}
	if _, _, ok, err := r.Get(absent, codes.MaxSeq); err != nil || ok {
		t.Fatalf("absent key returned: ok=%v err=%v", ok, err)
	}
}

func textOf(i, v int) string {
	return "k" + itoa(i) + "-v" + itoa(v)
}

func itoa(x int) string {
	if x == 0 {
		return "0"
	}
	var b [16]byte
	n := len(b)
	for x > 0 {
		n--
		b[n] = byte('0' + x%10)
		x /= 10
	}
	return string(b[n:])
}
