package hpack

// dynTable is the dynamic header index table (RFC 7541 Section 2.3.2).
//
// It is a ring buffer with newest entry at head. Capacity is derived from the
// maximum allowed size and the mandatory 32-byte per-entry overhead, so the
// number of entries and the amount of memory are hard bounded by the configured
// maximum table size. Insertion is O(1); eviction is O(1).
type dynTable struct {
	maxSize    uint32 // current maximum, may be lowered by size updates
	maxAllowed uint32
	size       uint32
	entries    []HeaderField
	head       int
	n          int
}

func entrySize(name, value string) uint32 {
	return uint32(len(name)) + uint32(len(value)) + 32
}

func newDynTable(maxAllowed uint32) dynTable {
	// Each entry occupies at least 32 octets, so maxAllowed/32 is already an
	// upper bound on the entry count; +2 is defensive headroom.
	capN := int(maxAllowed)/32 + 2
	if capN < 2 {
		capN = 2
	}
	// Guard against absurd configuration values.
	const hardCapEntries = 1 << 20
	if capN > hardCapEntries {
		capN = hardCapEntries
	}
	return dynTable{maxSize: maxAllowed, maxAllowed: maxAllowed, entries: make([]HeaderField, capN)}
}

func (t *dynTable) len() int { return t.n }

func (t *dynTable) at(i int) HeaderField {
	sz := len(t.entries)
	return t.entries[(t.head-i%sz+sz)%sz]
}

func (t *dynTable) clear() {
	for i := 0; i < t.n; i++ {
		t.entries[(t.head-i+len(t.entries))%len(t.entries)] = HeaderField{}
	}
	t.n, t.size = 0, 0
}

func (t *dynTable) evictOldest() {
	if t.n == 0 {
		return
	}
	oldest := (t.head - (t.n - 1) + len(t.entries)) % len(t.entries)
	f := t.entries[oldest]
	t.size -= entrySize(f.Name, f.Value)
	t.entries[oldest] = HeaderField{}
	t.n--
}

func (t *dynTable) setMaxSize(max uint32) {
	t.maxSize = max
	for t.n > 0 && t.size > t.maxSize {
		t.evictOldest()
	}
}

func (t *dynTable) add(f HeaderField) {
	sz := entrySize(f.Name, f.Value)
	if sz > t.maxSize {
		// RFC 7541 Section 4.4: an oversized entry empties the table.
		t.clear()
		return
	}
	for t.n > 0 && t.size+sz > t.maxSize {
		t.evictOldest()
	}
	if t.n == len(t.entries) {
		// Unreachable given the capacity bound, but evict rather than get stuck.
		t.evictOldest()
	}
	t.head = (t.head + 1) % len(t.entries)
	t.entries[t.head] = f
	t.n++
	t.size += sz
}

// sizeOf returns the current dynamic table size in octets.
func (t *dynTable) sizeOf() uint32 { return t.size }
