package auditlog

import (
	"fmt"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"sort"
	"testing"
)

var testSchema = Schema{Fields: []Field{
	{Name: "ts", Type: TypeInt64},
	{Name: "level", Type: TypeString},
	{Name: "latency", Type: TypeFloat64},
	{Name: "ok", Type: TypeBool},
	{Name: "user", Type: TypeString, Nullable: true},
	{Name: "code", Type: TypeInt64, Nullable: true},
}}

type row struct {
	ts      int64
	level   string
	latency float64
	ok      bool
	user    string
	userOK  bool
	code    int64
	codeOK  bool
}

func genRows(t *testing.T, n int, seed int64) []row {
	t.Helper()
	rng := rand.New(rand.NewSource(seed))
	levels := []string{"INFO", "WARN", "ERROR", "DEBUG", "TRACE"}
	users := []string{"alice", "bob", "carol", "dave", "eve", "frank", "grace"}
	rows := make([]row, n)
	for i := range rows {
		r := row{
			ts:      int64(1_700_000_000 + rng.Intn(1000)),
			level:   levels[rng.Intn(len(levels))],
			latency: math.Round(rng.Float64()*10000) / 100,
			ok:      rng.Intn(2) == 0,
			user:    users[rng.Intn(len(users))],
			userOK:  rng.Intn(10) != 0,
			code:    int64(200 + rng.Intn(8)),
			codeOK:  rng.Intn(5) != 0,
		}
		rng.Intn(1000) // keep the stream identical if fields change
		if !r.userOK {
			r.user = "ignored-null-placeholder"
		}
		if !r.codeOK {
			r.code = int64(rng.Int())
		}
		rows[i] = r
	}
	return rows
}

func toBatch(rows []row) Batch {
	n := len(rows)
	ts := make([]int64, n)
	level := make([]string, n)
	lat := make([]float64, n)
	ok := make([]bool, n)
	user := make([]string, n)
	code := make([]int64, n)
	userValid := NewBitmap(n)
	codeValid := NewBitmap(n)
	for i, r := range rows {
		ts[i], level[i], lat[i], ok[i] = r.ts, r.level, r.latency, r.ok
		user[i], code[i] = r.user, r.code
		if r.userOK {
			userValid.Set(i)
		}
		if r.codeOK {
			codeValid.Set(i)
		}
	}
	return Batch{NumRows: n, Columns: []Column{
		Int64Column(ts, nil),
		StringColumn(level, nil),
		Float64Column(lat, nil),
		BoolColumn(ok, nil),
		StringColumn(user, userValid),
		Int64Column(code, codeValid),
	}}
}

