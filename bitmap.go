package auditlog

import "math/bits"

// Bitmap is a fixed-width bit set.  A nil *Bitmap on a Column means "all
// values are present"; a non-nil Bitmap marks exactly the rows whose bit is
// set as valid.
type Bitmap struct {
	words []uint64
	bits  int
}

// NewBitmap returns a bitmap with n bits, all clear (all null).
func NewBitmap(n int) *Bitmap {
	if n < 0 {
		n = 0
	}
	return &Bitmap{words: make([]uint64, (n+63)/64), bits: n}
}

// Len returns the number of bits in the bitmap.
func (b *Bitmap) Len() int {
	if b == nil {
		return 0
	}
	return b.bits
}

// Set makes bit i valid, growing the bitmap if needed.
func (b *Bitmap) Set(i int) {
	if i < 0 {
		return
	}
	if i >= b.bits {
		b.grow(i + 1)
	}
	b.words[i/64] |= 1 << (uint(i) % 64)
}

// Clear makes bit i null, growing the bitmap if needed.
func (b *Bitmap) Clear(i int) {
	if i < 0 {
		return
	}
	if i >= b.bits {
		b.grow(i + 1)
	}
	b.words[i/64] &^= 1 << (uint(i) % 64)
}

// SetAll sets every bit in [0,n).
func (b *Bitmap) SetAll(n int) {
	if n > b.bits {
		b.grow(n)
	}
	for i := 0; i < n; i++ {
		b.words[i/64] |= 1 << (uint(i) % 64)
	}
}

// Get reports whether bit i is set.  Out-of-range reads are false.
func (b *Bitmap) Get(i int) bool {
	if b == nil || i < 0 || i >= b.bits {
		return false
	}
	return b.words[i/64]&(1<<(uint(i)%64)) != 0
}

// CountValid counts set bits in [0,n).  n is clamped to the bitmap length.
func (b *Bitmap) CountValid(n int) int {
	if b == nil {
		return n
	}
	if n > b.bits {
		n = b.bits
	}
	if n <= 0 {
		return 0
	}
	full := n / 64
	c := 0
	for _, w := range b.words[:full] {
		c += bits.OnesCount64(w)
	}
	if rem := n % 64; rem > 0 {
		mask := uint64(1)<<(uint(rem)) - 1
		c += bits.OnesCount64(b.words[full] & mask)
	}
	return c
}

// AllValid reports whether all bits in [0,n) are set.  A nil bitmap is all-valid.
func (b *Bitmap) AllValid(n int) bool {
	if b == nil {
		return true
	}
	if n > b.bits {
		return false
	}
	return b.CountValid(n) == n
}

func (b *Bitmap) grow(n int) {
	need := (n + 63) / 64
	if need > len(b.words) {
		nw := make([]uint64, need)
		copy(nw, b.words)
		b.words = nw
	}
	b.bits = n
}

// bitmapToBytes writes the low n bits as ceil(n/8) bytes, LSB first.
func bitmapToBytes(b *Bitmap, n int) []byte {
	out := make([]byte, (n+7)/8)
	for i := 0; i < n; i++ {
		if b.Get(i) {
			out[i/8] |= 1 << (uint(i) % 8)
		}
	}
	return out
}

// bitmapFromBytes reconstructs a bitmap with n bits from packed bytes.
func bitmapFromBytes(data []byte, n int) (*Bitmap, error) {
	if n <= 0 {
		return NewBitmap(0), nil
	}
	need := (n + 7) / 8
	if len(data) != need {
		return nil, wrapf(ErrInvalidData, "validity bitmap is %d bytes, want %d", len(data), need)
	}
	b := NewBitmap(n)
	for i := 0; i < n; i++ {
		if data[i/8]&(1<<(uint(i)%8)) != 0 {
			b.words[i/64] |= 1 << (uint(i) % 64)
		}
	}
	return b, nil
}
