package hpack

// HeaderField is one decoded name/value pair. Persisted snapshots must be
// treated as read-only by callers; decode works on copies.
type HeaderField struct {
	Name  string
	Value string
}

// string primitives ---------------------------------------------------------

// decodeInt decodes an HPACK integer with an n-bit prefix from buf starting at
// offset 0, consuming the prefix bit value already masked into the first byte.
// It returns the value and the number of bytes consumed.
//
// Limits: continuation octets are capped by maxIntOctets and the final value by
// maxValue. Both are enforced before any arithmetic can wrap.
func decodeInt(b []byte, prefixBits uint, maxIntOctets int, maxValue uint64, limitOffset int) (uint64, int, *ProtocolError) {
	if len(b) == 0 || prefixBits == 0 || prefixBits > 8 {
		return 0, 0, errorAt(KindTruncated, limitOffset, "missing integer prefix")
	}
	mask := (uint64(1) << prefixBits) - 1
	v := uint64(b[0]) & mask
	if v < mask {
		return v, 1, nil
	}
	var shift uint
	for i := 1; i <= maxIntOctets; i++ {
		if i >= len(b) {
			return 0, 0, errorAt(KindTruncated, limitOffset+i, "integer continuation truncated")
		}
		octet := b[i]
		part := uint64(octet & 0x7f)
		if shift >= 64 || (part<<shift)>>shift != part {
			return 0, 0, errorAt(KindIntegerOverflow, limitOffset+i, "integer value overflows 64 bits")
		}
		// Detect addition overflow without wrapping.
		if v > maxValue || part<<shift > maxValue-v {
			return 0, 0, errorAt(KindIntegerOverflow, limitOffset+i, "integer exceeds implementation limit")
		}
		v += part << shift
		if octet&0x80 == 0 {
			return v, i + 1, nil
		}
		shift += 7
	}
	return 0, 0, errorAt(KindIntegerTooLong, limitOffset+maxIntOctets, "integer has more than %d continuation octets", maxIntOctets)
}

// encodeInt appends an HPACK integer with an n-bit prefix, preserving the top
// (8-n) bits of the first byte as flags.
func encodeInt(dst []byte, flags byte, prefixBits uint, v uint64) []byte {
	mask := byte((1 << prefixBits) - 1)
	if v < uint64(mask) {
		return append(dst, flags|byte(v))
	}
	dst = append(dst, flags|mask)
	v -= uint64(mask)
	for v >= 128 {
		dst = append(dst, byte(v)&0x7f|0x80)
		v >>= 7
	}
	return append(dst, byte(v))
}
