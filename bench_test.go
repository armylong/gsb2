package auditlog

import (
	"path/filepath"
	"testing"
)

func benchRows(n int) []row {
	rng := uint64(88172645463325252)
	next := func() uint64 { rng ^= rng << 13; rng ^= rng >> 7; rng ^= rng << 17; return rng }
	levels := []string{"INFO", "WARN", "ERROR", "DEBUG", "TRACE"}
	users := []string{"alice", "bob", "carol", "dave", "eve", "frank", "grace", "heidi"}
	rows := make([]row, n)
	for i := range rows {
		r := row{
			ts:      int64(1_700_000_000 + i/100),
			level:   levels[next()%uint64(len(levels))],
			latency: float64(next()%100000) / 100,
			ok:      next()%2 == 0,
			user:    users[next()%uint64(len(users))],
			userOK:  next()%7 != 0,
			code:    200 + int64(next()%8),
			codeOK:  next()%9 != 0,
		}
		rows[i] = r
	}
	return rows
}

func BenchmarkWrite(b *testing.B) {
	b.SetBytes(1)
	rows := benchRows(b.N)
	dir := b.TempDir()
	path := filepath.Join(dir, "w.alog")
	b.ResetTimer()
	w, err := CreateWriter(path, testSchema, Config{})
	if err != nil {
		b.Fatal(err)
	}
	const chunk = 4096
	for i := 0; i < len(rows); i += chunk {
		end := i + chunk
		if end > len(rows) {
			end = len(rows)
		}
		if err := w.WriteBatch(toBatch(rows[i:end])); err != nil {
			b.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		b.Fatal(err)
	}
}

func BenchmarkReadAll(b *testing.B) {
	rows := benchRows(20000)
	dir := b.TempDir()
	path := filepath.Join(dir, "r.alog")
	writeTestFileB(b, path, rows)
	r, err := Open(path)
	if err != nil {
		b.Fatal(err)
	}
	defer r.Close()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, _, err := r.ReadAll(); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkProjectedFiltered(b *testing.B) {
	rows := benchRows(100000)
	dir := b.TempDir()
	path := filepath.Join(dir, "q.alog")
	writeTestFileB(b, path, rows)
	r, err := Open(path)
	if err != nil {
		b.Fatal(err)
	}
	defer r.Close()
	q := Query{
		Columns: []string{"level", "user"},
		Filters: []Predicate{{Column: "ts", Op: OpGe, Value: IntValue(1_700_000_600)}, {Column: "ts", Op: OpLt, Value: IntValue(1_700_000_650)}},
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, _, err := r.Query(q); err != nil {
			b.Fatal(err)
		}
	}
}

func writeTestFileB(b *testing.B, path string, rows []row) {
	b.Helper()
	w, err := CreateWriter(path, testSchema, Config{RowGroupRows: 2048})
	if err != nil {
		b.Fatal(err)
	}
	const chunk = 4096
	for i := 0; i < len(rows); i += chunk {
		end := i + chunk
		if end > len(rows) {
			end = len(rows)
		}
		if err := w.WriteBatch(toBatch(rows[i:end])); err != nil {
			b.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		b.Fatal(err)
	}
}
