# gsb2

## auditlog

A local columnar binary format for very large audit-log tables, written in
pure Go (standard library only).

* Schema is a mix of `int64`, `float64`, `string` and `bool` columns, any of
  which may be nullable.
* Rows are packed into row groups (one column chunk per column per group).
  Chunks are dictionary / delta / bitmap encoded and DEFLATE compressed when
  that helps; a CRC32 protects every chunk and the footer.
* The footer stores per-chunk zone maps, so a query on a few columns with a
  range predicate reads only the row groups and chunks it needs.
* Reading validates the magic, header CRC, trailer, footer CRC and footer
  geometry at `Open`; forged counts, offsets, sizes and indices are rejected
  with a sentinel error (`errors.Is`) before any large allocation, so a
  truncated or hostile file never panics, loops forever or exhausts memory.
* Readers are safe for concurrent use (any number of goroutines may query one
  `*Reader`); each goroutine pays no locking cost beyond a shared read lock.

## Quick start

```go
sch := auditlog.Schema{Fields: []auditlog.Field{
    {Name: "ts", Type: auditlog.TypeInt64},
    {Name: "level", Type: auditlog.TypeString},
    {Name: "latency", Type: auditlog.TypeFloat64},
    {Name: "ok", Type: auditlog.TypeBool},
}}

w, err := auditlog.CreateWriter("audit.alog", sch, auditlog.Config{})
// ... WriteBatch(...) one or more times ...
err = w.Close()

r, err := auditlog.Open("audit.alog")
tbl, stats, err := r.Query(auditlog.Query{
    Columns: []string{"level", "latency"},
    Filters: []auditlog.Predicate{
        {Column: "ts", Op: auditlog.OpGe, Value: auditlog.IntValue(1700000000)},
    },
})
r.Close()
```

`stats.BytesRead` reports how many bytes the query actually touched; use
`reader.BytesRead()` deltas for the same information.
