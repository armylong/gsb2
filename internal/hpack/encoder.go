package hpack

// Encoder compresses header lists, maintaining a dynamic table whose evolution
// mirrors the peer's decoder exactly. Like Decoder, an Encoder belongs to one
// direction of one connection and is not safe for concurrent use.
type Encoder struct {
	table         dynTable
	huffman       bool
	sensitive     bool
	sensitivePfx  []string
	maxListBytes  int
	maxBlockBytes int
	pending       *sizeUpdate // update to emit at the start of the next block
	closed        bool
}

type sizeUpdate struct {
	smallest uint32
	final    uint32
}

const (
	modeIncremental byte = iota + 1
	modeWithout
	modeNever
)

// NewEncoder creates an encoder with a dynamic table bounded by maxTableSize.
// If huffman is true, string literals are Huffman encoded when shorter.
func NewEncoder(maxTableSize uint32, huffman, sensitive bool) *Encoder {
	return &Encoder{
		table:         newDynTable(maxTableSize),
		huffman:       huffman,
		sensitive:     sensitive,
		maxListBytes:  1 << 20,
		maxBlockBytes: 64 << 10,
	}
}

// SetLimits sets decoder-side-output limits the encoder will never exceed.
func (e *Encoder) SetLimits(maxBlockBytes, maxListBytes int) {
	if maxBlockBytes > 0 {
		e.maxBlockBytes = maxBlockBytes
	}
	if maxListBytes > 0 {
		e.maxListBytes = maxListBytes
	}
}

// SetSensitivePrefixes marks field names to be emitted as never-indexed.
func (e *Encoder) SetSensitivePrefixes(prefixes ...string) {
	e.sensitivePfx = append([]string(nil), prefixes...)
}

func (e *Encoder) Close() { e.closed = true }

// SetTableSize requests a dynamic table size update at the start of the next
// block. Repeated requests coalesce to the "smallest then final" pair required
// by RFC 7541 Section 4.2.
func (e *Encoder) SetTableSize(size uint32) {
	if size > e.table.maxAllowed {
		size = e.table.maxAllowed
	}
	if e.pending == nil {
		e.pending = &sizeUpdate{smallest: size, final: size}
		return
	}
	if size < e.pending.smallest {
		e.pending.smallest = size
	}
	e.pending.final = size
}

// encodeString writes a string literal, choosing Huffman only when it saves
// bytes; a valid decoder accepts either form.
func (e *Encoder) encodeString(dst []byte, s string) []byte {
	if e.huffman && len(s) > 0 {
		if h := HuffEncode([]byte(s)); len(h) < len(s) {
			dst = encodeInt(dst, 0x80, 7, uint64(len(h)))
			return append(dst, h...)
		}
	}
	dst = encodeInt(dst, 0, 7, uint64(len(s)))
	return append(dst, s...)
}

// findStatic returns the first exact match and the first name-only match.
func findStatic(name, value string) (full, nameOnly uint64) {
	for i := range staticTable {
		if staticTable[i].Name != name {
			continue
		}
		if staticTable[i].Value == value {
			return uint64(i + 1), uint64(i + 1)
		}
		if nameOnly == 0 {
			nameOnly = uint64(i + 1)
		}
	}
	return 0, nameOnly
}

// findDynamic searches the dynamic table for an exact match and a name-only
// match, returning indexes in the combined address space (0 = not found).
func (e *Encoder) findDynamic(name, value string) (full, nameOnly uint64) {
	const base = uint64(len(staticTable))
	for i := 0; i < e.table.n; i++ {
		f := e.table.at(i)
		if f.Name != name {
			continue
		}
		if f.Value == value && full == 0 {
			full = base + 1 + uint64(i)
		}
		if nameOnly == 0 {
			nameOnly = base + 1 + uint64(i)
		}
	}
	return full, nameOnly
}

