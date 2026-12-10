package hpack

// Decoder decompresses a header block against a dynamic table that evolves in
// lockstep with the encoder on the peer. A Decoder is not safe for concurrent
// use; each direction of each connection needs its own Decoder.
//
// Every decoding limit is explicit and enforced before allocation, so hostile
// input can neither panic nor grow memory beyond the configured bounds:
//
//   - MaxTableSize: maximum dynamic table size the peer may request.
//   - MaxBlockBytes: maximum encoded header block length accepted.
//   - MaxListBytes: budget for the decoded header list (name+value octets).
//   - MaxFields: maximum number of header fields per block.
//   - MaxStringBytes: maximum length of a single name or value.
//   - MaxTableUpdates: maximum size-update instructions per block.
type Decoder struct {
	table     dynTable
	maxBlock  int
	maxList   int
	maxFields int
	maxString int
	closed    bool
}

func NewDecoder(maxTableSize uint32, maxBlockBytes, maxListBytes, maxFields, maxStringBytes int) *Decoder {
	if maxBlockBytes <= 0 {
		maxBlockBytes = 64 << 10
	}
	if maxListBytes <= 0 {
		maxListBytes = 1 << 20
	}
	if maxFields <= 0 {
		maxFields = 4096
	}
	if maxStringBytes <= 0 {
		maxStringBytes = maxListBytes
	}
	return &Decoder{
		table:     newDynTable(maxTableSize),
		maxBlock:  maxBlockBytes,
		maxList:   maxListBytes,
		maxFields: maxFields,
		maxString: maxStringBytes,
	}
}

// Close makes all subsequent decodes fail with ErrClosed.
func (d *Decoder) Close() { d.closed = true }

// TableSize returns the current dynamic table size.
func (d *Decoder) TableSize() uint32 { return d.table.maxSize }

// TableEntries returns how many entries the dynamic table holds.
func (d *Decoder) TableEntries() int { return d.table.n }

// decodeString reads a string literal with its 7-bit length prefix, honouring
// the optional Huffman flag, and enforces length limits before decoding.
func (d *Decoder) decodeString(b []byte, off int) (string, int, *ProtocolError) {
	if off >= len(b) {
		return "", 0, errorAt(KindTruncated, off, "missing string length")
	}
	huff := b[off]&0x80 != 0
	n, used, perr := decodeInt(b[off:], 7, 3, uint64(d.maxString), off)
	if perr != nil {
		return "", 0, perr
	}
	off += used
	nlen := int(n)
	if nlen > d.maxString {
		return "", 0, errorAt(KindStringTooLong, off, "string length %d exceeds limit %d", nlen, d.maxString)
	}
	if off+nlen > len(b) {
		return "", 0, errorAt(KindTruncated, off, "string data truncated")
	}
	raw := b[off : off+nlen]
	if !huff {
		return string(raw), nlen + used, nil
	}
	out, perr := huffDecode(raw, d.maxString, off)
	if perr != nil {
		return "", 0, perr
	}
	return string(out), nlen + used, nil
}

// lookup resolves an index in the combined static/dynamic address space.
func (d *Decoder) lookup(idx uint64, off int) (HeaderField, *ProtocolError) {
	const staticLen = uint64(len(staticTable))
	if idx == 0 {
		return HeaderField{}, errorAt(KindInvalidIndex, off, "index 0 is not valid")
	}
	if idx <= staticLen {
		return staticTable[idx-1], nil
	}
	di := idx - staticLen - 1
	if di >= uint64(d.table.n) {
		return HeaderField{}, errorAt(KindInvalidIndex, off, "index %d out of range (static=%d dynamic=%d)", idx, staticLen, d.table.n)
	}
	return d.table.at(int(di)), nil
}

