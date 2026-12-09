package auditlog

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
)

func TestValidityAcrossBatches(t *testing.T) {
	dir := t.TempDir()
	s := Schema{Fields: []Field{
		{Name: "i", Type: TypeInt64, Nullable: true},
		{Name: "s", Type: TypeString, Nullable: true},
	}}
	path := filepath.Join(dir, "v.alog")
	w, err := CreateWriter(path, s, Config{RowGroupRows: 1000})
	if err != nil {
		t.Fatal(err)
	}

	// 3000 rows, null pattern depends on the global row index so that
	// batches with all-valid, all-null and mixed validity are all exercised.
	const total = 3000
	pendI := []int64{}
	pendS := []string{}
	batchStart := 0
	wantI := make([]int64, total)
	wantS := make([]string, total)
	wantValid := make([]bool, total)

	flushBatch := func() {
		if len(pendI) == 0 {
			return
		}
		n := len(pendI)
		iv := NewBitmap(n)
		sv := NewBitmap(n)
		for i := 0; i < n; i++ {
			if wantValid[batchStart+i] {
				iv.Set(i)
				sv.Set(i)
			}
		}
		err := w.WriteBatch(Batch{NumRows: n, Columns: []Column{
			Int64Column(pendI, iv),
			StringColumn(pendS, sv),
		}})
		if err != nil {
			t.Fatal(err)
		}
		batchStart += n
		pendI = pendI[:0]
		pendS = pendS[:0]
	}

	rng := uint32(12345)
	next := func() uint32 {
		rng = rng*1664525 + 1013904223
		return rng
	}
	for i := 0; i < total; i++ {
		wantI[i] = int64(i * 7)
		wantS[i] = fmt.Sprintf("v%d", i%13)
		switch i / 500 {
		case 0: // all valid
			wantValid[i] = true
		case 1: // 50% mixed
			wantValid[i] = next()%2 == 0
		case 2: // all null
			wantValid[i] = false
		case 3: // mostly null
			wantValid[i] = next()%10 == 0
		default:
			wantValid[i] = next()%3 != 0
		}
		pendI = append(pendI, wantI[i])
		pendS = append(pendS, wantS[i])
		// Flush with irregular, small batch sizes so groups span batches.
		if len(pendI) >= int(next()%97)+1 {
			flushBatch()
		}
	}
	flushBatch()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	tbl, _, err := r.ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if tbl.NumRows != total {
		t.Fatalf("rows = %d, want %d", tbl.NumRows, total)
	}
	for i := 0; i < total; i++ {
		if tbl.Columns[0].IsValid(i) != wantValid[i] {
			t.Fatalf("row %d int validity = %v, want %v", i, tbl.Columns[0].IsValid(i), wantValid[i])
		}
		if tbl.Columns[1].IsValid(i) != wantValid[i] {
			t.Fatalf("row %d string validity = %v, want %v", i, tbl.Columns[1].IsValid(i), wantValid[i])
		}
		if wantValid[i] {
			if tbl.Columns[0].Int64s[i] != wantI[i] {
				t.Fatalf("row %d int = %d, want %d", i, tbl.Columns[0].Int64s[i], wantI[i])
			}
			if tbl.Columns[1].Strings[i] != wantS[i] {
				t.Fatalf("row %d string = %q, want %q", i, tbl.Columns[1].Strings[i], wantS[i])
			}
		}
	}

	// Filtered reads must return the same validity and values.
	got, _, err := r.Query(Query{
		Columns: []string{"s", "i"},
		Filters: []Predicate{{Column: "i", Op: OpIsNull}},
	})
	if err != nil {
		t.Fatal(err)
	}
	wantNulls := 0
	for _, v := range wantValid {
		if !v {
			wantNulls++
		}
	}
	if got.NumRows != wantNulls {
		t.Fatalf("null rows = %d, want %d", got.NumRows, wantNulls)
	}
	for i := 0; i < got.NumRows; i++ {
		if !got.Columns[0].IsNull(i) {
			t.Fatalf("row %d should be null", i)
		}
	}
}

