package auditlog

import (
	"os"
	"path/filepath"
	"testing"
)

func buildFuzzSeed() []byte {
	dir, err := os.MkdirTemp("", "seed")
	if err != nil {
		return nil
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "s.alog")
	sch := Schema{Fields: []Field{
		{Name: "i", Type: TypeInt64, Nullable: true},
		{Name: "s", Type: TypeString},
	}}
	w, err := CreateWriter(path, sch, Config{RowGroupRows: 64, Compression: CompressionNone})
	if err != nil {
		return nil
	}
	n := 32
	iv := NewBitmap(n)
	sv := NewBitmap(n)
	for i := 0; i < n; i++ {
		if i%3 != 0 {
			iv.Set(i)
		}
		sv.Set(i)
	}
	vals := make([]string, n)
	for i := range vals {
		vals[i] = string([]byte{byte('a' + i%4)})
	}
	if err := w.WriteBatch(Batch{NumRows: n, Columns: []Column{
		Int64Column(make([]int64, n), iv),
		StringColumn(vals, sv),
	}}); err != nil {
		w.Abort()
		return nil
	}
	if err := w.Close(); err != nil {
		return nil
	}
	b, _ := os.ReadFile(path)
	return b
}

func FuzzReader(f *testing.F) {
	seed := buildFuzzSeed()
	if len(seed) == 0 {
		f.Skip("cannot build seed")
	}
	f.Add(seed)
	f.Add(seed[:len(seed)/2])
	f.Add(seed[:headerSize])
	f.Add([]byte{})
	f.Fuzz(func(t *testing.T, b []byte) {
		dir := t.TempDir()
		p := filepath.Join(dir, "f.alog")
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Skip()
		}
		r, err := Open(p)
		if err != nil {
			return
		}
		defer r.Close()
		if _, _, err := r.ReadAll(); err != nil {
			return
		}
		_, _, _ = r.Query(Query{Columns: []string{"i", "s"}, Filters: []Predicate{{Column: "s", Op: OpEq, Value: StringValue("a")}}, Limit: 5})
		_, _, _ = r.Query(Query{Filters: []Predicate{{Column: "i", Op: OpIsNull}}, Limit: 5})
	})
}

func FuzzDecodeChunk(f *testing.F) {
	f.Add([]byte{1, 1, 'a', 1}, uint8(TypeString), uint32(1), uint8(0), uint32(1))
	f.Add([]byte{0, 1, 1}, uint8(TypeInt64), uint32(1), uint8(0), uint32(1))
	f.Add([]byte{1, 0, 0, 0, 0, 0, 0, 0, 0}, uint8(TypeFloat64), uint32(1), uint8(0), uint32(1))
	f.Add([]byte{0xff, 0xff, 0xff, 0xff, 0x0f}, uint8(TypeString), uint32(1), uint8(0), uint32(1))
	f.Fuzz(func(t *testing.T, payload []byte, typ uint8, rows uint32, flags uint8, valid uint32) {
		if Type(typ) < TypeInt64 || Type(typ) > TypeBool {
			return
		}
		if rows > 1<<20 {
			return
		}
		_, _ = decodeChunkPayload(payload, Type(typ), int(rows), flags, int(valid))
	})
}
