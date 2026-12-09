package auditlog

import (
	"strings"
)

// Query executes a projection + filter scan.
//
// Only the row groups whose zone maps prove they cannot match are skipped, and
// within a scanned group only the projection and filter column chunks are
// read.  Nulls never satisfy comparison predicates; use OpIsNull/OpNotNull to
// match them explicitly.
func (r *Reader) Query(q Query) (*Table, QueryStats, error) {
	// Hold the read lock for the whole scan so Close cannot release (and
	// the OS cannot recycle) the file descriptor underneath in-flight reads.
	r.mu.RLock()
	defer r.mu.RUnlock()
	if r.closed {
		return nil, QueryStats{}, ErrClosed
	}
	startBytes := r.bytesRead.Load()
	tbl, stats, err := r.query(q)
	stats.BytesRead = r.bytesRead.Load() - startBytes
	return tbl, stats, err
}

// query is the body of Query; it does not account for bytes read.
func (r *Reader) query(q Query) (*Table, QueryStats, error) {
	var stats QueryStats
	plan, err := r.plan(q)
	if err != nil {
		return nil, stats, err
	}
	stats.RowGroupsTotal = len(r.meta.groups)
	stats.ProjectionColumns = len(plan.projCols)
	stats.FilterColumns = len(plan.filterCols)

	out := &Table{Schema: plan.outSchema}
	outCols := make([]Column, len(plan.projCols))
	for i, ci := range plan.projCols {
		outCols[i] = newOutputColumn(r.meta.schema.Fields[ci].Type)
	}
	// Buffers for values copied per row.
	var taken int64 // rows matched so far including skipped by offset
	var produced int64

	stop := false
	for gi := range r.meta.groups {
		g := &r.meta.groups[gi]
		if !r.groupMayMatch(g, plan) {
			stats.RowGroupsSkipped++
			if q.Limit > 0 && produced >= int64(q.Limit) {
				stop = true
			}
			if stop {
				break
			}
			continue
		}
		stats.RowGroupsScanned++
		stats.RowsScanned += int64(g.rows)

		cols := make(map[int]*Column, len(plan.neededCols))
		for _, ci := range plan.neededCols {
			col, err := r.readChunk(g, ci)
			if err != nil {
				return nil, stats, err
			}
			stats.ChunksRead++
			stats.ColumnsRead++
			cc := col
			cols[ci] = &cc
		}

		for row := 0; row < g.rows; row++ {
			if !plan.matches(cols, row) {
				continue
			}
			taken++
			if taken <= int64(q.Offset) {
				continue
			}
			stats.RowsMatched++
			for oi, ci := range plan.projCols {
				appendValue(&outCols[oi], cols[ci], row)
			}
			produced++
			if q.Limit > 0 && produced >= int64(q.Limit) {
				stop = true
				break
			}
		}
		if stop {
			break
		}
	}

	// Finalize validity bitmaps: an all-valid column gets a nil bitmap.
	for i := range outCols {
		n := outCols[i].Len()
		valid := outCols[i].Valid
		if valid == nil {
			continue
		}
		if valid.AllValid(n) {
			outCols[i].Valid = nil
		}
	}
	out.Columns = outCols
	if len(outCols) > 0 {
		out.NumRows = outCols[0].Len()
	}
	stats.RowsReturned = int64(out.NumRows)
	return out, stats, nil
}

type queryPlan struct {
	outSchema  Schema
	projCols   []int
	filterCols []int
	neededCols []int
	filters    []compiledFilter
	offset     int
	limit      int
}

type compiledFilter struct {
	col int
	op  Op
	val Value
}