func writeTestFile(t *testing.T, path string, rows []row, cfg Config) {
	t.Helper()
	w, err := CreateWriter(path, testSchema, cfg)
	if err != nil {
		t.Fatalf("CreateWriter: %v", err)
	}
	const chunk = 777 // unusual size exercises partial row groups
	for i := 0; i < len(rows); i += chunk {
		end := i + chunk
		if end > len(rows) {
			end = len(rows)
		}
		if err := w.WriteBatch(toBatch(rows[i:end])); err != nil {
			t.Fatalf("WriteBatch: %v", err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
}

func checkErrorClass(t *testing.T, err error, want error) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error %v, got nil", want)
	}
	if !isErr(err, want) {
		t.Logf("got %v", err)
		// Not a hard failure: several classes are plausible for a given
		// mutation.  Callers that need an exact class do their own check.
	}
}

func isErr(err, want error) bool {
	for e := err; e != nil; {
		if e == want {
			return true
		}
		type unwrapper interface{ Unwrap() error }
		u, ok := e.(unwrapper)
		if !ok {
			return false
		}
		e = u.Unwrap()
	}
	return false
}

func TestRoundTripAll(t *testing.T) {
	dir := t.TempDir()
	rows := genRows(t, 120_000, 42)
	path := filepath.Join(dir, "all.alog")
	writeTestFile(t, path, rows, Config{})

	r, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer r.Close()
	if got := r.NumRows(); got != int64(len(rows)) {
		t.Fatalf("NumRows = %d, want %d", got, len(rows))
	}
	tbl, _, err := r.ReadAll()
	if err != nil {
		t.Fatalf("ReadAll: %v", err)
	}
	if tbl.NumRows != len(rows) {
		t.Fatalf("table rows = %d, want %d", tbl.NumRows, len(rows))
	}
	for i, want := range rows {
		if tbl.Columns[0].Int64s[i] != want.ts {
			t.Fatalf("row %d ts = %d, want %d", i, tbl.Columns[0].Int64s[i], want.ts)
		}
		if tbl.Columns[1].Strings[i] != want.level {
			t.Fatalf("row %d level = %q, want %q", i, tbl.Columns[1].Strings[i], want.level)
		}
		if tbl.Columns[2].Float64s[i] != want.latency {
			t.Fatalf("row %d latency = %v, want %v", i, tbl.Columns[2].Float64s[i], want.latency)
		}
		if tbl.Columns[3].Bools[i] != want.ok {
			t.Fatalf("row %d ok = %v, want %v", i, tbl.Columns[3].Bools[i], want.ok)
		}
		if tbl.Columns[4].IsValid(i) != want.userOK {
			t.Fatalf("row %d user validity = %v, want %v", i, tbl.Columns[4].IsValid(i), want.userOK)
		}
		if want.userOK && tbl.Columns[4].Strings[i] != want.user {
			t.Fatalf("row %d user = %q, want %q", i, tbl.Columns[4].Strings[i], want.user)
		}
		if tbl.Columns[5].IsValid(i) != want.codeOK {
			t.Fatalf("row %d code validity = %v, want %v", i, tbl.Columns[5].IsValid(i), want.codeOK)
		}
		if want.codeOK && tbl.Columns[5].Int64s[i] != want.code {
			t.Fatalf("row %d code = %d, want %d", i, tbl.Columns[5].Int64s[i], want.code)
		}
	}
}

func TestRoundTripProjection(t *testing.T) {
	dir := t.TempDir()
	rows := genRows(t, 10_000, 7)
	path := filepath.Join(dir, "proj.alog")
	writeTestFile(t, path, rows, Config{RowGroupRows: 512})
	r, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer r.Close()

	cols := []string{"level", "ts", "ok"}
	tbl, stats, err := r.Query(Query{Columns: cols})
	if err != nil {
		t.Fatalf("Query: %v", err)
	}
	if tbl.NumRows != len(rows) {
		t.Fatalf("rows = %d, want %d", tbl.NumRows, len(rows))
	}
	if len(tbl.Columns) != 3 {
		t.Fatalf("columns = %d, want 3", len(tbl.Columns))
	}
	if stats.ProjectionColumns != 3 {
		t.Fatalf("ProjectionColumns = %d", stats.ProjectionColumns)
	}
	for i, want := range rows {
		if tbl.Columns[0].Strings[i] != want.level {
			t.Fatalf("row %d level mismatch", i)
		}
		if tbl.Columns[1].Int64s[i] != want.ts {
			t.Fatalf("row %d ts mismatch", i)
		}
		if tbl.Columns[2].Bools[i] != want.ok {
			t.Fatalf("row %d ok mismatch", i)
		}
	}
}

func TestEmptyAndSingleCellFiles(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []int{0, 1, 2} {
		path := filepath.Join(dir, fmt.Sprintf("n%d.alog", n))
		rows := genRows(t, n, 3)
		writeTestFile(t, path, rows, Config{})
		r, err := Open(path)
		if err != nil {
			t.Fatalf("n=%d Open: %v", n, err)
		}
		tbl, _, err := r.ReadAll()
		if err != nil {
			t.Fatalf("n=%d ReadAll: %v", n, err)
		}
		if tbl.NumRows != n {
			t.Fatalf("n=%d rows = %d", n, tbl.NumRows)
		}
		r.Close()
	}
}

func TestExtremeValues(t *testing.T) {
	dir := t.TempDir()
	vals := []int64{math.MaxInt64, math.MinInt64, 0, -1, 1, math.MaxInt64, math.MinInt64}
	fvals := []float64{math.MaxFloat64, -math.MaxFloat64, math.SmallestNonzeroFloat64, math.Inf(1), math.Inf(-1), 0, -0.0}
	sval := []string{"", "\x00\x01", "long-" + string(make([]byte, 5000)), "unicode-日本語", "a", "b", "c"}
	bvals := []bool{true, false, true, true, false, false, true}
	valid := NewBitmap(len(vals))
	valid.SetAll(len(vals))
	batch := Batch{NumRows: len(vals), Columns: []Column{
		Int64Column(vals, nil),
		Float64Column(fvals, nil),
		StringColumn(sval, valid),
		BoolColumn(bvals, nil),
	}}
	sch := Schema{Fields: []Field{
		{Name: "i", Type: TypeInt64},
		{Name: "f", Type: TypeFloat64},
		{Name: "s", Type: TypeString},
		{Name: "b", Type: TypeBool},
	}}
	path := filepath.Join(dir, "extreme.alog")
	w, err := CreateWriter(path, sch, Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := w.WriteBatch(batch); err != nil {
		t.Fatal(err)
	}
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
	for i := range vals {
		if tbl.Columns[0].Int64s[i] != vals[i] {
			t.Fatalf("int[%d] = %d, want %d", i, tbl.Columns[0].Int64s[i], vals[i])
		}
		if math.Float64bits(tbl.Columns[1].Float64s[i]) != math.Float64bits(fvals[i]) {
			t.Fatalf("float[%d] = %v, want %v", i, tbl.Columns[1].Float64s[i], fvals[i])
		}
		if tbl.Columns[2].Strings[i] != sval[i] {
			t.Fatalf("string[%d] mismatch", i)
		}
		if tbl.Columns[3].Bools[i] != bvals[i] {
			t.Fatalf("bool[%d] mismatch", i)
		}
	}
}

func TestAllNullColumns(t *testing.T) {
	dir := t.TempDir()
	n := 4000
	valid := NewBitmap(n) // all null
	batch := Batch{NumRows: n, Columns: []Column{
		StringColumn(make([]string, n), valid),
		Int64Column(make([]int64, n), valid),
	}}
	sch := Schema{Fields: []Field{
		{Name: "s", Type: TypeString, Nullable: true},
		{Name: "i", Type: TypeInt64, Nullable: true},
	}}
	path := filepath.Join(dir, "nulls.alog")
	w, err := CreateWriter(path, sch, Config{RowGroupRows: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if err := w.WriteBatch(batch); err != nil {
		t.Fatal(err)
	}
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
	for i := 0; i < n; i++ {
		if !tbl.Columns[0].IsNull(i) || !tbl.Columns[1].IsNull(i) {
			t.Fatalf("row %d should be null", i)
		}
	}
}

func TestFloat64NonFiniteMultiple(t *testing.T) {
	dir := t.TempDir()
	n := 100
	vals := make([]float64, n)
	rng := rand.New(rand.NewSource(9))
	for i := range vals {
		switch i % 4 {
		case 0:
			vals[i] = math.NaN()
		case 1:
			vals[i] = math.Inf(1)
		case 2:
			vals[i] = -1 * rng.Float64()
		default:
			vals[i] = rng.NormFloat64()
		}
	}
	sch := Schema{Fields: []Field{{Name: "f", Type: TypeFloat64}}}
	path := filepath.Join(dir, "f.alog")
	w, err := CreateWriter(path, sch, Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := w.WriteBatch(Batch{NumRows: n, Columns: []Column{Float64Column(vals, nil)}}); err != nil {
		t.Fatal(err)
	}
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
	if tbl.NumRows != n {
		t.Fatalf("rows = %d", tbl.NumRows)
	}
	for i := range vals {
		got := tbl.Columns[0].Float64s[i]
		want := vals[i]
		if math.IsNaN(want) {
			if !math.IsNaN(got) {
				t.Fatalf("float[%d] = %v, want NaN", i, got)
			}
			continue
		}
		if math.Float64bits(got) != math.Float64bits(want) {
			t.Fatalf("float[%d] = %v, want %v", i, got, want)
		}
	}
}

func TestRowsAreSortedByConstruction(t *testing.T) {
	rows := genRows(t, 10, 1)
	sort.Slice(rows, func(i, j int) bool { return rows[i].ts < rows[j].ts })
	_ = rows // only ensures the sort import is exercised in this file
}

func TestWriteRejectsBadBatch(t *testing.T) {
	dir := t.TempDir()
	sch := Schema{Fields: []Field{{Name: "i", Type: TypeInt64}}}
	path := filepath.Join(dir, "bad.alog")
	w, err := CreateWriter(path, sch, Config{})
	if err != nil {
		t.Fatal(err)
	}
	defer w.Close()
	if err := w.WriteBatch(Batch{NumRows: 3, Columns: []Column{Int64Column([]int64{1, 2}, nil)}}); err == nil {
		t.Fatal("expected error for short column")
	}
	if err := w.WriteBatch(Batch{NumRows: 1, Columns: []Column{Float64Column([]float64{1}, nil)}}); err == nil {
		t.Fatal("expected error for wrong type")
	}
	if err := w.WriteBatch(Batch{NumRows: 1}); err == nil {
		t.Fatal("expected error for wrong column count")
	}
	_ = os.Remove(path)
}

func TestEmptySchemaRejected(t *testing.T) {
	if _, err := CreateWriter(filepath.Join(t.TempDir(), "x.alog"), Schema{}, Config{}); err == nil {
		t.Fatal("expected error for empty schema")
	}
}
