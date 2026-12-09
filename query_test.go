package auditlog

import (
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"testing"
)

func filterRows(rows []row, preds []Predicate, proj []string, off, limit int) *Table {
	sch := testSchema
	var cols []int
	for _, name := range proj {
		cols = append(cols, sch.IndexOf(name))
	}
	out := &Table{Schema: Schema{Fields: make([]Field, 0, len(cols))}}
	for _, ci := range cols {
		out.Schema.Fields = append(out.Schema.Fields, sch.Fields[ci])
		out.Columns = append(out.Columns, Column{Type: sch.Fields[ci].Type, Valid: NewBitmap(0)})
	}
	matched := 0
	for _, r := range rows {
		ok := true
		for _, p := range preds {
			var v bool
			switch p.Column {
			case "ts":
				v = matchInt(r.ts, p.Op, p.Value.Int64)
			case "code":
				if p.Op == OpIsNull {
					v = !r.codeOK
				} else if p.Op == OpNotNull {
					v = r.codeOK
				} else {
					v = r.codeOK && matchInt(r.code, p.Op, p.Value.Int64)
				}
			case "level":
				v = matchStr(r.level, p.Op, p.Value.Str)
			case "user":
				if p.Op == OpIsNull {
					v = !r.userOK
				} else if p.Op == OpNotNull {
					v = r.userOK
				} else {
					v = r.userOK && matchStr(r.user, p.Op, p.Value.Str)
				}
			case "latency":
				v = matchFloat(r.latency, p.Op, p.Value.Float64)
			case "ok":
				v = matchBool(r.ok, p.Op, p.Value.Bool)
			}
			if !v {
				ok = false
				break
			}
		}
		if !ok {
			continue
		}
		matched++
		if matched <= off {
			continue
		}
		if limit > 0 && out.NumRows >= limit {
			break
		}
		for oi, ci := range cols {
			f := sch.Fields[ci]
			valid := true
			switch f.Name {
			case "ts":
				out.Columns[oi].Int64s = append(out.Columns[oi].Int64s, r.ts)
			case "level":
				out.Columns[oi].Strings = append(out.Columns[oi].Strings, r.level)
			case "latency":
				out.Columns[oi].Float64s = append(out.Columns[oi].Float64s, r.latency)
			case "ok":
				out.Columns[oi].Bools = append(out.Columns[oi].Bools, r.ok)
			case "user":
				valid = r.userOK
				out.Columns[oi].Strings = append(out.Columns[oi].Strings, r.user)
			case "code":
				valid = r.codeOK
				out.Columns[oi].Int64s = append(out.Columns[oi].Int64s, r.code)
			}
			if valid {
				out.Columns[oi].Valid.Set(out.NumRows)
			}
		}
		out.NumRows++
	}
	for i := range out.Columns {
		if out.Columns[i].Valid.AllValid(out.NumRows) {
			out.Columns[i].Valid = nil
		}
	}
	return out
}

func matchInt(a int64, op Op, b int64) bool {
	switch op {
	case OpEq:
		return a == b
	case OpNe:
		return a != b
	case OpLt:
		return a < b
	case OpLe:
		return a <= b
	case OpGt:
		return a > b
	case OpGe:
		return a >= b
	}
	return false
}
func matchStr(a string, op Op, b string) bool {
	switch op {
	case OpEq:
		return a == b
	case OpNe:
		return a != b
	case OpLt:
		return a < b
	case OpLe:
		return a <= b
	case OpGt:
		return a > b
	case OpGe:
		return a >= b
	case OpPrefix:
		return len(a) >= len(b) && a[:len(b)] == b
	}
	return false
}
func matchFloat(a float64, op Op, b float64) bool {
	switch op {
	case OpEq:
		return a == b
	case OpNe:
		return a != b
	case OpLt:
		return a < b
	case OpLe:
		return a <= b
	case OpGt:
		return a > b
	case OpGe:
		return a >= b
	}
	return false
}
func matchBool(a bool, op Op, b bool) bool {
	switch op {
	case OpEq:
		return a == b
	case OpNe:
		return a != b
	}
	return false
}