// Decode decompresses a complete header block (or a fragment followed by more
// fragments joined by the caller into one block).
//
// Every representation is validated; on any fault the returned error is a
// *ProtocolError. The decoder never panics and never allocates beyond the
// configured budgets.
func (d *Decoder) Decode(buf []byte) ([]HeaderField, error) {
	if d == nil {
		return nil, ErrNilDecoder
	}
	if d.closed {
		return nil, &ProtocolError{Kind: KindClosed}
	}
	if len(buf) > d.maxBlock {
		return nil, errorAt(KindBlockTooLarge, 0, "block length %d exceeds limit %d", len(buf), d.maxBlock)
	}

	var out []HeaderField
	var listBytes int
	var updates uint
	seenField := false

	off := 0
	for off < len(buf) {
		if len(out) >= d.maxFields {
			return nil, errorAt(KindTooManyFields, off, "header list exceeds %d fields", d.maxFields)
		}
		first := buf[off]
		switch {
		case first&0x80 != 0: // 6.1 indexed header field
			idx, used, perr := decodeInt(buf[off:], 7, 4, uint64(1)<<40, off)
			if perr != nil {
				return nil, perr
			}
			hf, perr := d.lookup(idx, off)
			if perr != nil {
				return nil, perr
			}
			if listBytes += len(hf.Name) + len(hf.Value); listBytes > d.maxList {
				return nil, errorAt(KindHeaderListTooLarge, off, "%d bytes", listBytes)
			}
			out = append(out, hf)
			off += used
			seenField = true

		case first&0xc0 == 0x40: // 6.2.1 literal with incremental indexing
			name, value, used, perr := d.decodeNameValue(buf, off, 6)
			if perr != nil {
				return nil, perr
			}
			if listBytes += len(name) + len(value); listBytes > d.maxList {
				return nil, errorAt(KindHeaderListTooLarge, off, "%d bytes", listBytes)
			}
			out = append(out, HeaderField{Name: name, Value: value})
			d.table.add(HeaderField{Name: name, Value: value})
			off += used
			seenField = true

		case first&0xf0 == 0x00: // 6.2.2 literal without indexing
			name, value, used, perr := d.decodeNameValue(buf, off, 4)
			if perr != nil {
				return nil, perr
			}
			if listBytes += len(name) + len(value); listBytes > d.maxList {
				return nil, errorAt(KindHeaderListTooLarge, off, "%d bytes", listBytes)
			}
			out = append(out, HeaderField{Name: name, Value: value})
			off += used
			seenField = true

		case first&0xf0 == 0x10: // 6.2.3 literal never indexed
			name, value, used, perr := d.decodeNameValue(buf, off, 4)
			if perr != nil {
				return nil, perr
			}
			if listBytes += len(name) + len(value); listBytes > d.maxList {
				return nil, errorAt(KindHeaderListTooLarge, off, "%d bytes", listBytes)
			}
			out = append(out, HeaderField{Name: name, Value: value})
			off += used
			seenField = true

		case first&0xe0 == 0x20: // 6.3 dynamic table size update
			if seenField {
				return nil, errorAt(KindTableUpdateMisplaced, off, "size update after a header field")
			}
			updates++
			if updates > 2 {
				return nil, errorAt(KindTableUpdateTooLarge, off, "more than two size updates in one block")
			}
			newSize, used, perr := decodeInt(buf[off:], 5, 3, uint64(1)<<30, off)
			if perr != nil {
				return nil, perr
			}
			if newSize > uint64(d.table.maxAllowed) {
				return nil, errorAt(KindTableUpdateTooLarge, off, "size %d exceeds allowed %d", newSize, d.table.maxAllowed)
			}
			d.table.setMaxSize(uint32(newSize))
			off += used

		default:
			return nil, errorAt(KindInvalidRepresentation, off, "opcode 0x%02x", first)
		}
	}
	return out, nil
}

// decodeNameValue handles the three literal representations. prefixBits
// selects the integer prefix width used for the name index.
func (d *Decoder) decodeNameValue(b []byte, off int, prefixBits uint) (name, value string, used int, perr *ProtocolError) {
	start := off
	idx, n, perr := decodeInt(b[off:], prefixBits, 4, uint64(1)<<40, off)
	if perr != nil {
		return "", "", 0, perr
	}
	off += n
	if idx == 0 {
		var perr0 *ProtocolError
		var nameBytes int
		name, nameBytes, perr0 = d.decodeString(b, off)
		if perr0 != nil {
			return "", "", 0, perr0
		}
		off += nameBytes
	} else {
		hf, perr2 := d.lookup(idx, start)
		if perr2 != nil {
			return "", "", 0, perr2
		}
		name = hf.Name
	}
	value, n, perr = d.decodeString(b, off)
	if perr != nil {
		return "", "", 0, perr
	}
	off += n
	return name, value, off - start, nil
}

// Stats exposes bounded sizes for tests.
func (d *Decoder) Stats() (entries int, octets uint32) {
	return d.table.n, d.table.size
}
