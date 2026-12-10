package hpack

import (
	"errors"
	"math/rand"
	"testing"
)

// TestDecoderNeverPanicsRandomBytes is an in-package variant of the adversarial
// fuzz test, keeping the HPACK layer independently fuzzable.
func TestDecoderNeverPanicsRandomBytes(t *testing.T) {
	d := NewDecoder(1024, 2048, 2048, 128, 1024)
	r := rand.New(rand.NewSource(0xdec0de))
	buf := make([]byte, 0, 256)
	for i := 0; i < 30000; i++ {
		n := r.Intn(200)
		buf = buf[:0]
		for j := 0; j < n; j++ {
			buf = append(buf, byte(r.Intn(256)))
		}
		func() {
			defer func() {
				if rec := recover(); rec != nil {
					t.Fatalf("panic on %x: %v", buf, rec)
				}
			}()
			_, err := d.Decode(buf)
			if err != nil {
				var pe *ProtocolError
				if !errors.As(err, &pe) && !errors.Is(err, ErrClosed) {
					t.Fatalf("non-protocol error %T: %v", err, err)
				}
			}
		}()
	}
	if entries, size := d.Stats(); size > 1024 || entries > 34 {
		t.Fatalf("table unbounded: entries=%d size=%d", entries, size)
	}
}

// TestEncoderDecoderNeverDesync runs a long encode/decode sequence with random
// header lists, asserting the dynamic tables never disagree. Desynchronisation
// would surface as a decode error on a block the encoder produced.
func TestEncoderDecoderNeverDesync(t *testing.T) {
	for _, huff := range []bool{false, true} {
		for _, sensitive := range []bool{false, true} {
			enc := NewEncoder(4096, huff, sensitive)
			dec := NewDecoder(4096, 64<<10, 64<<10, 4096, 64<<10)
			r := rand.New(rand.NewSource(11))
			for i := 0; i < 2000; i++ {
				n := 1 + r.Intn(8)
				fields := make([]HeaderField, n)
				for j := range fields {
					fields[j] = HeaderField{
						Name:  randName(r),
						Value: randValue(r),
					}
				}
				blk, err := enc.Encode(fields)
				if err != nil {
					t.Fatalf("iter %d encode: %v", i, err)
				}
				got, err := dec.Decode(blk)
				if err != nil {
					t.Fatalf("iter %d decode: %v (block %x)", i, err, blk)
				}
				if len(got) != len(fields) {
					t.Fatalf("iter %d: %d fields, want %d", i, len(got), len(fields))
				}
				for j := range fields {
					if got[j] != fields[j] {
						t.Fatalf("iter %d field %d = %v want %v", i, j, got[j], fields[j])
					}
				}
				if enc.TableSize() != dec.TableSize() {
					t.Fatalf("iter %d: table sizes diverge enc=%d dec=%d", i, enc.TableSize(), dec.TableSize())
				}
			}
		}
	}
}

var namePool = []string{
	":method", ":path", ":scheme", ":authority", "content-type",
	"user-agent", "cookie", "authorization", "accept-encoding", "x-custom",
	"cache-control", "date", "host", "x-long-name-header-padding",
}

func randName(r *rand.Rand) string {
	return namePool[r.Intn(len(namePool))]
}

func randValue(r *rand.Rand) string {
	n := r.Intn(70)
	b := make([]byte, n)
	for i := range b {
		b[i] = byte(32 + r.Intn(95))
	}
	return string(b)
}