func sameTable(t *testing.T, got, want *Table) {
	t.Helper()
	if got.NumRows != want.NumRows {
		t.Fatalf("row count = %d, want %d", got.NumRows, want.NumRows)
	}
	for ci := range want.Columns {
		g := &got.Columns[ci]
		w := &want.Columns[ci]
		switch w.Type {
		case TypeInt64:
			for i := 0; i < w.Len(); i++ {
				if g.IsValid(i) != w.IsValid(i) {
					t.Fatalf("col %d row %d validity = %v, want %v", ci, i, g.IsValid(i), w.IsValid(i))
				}
				if !w.IsValid(i) {
					continue
				}
				if g.Int64s[i] != w.Int64s[i] {
					t.Fatalf("col %d row %d = %d, want %d", ci, i, g.Int64s[i], w.Int64s[i])
				}
			}
		case TypeFloat64:
			for i := 0; i < w.Len(); i++ {
				if g.IsValid(i) != w.IsValid(i) {
					t.Fatalf("col %d row %d validity = %v, want %v", ci, i, g.IsValid(i), w.IsValid(i))
				}
				if !w.IsValid(i) {
					continue
				}
				if g.Float64s[i] != w.Float64s[i] {
					t.Fatalf("col %d row %d = %v, want %v", ci, i, g.Float64s[i], w.Float64s[i])
				}
			}
		case TypeString:
			for i := 0; i < w.Len(); i++ {
				if g.IsValid(i) != w.IsValid(i) {
					t.Fatalf("col %d row %d validity = %v, want %v", ci, i, g.IsValid(i), w.IsValid(i))
				}
				if !w.IsValid(i) {
					continue
				}
				if g.Strings[i] != w.Strings[i] {
					t.Fatalf("col %d row %d = %q, want %q", ci, i, g.Strings[i], w.Strings[i])
				}
			}
		case TypeBool:
			for i := 0; i < w.Len(); i++ {
				if g.IsValid(i) != w.IsValid(i) {
					t.Fatalf("col %d row %d validity = %v, want %v", ci, i, g.IsValid(i), w.IsValid(i))
				}
				if !w.IsValid(i) {
					continue
				}
				if g.Bools[i] != w.Bools[i] {
					t.Fatalf("col %d row %d = %v, want %v", ci, i, g.Bools[i], w.Bools[i])
				}
			}
		}
	}
}

func TestQueryFilters(t *testing.T) {
	dir := t.TempDir()
	rows := genRows(t, 30_000, 11)
	path := filepath.Join(dir, "q.alog")
	writeTestFile(t, path, rows, Config{RowGroupRows: 1024})
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()

	cases := []struct {
		name string
		q    Query
		want []Predicate
		proj []string
	}{
		{"eq-level", Query{Columns: []string{"ts"}, Filters: []Predicate{{Column: "level", Op: OpEq, Value: StringValue("ERROR")}}}, []Predicate{{Column: "level", Op: OpEq, Value: StringValue("ERROR")}}, []string{"ts"}},
		{"range-ts", Query{Columns: []string{"level", "code"}, Filters: []Predicate{{Column: "ts", Op: OpGe, Value: IntValue(1_700_000_500)}, {Column: "ts", Op: OpLt, Value: IntValue(1_700_000_600)}}}, []Predicate{{Column: "ts", Op: OpGe, Value: IntValue(1_700_000_500)}, {Column: "ts", Op: OpLt, Value: IntValue(1_700_000_600)}}, []string{"level", "code"}},
		{"prefix-user", Query{Columns: []string{"user"}, Filters: []Predicate{{Column: "user", Op: OpPrefix, Value: StringValue("ca")}}}, []Predicate{{Column: "user", Op: OpPrefix, Value: StringValue("ca")}}, []string{"user"}},
		{"isnull-code", Query{Columns: []string{"ts"}, Filters: []Predicate{{Column: "code", Op: OpIsNull}}}, []Predicate{{Column: "code", Op: OpIsNull}}, []string{"ts"}},
		{"notnull-user-eq", Query{Columns: []string{"level"}, Filters: []Predicate{{Column: "user", Op: OpNotNull}, {Column: "level", Op: OpNe, Value: StringValue("INFO")}}}, []Predicate{{Column: "user", Op: OpNotNull}, {Column: "level", Op: OpNe, Value: StringValue("INFO")}}, []string{"level"}},
		{"bool", Query{Columns: []string{"ts"}, Filters: []Predicate{{Column: "ok", Op: OpEq, Value: BoolValue(true)}}}, []Predicate{{Column: "ok", Op: OpEq, Value: BoolValue(true)}}, []string{"ts"}},
		{"float", Query{Columns: []string{"latency"}, Filters: []Predicate{{Column: "latency", Op: OpGt, Value: FloatValue(90)}}}, []Predicate{{Column: "latency", Op: OpGt, Value: FloatValue(90)}}, []string{"latency"}},
		{"offset-limit", Query{Columns: []string{"ts"}, Filters: []Predicate{{Column: "level", Op: OpEq, Value: StringValue("WARN")}}, Offset: 5, Limit: 20}, []Predicate{{Column: "level", Op: OpEq, Value: StringValue("WARN")}}, []string{"ts"}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got, stats, err := r.Query(c.q)
			if err != nil {
				t.Fatalf("Query: %v", err)
			}
			want := filterRows(rows, c.want, c.proj, c.q.Offset, c.q.Limit)
			sameTable(t, got, want)
			if stats.RowsReturned != int64(want.NumRows) {
				t.Fatalf("stats.RowsReturned = %d", stats.RowsReturned)
			}
		})
	}
}