func TestConcurrentReaders(t *testing.T) {
	dir := t.TempDir()
	rows := genRows(t, 20_000, 99)
	path := filepath.Join(dir, "shared.alog")
	writeTestFile(t, path, rows, Config{RowGroupRows: 1024})

	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()

	queries := []Query{
		{},
		{Columns: []string{"level", "latency"}},
		{Columns: []string{"user"}, Filters: []Predicate{{Column: "level", Op: OpEq, Value: StringValue("ERROR")}}},
		{Columns: []string{"ts"}, Filters: []Predicate{{Column: "ts", Op: OpGe, Value: IntValue(1_700_000_400)}}, Limit: 500},
	}

	var wg sync.WaitGroup
	var failures atomic.Int64
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for k := 0; k < 8; k++ {
				q := queries[(g+k)%len(queries)]
				tbl, _, err := r.Query(q)
				if err != nil {
					t.Errorf("g%d query: %v", g, err)
					failures.Add(1)
					return
				}
				if tbl.NumRows == 0 && len(q.Columns) == 0 && len(q.Filters) == 0 && len(rows) != tbl.NumRows {
					t.Errorf("g%d full read rows=%d", g, tbl.NumRows)
					failures.Add(1)
					return
				}
				// Spot-check a value to catch cross-goroutine buffer reuse.
				if len(q.Columns) > 0 && tbl.NumRows > 0 {
					c, _ := tbl.Column(q.Columns[0])
					if c != nil && c.Len() != tbl.NumRows {
						t.Errorf("g%d column length mismatch", g)
						failures.Add(1)
					}
				}
			}
		}(g)
	}
	wg.Wait()
	if failures.Load() != 0 {
		t.Fatalf("%d concurrent failures", failures.Load())
	}
}

func TestConcurrentWritersDifferentFiles(t *testing.T) {
	dir := t.TempDir()
	var wg sync.WaitGroup
	errs := make(chan error, 16)
	for g := 0; g < 16; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			path := filepath.Join(dir, fmt.Sprintf("w%d.alog", g))
			w, err := CreateWriter(path, testSchema, Config{RowGroupRows: 256, Compression: CompressionNone})
			if err != nil {
				errs <- err
				return
			}
			rows := genRows(t, 3000, int64(g))
			for i := 0; i < len(rows); i += 100 {
				end := i + 100
				if end > len(rows) {
					end = len(rows)
				}
				if err := w.WriteBatch(toBatch(rows[i:end])); err != nil {
					errs <- err
					w.Abort()
					return
				}
			}
			if err := w.Close(); err != nil {
				errs <- err
				return
			}
			r, err := Open(path)
			if err != nil {
				errs <- err
				return
			}
			defer r.Close()
			if r.NumRows() != int64(len(rows)) {
				errs <- fmt.Errorf("w%d: rows=%d", g, r.NumRows())
			}
		}(g)
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatal(err)
	}
}

func TestNoFileHandleLeak(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "l.alog")
	writeTestFile(t, path, genRows(t, 1000, 8), Config{})

	before := openFDCount(t)
	for i := 0; i < 500; i++ {
		r, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		if _, _, err := r.Query(Query{Columns: []string{"ts"}, Limit: 1}); err != nil {
			t.Fatal(err)
		}
		if err := r.Close(); err != nil {
			t.Fatal(err)
		}
	}
	// Failed opens must not leak either.
	for i := 0; i < 200; i++ {
		b := make([]byte, 80)
		p := filepath.Join(dir, fmt.Sprintf("bad%d.alog", i))
		if err := os.WriteFile(p, b, 0o644); err != nil {
			t.Fatal(err)
		}
		if r, err := Open(p); err == nil {
			r.Close()
		}
	}
	after := openFDCount(t)
	if after > before+30 { // small slack for test framework activity
		t.Fatalf("file descriptors grew from %d to %d", before, after)
	}
}

func openFDCount(t *testing.T) int {
	t.Helper()
	ents, err := os.ReadDir("/dev/fd")
	if err != nil {
		t.Skip("cannot enumerate /dev/fd")
	}
	return len(ents)
}
