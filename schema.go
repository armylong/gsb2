// Package auditlog implements a compact, self-describing columnar binary file
// format aimed at large audit-log style tables.
//
// Design summary:
//
//	[file header magic]
//	[column chunks ...]          (independently compressed, checksummed)
//	[footer: schema + row-group/column-chunk metadata + zone maps]
//	[footer length][footer crc32][trailer magic]
//
// Each row group contains one chunk per column.  The footer keeps enough
// metadata (offsets, encoded sizes, null counts and zone maps) to skip row
// groups that cannot match a query without touching their bytes.
//
// Every value read from disk is bounds checked before it is used to allocate
// memory, so malformed files are reported as errors instead of panics,
// runaway loops or unbounded allocations.
package auditlog

import "fmt"

// Type identifies the logical type of a column.
type Type uint8

const (
	InvalidType Type = iota
	TypeInt64
	TypeFloat64
	TypeString
	TypeBool
)

func (t Type) String() string {
	switch t {
	case TypeInt64:
		return "int64"
	case TypeFloat64:
		return "float64"
	case TypeString:
		return "string"
	case TypeBool:
		return "bool"
	default:
		return fmt.Sprintf("type(%d)", uint8(t))
	}
}

func (t Type) valid() bool {
	return t >= TypeInt64 && t <= TypeBool
}

// Field describes one column.
type Field struct {
	Name     string
	Type     Type
	Nullable bool
}

// Schema is the ordered list of columns in a table.
type Schema struct {
	Fields []Field
}

// Validate checks that the schema is usable.
func (s Schema) Validate() error {
	if len(s.Fields) == 0 {
		return fmt.Errorf("%w: schema has no fields", ErrInvalidSchema)
	}
	if len(s.Fields) > MaxFieldsLimit {
		return fmt.Errorf("%w: schema has %d fields (limit %d)", ErrInvalidSchema, len(s.Fields), MaxFieldsLimit)
	}
	seen := make(map[string]struct{}, len(s.Fields))
	for i, f := range s.Fields {
		if f.Name == "" {
			return fmt.Errorf("%w: field %d has empty name", ErrInvalidSchema, i)
		}
		if len(f.Name) > MaxNameBytes {
			return fmt.Errorf("%w: field %d name is %d bytes (limit %d)", ErrInvalidSchema, i, len(f.Name), MaxNameBytes)
		}
		if !f.Type.valid() {
			return fmt.Errorf("%w: field %q has invalid type %d", ErrInvalidSchema, f.Name, uint8(f.Type))
		}
		if _, ok := seen[f.Name]; ok {
			return fmt.Errorf("%w: duplicate field %q", ErrInvalidSchema, f.Name)
		}
		seen[f.Name] = struct{}{}
	}
	return nil
}

// IndexOf returns the column index for name, or -1.
func (s Schema) IndexOf(name string) int {
	for i := range s.Fields {
		if s.Fields[i].Name == name {
			return i
		}
	}
	return -1
}

// Field returns the field with the given name.
func (s Schema) Field(name string) (Field, bool) {
	i := s.IndexOf(name)
	if i < 0 {
		return Field{}, false
	}
	return s.Fields[i], true
}

// Column holds values for one column.  Only the slice matching Type is used.
// Valid is a bitmap where a set bit means the value is present.  A nil Valid
// means every value is present.
type Column struct {
	Type     Type
	Int64s   []int64
	Float64s []float64
	Strings  []string
	Bools    []bool
	Valid    *Bitmap
}

// Int64Column builds an int64 column. valid may be nil for an all-valid column.
func Int64Column(vals []int64, valid *Bitmap) Column {
	return Column{Type: TypeInt64, Int64s: vals, Valid: valid}
}

// Float64Column builds a float64 column. valid may be nil for an all-valid column.
func Float64Column(vals []float64, valid *Bitmap) Column {
	return Column{Type: TypeFloat64, Float64s: vals, Valid: valid}
}

// StringColumn builds a string column. valid may be nil for an all-valid column.
func StringColumn(vals []string, valid *Bitmap) Column {
	return Column{Type: TypeString, Strings: vals, Valid: valid}
}

// BoolColumn builds a bool column. valid may be nil for an all-valid column.
func BoolColumn(vals []bool, valid *Bitmap) Column {
	return Column{Type: TypeBool, Bools: vals, Valid: valid}
}