func TestQuerySkipsGroupsAndBytes(t *testing.T) {
	dir := t.TempDir()
	const n = 200_000
	// Timestamps increase monotonically, so a narrow range touches only a
	// few row groups.
	rows := make([]row, n)
	userVals := NewBitmap(n)
	codeVals := NewBitmap(n)
	for i := range rows {
		rows[i] = row{ts: int64(i), level: "INFO", latency: float64(i), ok: i%2 == 0, user: "u" + strconv.Itoa(i%1000), userOK: true, code: int64(i % 100), codeOK: true}
		userVals.Set(i)
		codeVals.Set(i)
	}
	s := Schema{Fields: []Field{
		{Name: "ts", Type: TypeInt64},
		{Name: "level", Type: TypeString},
		{Name: "latency", Type: TypeFloat64},
		{Name: "ok", Type: TypeBool},
		{Name: "user", Type: TypeString},
		{Name: "code", Type: TypeInt64},
	}}
	path := filepath.Join(dir, "skip.alog")
	w, err := CreateWriter(path, s, Config{RowGroupRows: 2048})
	if err != nil {
		t.Fatal(err)
	}
	const chunk = 2048
	for i := 0; i < n; i += chunk {
		end := i + chunk
		if end > n {
			end = n
		}
		b := Batch{NumRows: end - i}
		ts := make([]int64, end-i)
		lev := make([]string, end-i)
		lat := make([]float64, end-i)
		ok := make([]bool, end-i)
		usr := make([]string, end-i)
		cd := make([]int64, end-i)
		for j := i; j < end; j++ {
			ts[j-i] = rows[j].ts
			lev[j-i] = rows[j].level
			lat[j-i] = rows[j].latency
			ok[j-i] = rows[j].ok
			usr[j-i] = rows[j].user
			cd[j-i] = rows[j].code
		}
		b.Columns = []Column{Int64Column(ts, nil), StringColumn(lev, nil), Float64Column(lat, nil), BoolColumn(ok, nil), StringColumn(usr, userVals), Int64Column(cd, codeVals)}
		// Rebuild validity bitmaps per chunk.
		uv := NewBitmap(end - i)
		cv := NewBitmap(end - i)
		uv.SetAll(end - i)
		cv.SetAll(end - i)
		b.Columns[4].Valid = uv
		b.Columns[5].Valid = cv
		if err := w.WriteBatch(b); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(path)
	t.Logf("file size: %d bytes for %d rows (%.2f bytes/row)", info.Size(), n, float64(info.Size())/float64(n))

	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	beforeAll := r.BytesRead()
	full, _, err := r.Query(Query{})
	if err != nil {
		t.Fatal(err)
	}
	_ = full
	fullBytes := r.BytesRead() - beforeAll

	narrow, stats, err := r.Query(Query{
		Columns: []string{"user"},
		Filters: []Predicate{{Column: "ts", Op: OpGe, Value: IntValue(150_000)}, {Column: "ts", Op: OpLt, Value: IntValue(150_500)}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if narrow.NumRows != 500 {
		t.Fatalf("narrow rows = %d, want 500", narrow.NumRows)
	}
	if stats.RowGroupsScanned > 3 {
		t.Fatalf("scanned %d row groups, want <= 3 of %d", stats.RowGroupsScanned, stats.RowGroupsTotal)
	}
	if stats.RowGroupsSkipped != stats.RowGroupsTotal-stats.RowGroupsScanned {
		t.Fatalf("skip accounting mismatch: %+v", stats)
	}

	before := r.BytesRead()
	tbl, qstats, err := r.Query(Query{
		Columns: []string{"user"},
		Filters: []Predicate{{Column: "ts", Op: OpGe, Value: IntValue(150_000)}, {Column: "ts", Op: OpLt, Value: IntValue(150_500)}},
	})
	if err != nil {
		t.Fatal(err)
	}
	perQuery := r.BytesRead() - before
	t.Logf("full read bytes=%d, narrow query bytes=%d (%.2f%%), rows=%d", fullBytes, perQuery, 100*float64(perQuery)/float64(fullBytes), tbl.NumRows)
	if perQuery >= fullBytes {
		t.Fatalf("narrow query read %d bytes, full read read %d; expected fewer", perQuery, fullBytes)
	}
	if qstats.ChunksRead > 3*2 {
		t.Fatalf("narrow query read %d chunks", qstats.ChunksRead)
	}
	if qstats.BytesRead != perQuery {
		t.Fatalf("stats.BytesRead = %d, want delta %d", qstats.BytesRead, perQuery)
	}
	if qstats.BytesRead >= fullBytes {
		t.Fatalf("stats.BytesRead %d not below full read %d", qstats.BytesRead, fullBytes)
	}
}

func TestCompressionEffectiveness(t *testing.T) {
	dir := t.TempDir()
	const n = 120_000
	s := Schema{Fields: []Field{
		{Name: "code", Type: TypeInt64},
		{Name: "level", Type: TypeString},
		{Name: "msg", Type: TypeString},
	}}
	path := filepath.Join(dir, "c.alog")
	w, err := CreateWriter(path, s, Config{RowGroupRows: 4096})
	if err != nil {
		t.Fatal(err)
	}
	levels := []string{"INFO", "WARN", "ERROR", "DEBUG"}
	msgs := []string{"user login succeeded", "request completed", "permission denied", "timeout while calling upstream"}
	const chunk = 4096
	for i := 0; i < n; i += chunk {
		end := i + chunk
		if end > n {
			end = n
		}
		k := end - i
		codes := make([]int64, k)
		lev := make([]string, k)
		msg := make([]string, k)
		for j := 0; j < k; j++ {
			codes[j] = int64((i + j) % 500)
			lev[j] = levels[(i+j)%len(levels)]
			msg[j] = msgs[(i+j)%len(msgs)]
		}
		if err := w.WriteBatch(Batch{NumRows: k, Columns: []Column{Int64Column(codes, nil), StringColumn(lev, nil), StringColumn(msg, nil)}}); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	info, _ := os.Stat(path)
	t.Logf("compressed %d rows into %d bytes (%.2f bytes/row); raw source roughly %.2f bytes/row", n, info.Size(), float64(info.Size())/float64(n), float64(n*(8+6+30))/float64(n))
	// Repetitive strings and narrow ints should compress to far less than
	// 20 bytes per row.
	if bytesPerRow := float64(info.Size()) / float64(n); bytesPerRow > 20 {
		t.Fatalf("poor compression: %.2f bytes/row", bytesPerRow)
	}

	// Re-read fully to make sure the data survived.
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
		t.Fatal("wrong row count")
	}
	sort.Slice(levels, func(a, b int) bool { return levels[a] < levels[b] })
}

func TestQueryErrors(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "e.alog")
	writeTestFile(t, path, genRows(t, 100, 2), Config{RowGroupRows: 128})
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	bad := []Query{
		{Columns: []string{"nope"}},
		{Columns: []string{"ts", "ts"}},
		{Filters: []Predicate{{Column: "nope", Op: OpEq, Value: IntValue(1)}}},
		{Filters: []Predicate{{Column: "ts", Op: OpEq, Value: StringValue("x")}}},
		{Filters: []Predicate{{Column: "level", Op: OpPrefix, Value: IntValue(1)}}},
		{Offset: -1},
		{Limit: -5},
		{Filters: []Predicate{{Column: "level", Op: OpEq, Value: StringValue("INFO")}, {Column: "level", Op: OpEq, Value: StringValue("WARN")}}},
	}
	// The last query is actually valid; drop it from the error list.
	for _, q := range bad[:len(bad)-1] {
		if _, _, err := r.Query(q); err == nil {
			t.Fatalf("expected error for query %+v", q)
		}
	}
	// Multiple filters on the same column are allowed.
	if _, _, err := r.Query(bad[len(bad)-1]); err != nil {
		t.Fatalf("multi-filter query failed: %v", err)
	}
}

func TestQueryEmptyAndOutOfRange(t *testing.T) {
	dir := t.TempDir()
	rows := genRows(t, 50, 4)
	path := filepath.Join(dir, "x.alog")
	writeTestFile(t, path, rows, Config{RowGroupRows: 64})
	r, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	tbl, _, err := r.Query(Query{Offset: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if tbl.NumRows != 0 {
		t.Fatalf("rows = %d, want 0", tbl.NumRows)
	}
	tbl, _, err = r.Query(Query{Columns: []string{"ts"}, Limit: 1})
	if err != nil {
		t.Fatal(err)
	}
	if tbl.NumRows != 1 || tbl.Columns[0].Int64s[0] != rows[0].ts {
		t.Fatalf("limit 1 wrong: %+v", tbl.Columns[0].Int64s)
	}
}

func TestSchemaHelpers(t *testing.T) {
	if _, ok := testSchema.Field("level"); !ok {
		t.Fatal("Field(level) missing")
	}
	if testSchema.IndexOf("nope") != -1 {
		t.Fatal("IndexOf(nope) should be -1")
	}
	if err := testSchema.Validate(); err != nil {
		t.Fatal(err)
	}
	dup := Schema{Fields: []Field{{Name: "a", Type: TypeInt64}, {Name: "a", Type: TypeInt64}}}
	if err := dup.Validate(); err == nil {
		t.Fatal("duplicate names should fail validation")
	}
}