// encodeField emits one header field representation.
func (e *Encoder) encodeField(dst []byte, f HeaderField, mode byte) []byte {
	statFull, statName := findStatic(f.Name, f.Value)
	dynFull, dynName := e.findDynamic(f.Name, f.Value)

	// An exact match lets us use the compact indexed representation regardless
	// of the caller's policy, except for never-indexed sensitive fields.
	if mode != modeNever {
		if statFull > 0 {
			return encodeInt(dst, 0x80, 7, statFull)
		}
		if dynFull > 0 {
			return encodeInt(dst, 0x80, 7, dynFull)
		}
	}

	var nameIdx uint64
	if statName > 0 {
		nameIdx = statName
	} else {
		nameIdx = dynName
	}

	var flags byte
	var prefix uint
	switch mode {
	case modeIncremental:
		flags, prefix = 0x40, 6
	case modeNever:
		flags, prefix = 0x10, 4
	default:
		flags, prefix = 0x00, 4
	}
	dst = encodeInt(dst, flags, prefix, nameIdx)
	if nameIdx == 0 {
		dst = e.encodeString(dst, f.Name)
	}
	dst = e.encodeString(dst, f.Value)
	if mode == modeIncremental {
		e.table.add(f)
	}
	return dst
}

// Encode compresses a header list.
func (e *Encoder) Encode(fields []HeaderField) ([]byte, error) {
	if e == nil {
		return nil, ErrNilDecoder
	}
	if e.closed {
		return nil, &ProtocolError{Kind: KindClosed}
	}

	var out []byte
	if e.pending != nil {
		if e.pending.smallest < e.pending.final {
			out = encodeInt(out, 0x20, 5, uint64(e.pending.smallest))
		}
		out = encodeInt(out, 0x20, 5, uint64(e.pending.final))
		e.table.setMaxSize(e.pending.final)
		e.pending = nil
	}

	var total int
	for _, f := range fields {
		if len(f.Name) == 0 {
			return nil, errorAt(KindInvalidField, 0, "empty header name")
		}
		if len(f.Name)+len(f.Value) > e.maxListBytes {
			return nil, errorAt(KindStringTooLong, 0, "header field exceeds budget")
		}
		total += len(f.Name) + len(f.Value)
		if total > e.maxListBytes {
			return nil, errorAt(KindHeaderListTooLarge, 0, "header list exceeds %d bytes", e.maxListBytes)
		}
		mode := modeWithout
		switch {
		case e.isSensitive(f.Name):
			mode = modeNever
		case e.shouldIndex(f):
			mode = modeIncremental
		}
		out = e.encodeField(out, f, mode)
		if len(out) > e.maxBlockBytes {
			return nil, errorAt(KindBlockTooLarge, 0, "encoded block exceeds %d bytes", e.maxBlockBytes)
		}
	}
	return out, nil
}

// shouldIndex keeps the dynamic table bounded: only small, non-sensitive
// fields are candidates for indexing.
func (e *Encoder) shouldIndex(f HeaderField) bool {
	if e.sensitive {
		return false
	}
	if len(f.Value) > 64 {
		return false
	}
	return entrySize(f.Name, f.Value) <= e.table.maxSize/2
}

func (e *Encoder) isSensitive(name string) bool {
	for _, p := range e.sensitivePfx {
		if len(name) >= len(p) && name[:len(p)] == p {
			return true
		}
	}
	return false
}

// StaticTableLen exposes the static table size.
func StaticTableLen() int { return len(staticTable) }

// SetMaxAllowed raises or lowers the maximum dynamic table size the encoder is
// permitted to signal, as instructed by the peer's SETTINGS_HEADER_TABLE_SIZE.
func (e *Encoder) SetMaxAllowed(max uint32) {
	if max > 1<<24 {
		max = 1 << 24
	}
	e.table.maxAllowed = max
	if e.table.maxSize > max {
		e.table.setMaxSize(max)
	}
}

// TableSize returns the encoder's current dynamic table maximum.
func (e *Encoder) TableSize() uint32 { return e.table.maxSize }