// Len returns the number of values in c according to its type slice.
func (c *Column) Len() int {
	switch c.Type {
	case TypeInt64:
		return len(c.Int64s)
	case TypeFloat64:
		return len(c.Float64s)
	case TypeString:
		return len(c.Strings)
	case TypeBool:
		return len(c.Bools)
	default:
		return 0
	}
}

// IsValid reports whether row i is present.  Out-of-range rows are not valid.
func (c *Column) IsValid(i int) bool {
	if i < 0 || i >= c.Len() {
		return false
	}
	if c.Valid == nil {
		return true
	}
	return c.Valid.Get(i)
}

// IsNull reports whether row i is null.
func (c *Column) IsNull(i int) bool { return !c.IsValid(i) }

func (c *Column) valueCount() int { return c.Len() }

// NullCount returns the number of nulls declared by c.Valid.
func (c *Column) NullCount() int {
	n := c.Len()
	if c.Valid == nil {
		return 0
	}
	valid := c.Valid.CountValid(n)
	if valid > n {
		return 0
	}
	return n - valid
}

// Batch is a set of rows to append.  Columns must be in schema order and each
// column must contain exactly NumRows values.
type Batch struct {
	NumRows int
	Columns []Column
}

// Table is the result of a read.  Columns are in the order requested.
type Table struct {
	Schema  Schema
	NumRows int
	Columns []Column
}

// NumColumns returns the number of columns in the table.
func (t *Table) NumColumns() int { return len(t.Columns) }

// IndexOf returns the column index for name, or -1.
func (t *Table) IndexOf(name string) int { return t.Schema.IndexOf(name) }

// Column returns the column with the given name.
func (t *Table) Column(name string) (*Column, bool) {
	i := t.Schema.IndexOf(name)
	if i < 0 {
		return nil, false
	}
	return &t.Columns[i], true
}

// ColumnAt returns column i.
func (t *Table) ColumnAt(i int) (*Column, bool) {
	if i < 0 || i >= len(t.Columns) {
		return nil, false
	}
	return &t.Columns[i], true
}

// Value is a typed literal used by query predicates.
type Value struct {
	Type    Type
	Int64   int64
	Float64 float64
	Str     string
	Bool    bool
}

// IntValue returns an int64 literal.
func IntValue(v int64) Value { return Value{Type: TypeInt64, Int64: v} }

// FloatValue returns a float64 literal.
func FloatValue(v float64) Value { return Value{Type: TypeFloat64, Float64: v} }

// StringValue returns a string literal.
func StringValue(v string) Value { return Value{Type: TypeString, Str: v} }

// BoolValue returns a bool literal.
func BoolValue(v bool) Value { return Value{Type: TypeBool, Bool: v} }

// Op is a comparison operator.
type Op uint8

const (
	OpEq Op = iota + 1
	OpNe
	OpLt
	OpLe
	OpGt
	OpGe
	OpPrefix
	OpIsNull
	OpNotNull
)

func (o Op) String() string {
	switch o {
	case OpEq:
		return "eq"
	case OpNe:
		return "ne"
	case OpLt:
		return "lt"
	case OpLe:
		return "le"
	case OpGt:
		return "gt"
	case OpGe:
		return "ge"
	case OpPrefix:
		return "prefix"
	case OpIsNull:
		return "isnull"
	case OpNotNull:
		return "notnull"
	default:
		return fmt.Sprintf("op(%d)", uint8(o))
	}
}

// Predicate is a filter applied to one column.  Nulls never satisfy a
// comparison; use OpIsNull / OpNotNull to select nulls explicitly.
type Predicate struct {
	Column string
	Op     Op
	Value  Value
}

// Query describes a projection plus filter.
//
// Columns nil means "all columns".  Offset and Limit are applied to matching
// rows in row order.  Limit <= 0 means no limit.
type Query struct {
	Columns []string
	Filters []Predicate
	Offset  int
	Limit   int
}

// QueryStats reports the work performed by a query.  BytesRead counts bytes
// actually read from the underlying file, including the footer.
type QueryStats struct {
	BytesRead         int64
	RowGroupsTotal    int
	RowGroupsScanned  int
	RowGroupsSkipped  int
	RowsScanned       int64
	RowsMatched       int64
	ColumnsRead       int
	ChunksRead        int
	RowsReturned      int64
	ProjectionColumns int
	FilterColumns     int
}