func (r *Reader) plan(q Query) (*queryPlan, error) {
	sch := r.meta.schema
	p := &queryPlan{offset: q.Offset, limit: q.Limit}
	if len(q.Columns) == 0 {
		for i := range sch.Fields {
			p.projCols = append(p.projCols, i)
		}
	} else {
		seen := make(map[int]struct{}, len(q.Columns))
		for _, name := range q.Columns {
			ci := sch.IndexOf(name)
			if ci < 0 {
				return nil, wrapf(ErrQuery, "unknown projection column %q", name)
			}
			if _, dup := seen[ci]; dup {
				return nil, wrapf(ErrQuery, "duplicate projection column %q", name)
			}
			seen[ci] = struct{}{}
			p.projCols = append(p.projCols, ci)
		}
	}
	p.outSchema.Fields = make([]Field, 0, len(p.projCols))
	for _, ci := range p.projCols {
		p.outSchema.Fields = append(p.outSchema.Fields, sch.Fields[ci])
	}
	if q.Offset < 0 {
		return nil, wrapf(ErrQuery, "negative offset %d", q.Offset)
	}
	if q.Limit < 0 {
		return nil, wrapf(ErrQuery, "negative limit %d", q.Limit)
	}
	for _, f := range q.Filters {
		ci := sch.IndexOf(f.Column)
		if ci < 0 {
			return nil, wrapf(ErrQuery, "unknown filter column %q", f.Column)
		}
		if err := validatePredicate(f, sch.Fields[ci]); err != nil {
			return nil, err
		}
		p.filters = append(p.filters, compiledFilter{col: ci, op: f.Op, val: f.Value})
	}
	seen := make(map[int]struct{})
	for _, ci := range p.projCols {
		if _, ok := seen[ci]; !ok {
			seen[ci] = struct{}{}
			p.neededCols = append(p.neededCols, ci)
		}
	}
	seen2 := make(map[int]struct{}, len(p.filters))
	for _, f := range p.filters {
		if _, ok := seen2[f.col]; ok {
			continue
		}
		seen2[f.col] = struct{}{}
		if _, ok := seen[f.col]; !ok {
			seen[f.col] = struct{}{}
			p.neededCols = append(p.neededCols, f.col)
		}
	}
	// Filter columns are always needed; record them for stats.
	for _, f := range p.filters {
		p.filterCols = appendOnce(p.filterCols, f.col)
	}
	return p, nil
}

func appendOnce(s []int, v int) []int {
	for _, x := range s {
		if x == v {
			return s
		}
	}
	return append(s, v)
}

func validatePredicate(f Predicate, field Field) error {
	switch f.Op {
	case OpIsNull, OpNotNull:
		return nil
	case OpEq, OpNe, OpLt, OpLe, OpGt, OpGe, OpPrefix:
	default:
		return wrapf(ErrQuery, "unknown operator %d", uint8(f.Op))
	}
	if f.Op == OpPrefix && field.Type != TypeString {
		return wrapf(ErrQuery, "prefix predicate on non-string column %q", field.Name)
	}
	if f.Value.Type != field.Type {
		return wrapf(ErrQuery, "predicate value type %s does not match column %q type %s", f.Value.Type, field.Name, field.Type)
	}
	return nil
}

// groupMayMatch returns false only when the group's zone maps prove that no
// row can satisfy every predicate.
func (r *Reader) groupMayMatch(g *rowGroupMeta, p *queryPlan) bool {
	for _, f := range p.filters {
		c := &g.chunks[f.col]
		nullCount := c.rows - c.validCount
		if !zoneMayMatch(c.zone, c.rows, nullCount, f.op, f.val, c.typ) {
			return false
		}
	}
	return true
}

