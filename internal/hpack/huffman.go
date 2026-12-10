package hpack

import "sync"

// Static Huffman coding, RFC 7541 Section 5.2 and Appendix B.
//
// Decoding is deliberately strict: EOS inside the literal, padding longer than
// 7 bits, and padding that is not an EOS prefix are all rejected.

type huffNode struct {
	child  [2]int32
	symbol int16 // -1 for internal nodes
}

var (
	huffTree     []huffNode
	huffTreeOnce sync.Once
	huffTreeErr  *ProtocolError
)

// ensureHuffTree builds the decoding tree exactly once, safe for concurrent
// decoders on different connections.
func ensureHuffTree() *ProtocolError {
	huffTreeOnce.Do(func() {
		huffTreeErr = buildHuffTree()
	})
	return huffTreeErr
}

func buildHuffTree() *ProtocolError {
	tree := make([]huffNode, 1, 512)
	tree[0] = huffNode{child: [2]int32{-1, -1}, symbol: -1}
	for sym := 0; sym < 257; sym++ {
		code := huffmanCodes[sym]
		n := int(huffmanCodeLens[sym])
		if n <= 0 || n > 30 {
			return errorAt(KindInternal, 0, "bad code length %d for symbol %d", n, sym)
		}
		cur := int32(0)
		for i := n - 1; i >= 0; i-- {
			if tree[cur].symbol >= 0 {
				return errorAt(KindInternal, 0, "huffman code for symbol %d extends a leaf", sym)
			}
			bit := (code >> uint(i)) & 1
			next := tree[cur].child[bit]
			if next < 0 {
				if len(tree) >= 1<<20 {
					return errorAt(KindInternal, 0, "huffman tree exceeds node budget")
				}
				next = int32(len(tree))
				tree = append(tree, huffNode{child: [2]int32{-1, -1}, symbol: -1})
				tree[cur].child[bit] = next
			}
			cur = next
			if i == 0 {
				if tree[cur].symbol >= 0 || tree[cur].child[0] >= 0 || tree[cur].child[1] >= 0 {
					return errorAt(KindInternal, 0, "huffman code for symbol %d collides", sym)
				}
				tree[cur].symbol = int16(sym)
			}
		}
	}
	huffTree = tree
	return nil
}

// huffDecode expands Huffman-encoded bytes, refusing to produce more than
// maxOut symbols. Every failure is a *ProtocolError; nothing is fatal.
func huffDecode(in []byte, maxOut int, baseOffset int) ([]byte, *ProtocolError) {
	if err := ensureHuffTree(); err != nil {
		return nil, err
	}
	if len(in) == 0 {
		return []byte{}, nil
	}
	// The minimum code length is 5 bits, so 8 bits of input can never expand to
	// more than 2 symbols. Extra room beyond that is unnecessary.
	out := make([]byte, 0, len(in)*2+2)

	cur := int32(0)
	var pendCount int // bits consumed since the last complete symbol
	pendOnes := true
	for i, octet := range in {
		for bitpos := 7; bitpos >= 0; bitpos-- {
			bit := (octet >> uint(bitpos)) & 1
			pendCount++
			if bit == 0 {
				pendOnes = false
			}
			next := huffTree[cur].child[bit]
			if next < 0 {
				return nil, errorAt(KindHuffmanInvalid, baseOffset+i, "no transition for bit %d", bit)
			}
			cur = next
			if sym := huffTree[cur].symbol; sym >= 0 {
				if sym == 256 {
					return nil, errorAt(KindHuffmanEOS, baseOffset+i, "EOS symbol in string literal")
				}
				if len(out) >= maxOut {
					return nil, errorAt(KindStringTooLong, baseOffset+i, "huffman output exceeds %d bytes", maxOut)
				}
				out = append(out, byte(sym))
				cur = 0
				pendCount = 0
				pendOnes = true
			}
		}
	}
	if pendCount > 7 {
		return nil, errorAt(KindHuffmanInvalid, baseOffset+len(in), "padding of %d bits exceeds 7", pendCount)
	}
	if pendCount > 0 && !pendOnes {
		return nil, errorAt(KindHuffmanInvalid, baseOffset+len(in), "padding is not an EOS prefix")
	}
	if pendCount > 0 {
		// All ones for <=7 bits is exactly an EOS prefix, so this is valid
		// padding. Nothing else to check.
	}
	return out, nil
}

// HuffDecode is the exported strict decoder (used by tests and tooling).
func HuffDecode(in []byte, maxOut int) ([]byte, error) {
	out, perr := huffDecode(in, maxOut, 0)
	if perr != nil {
		return nil, perr
	}
	return out, nil
}

// HuffEncode encodes a symbol string using the static table. Padding uses the
// most significant bits of EOS, i.e. ones up to the next octet boundary.
func HuffEncode(in []byte) []byte {
	var out []byte
	var acc uint64
	var accBits uint
	for _, sym := range in {
		code := huffmanCodes[sym]
		n := uint(huffmanCodeLens[sym])
		acc = acc<<n | uint64(code)
		accBits += n
		for accBits >= 8 {
			accBits -= 8
			out = append(out, byte(acc>>accBits))
			acc &= (uint64(1) << accBits) - 1
		}
	}
	if accBits > 0 {
		pad := 8 - accBits
		out = append(out, byte(acc<<pad|(uint64(1)<<pad-1)))
	}
	return out
}