func zoneMayMatch(z zoneMap, rows, nullCount int, op Op, v Value, typ Type) bool {
	nonNull := rows - nullCount
	switch op {
	case OpIsNull:
		return nullCount > 0
	case OpNotNull:
		return nonNull > 0
	}
	if nonNull == 0 {
		return false // comparisons never match null rows
	}
	if z.Kind == zoneNone {
		// No usable bounds (empty or all-NaN chunk).  Must scan.
		return true
	}
	switch typ {
	case TypeInt64:
		lo, hi := z.IntMin, z.IntMax
		x := v.Int64
		switch op {
		case OpEq:
			return lo <= x && x <= hi
		case OpNe:
			return !(lo == x && hi == x)
		case OpLt:
			return lo < x
		case OpLe:
			return lo <= x
		case OpGt:
			return hi > x
		case OpGe:
			return hi >= x
		}
	case TypeFloat64:
		lo, hi := z.FloatMin, z.FloatMax
		x := v.Float64
		switch op {
		case OpEq:
			return lo <= x && x <= hi
		case OpNe:
			return !(lo == x && hi == x)
		case OpLt:
			return lo < x
		case OpLe:
			return lo <= x
		case OpGt:
			return hi > x
		case OpGe:
			return hi >= x
		}
	case TypeString:
		lo, hi := z.StrMin, z.StrMax
		x := v.Str
		switch op {
		case OpEq:
			if x < lo {
				return false
			}
			if !z.StrTruncated && x > hi {
				return false
			}
			return true
		case OpNe:
			if z.StrTruncated {
				return true
			}
			return !(lo == x && hi == x)
		case OpLt:
			return lo < x
		case OpLe:
			return lo <= x
		case OpGt:
			if z.StrTruncated {
				return true
			}
			return hi > x
		case OpGe:
			if z.StrTruncated {
				return true
			}
			return hi >= x
		case OpPrefix:
			if z.StrTruncated {
				// A truncated upper bound is not a hard bound.
				if strings.HasPrefix(x, lo) && len(x) > len(lo) {
					return true
				}
				return true
			}
			if hi < x {
				return false
			}
			// All values >= lo.  If lo already sorts after x and does not
			// start with x, no value can start with x either.
			if len(lo) > len(x) && lo > x && !strings.HasPrefix(lo, x) {
				return false
			}
			return true
		}
	case TypeBool:
		switch op {
		case OpEq:
			if v.Bool {
				return z.BoolHasTrue
			}
			return z.BoolHasFalse
		case OpNe:
			if v.Bool {
				return z.BoolHasFalse
			}
			return z.BoolHasTrue
		}
	}
	return true
}

func (p *queryPlan) matches(cols map[int]*Column, row int) bool {
	for _, f := range p.filters {
		col := cols[f.col]
		if !rowMatches(col, row, f.op, f.val) {
			return false
		}
	}
	return true
}

func rowMatches(col *Column, row int, op Op, v Value) bool {
	isNull := col.Len() <= row || !col.IsValid(row)
	switch op {
	case OpIsNull:
		return isNull
	case OpNotNull:
		return !isNull
	}
	if isNull {
		return false
	}
	switch col.Type {
	case TypeInt64:
		a := col.Int64s[row]
		b := v.Int64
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
	case TypeFloat64:
		a := col.Float64s[row]
		b := v.Float64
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
	case TypeString:
		a := col.Strings[row]
		b := v.Str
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
			return strings.HasPrefix(a, b)
		}
	case TypeBool:
		a := col.Bools[row]
		b := v.Bool
		switch op {
		case OpEq:
			return a == b
		case OpNe:
			return a != b
		}
	}
	return false
}

func newOutputColumn(t Type) Column {
	c := Column{Type: t}
	switch t {
	case TypeInt64:
		c.Int64s = make([]int64, 0, 0)
	case TypeFloat64:
		c.Float64s = make([]float64, 0, 0)
	case TypeString:
		c.Strings = make([]string, 0, 0)
	case TypeBool:
		c.Bools = make([]bool, 0, 0)
	}
	c.Valid = NewBitmap(0)
	return c
}

func appendValue(out *Column, src *Column, row int) {
	n := out.Len()
	switch out.Type {
	case TypeInt64:
		out.Int64s = append(out.Int64s, src.Int64s[row])
	case TypeFloat64:
		out.Float64s = append(out.Float64s, src.Float64s[row])
	case TypeString:
		out.Strings = append(out.Strings, src.Strings[row])
	case TypeBool:
		out.Bools = append(out.Bools, src.Bools[row])
	}
	if src.IsValid(row) {
		out.Valid.Set(n)
	}
}
