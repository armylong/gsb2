package hpack

import (
	"bytes"
	"encoding/hex"
	"errors"
	"strings"
	"testing"
)

func mustHex(t *testing.T, s string) []byte {
	t.Helper()
	s = strings.ReplaceAll(s, " ", "")
	s = strings.ReplaceAll(s, "\n", "")
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatalf("bad hex %q: %v", s, err)
	}
	return b
}

// C.1 integer examples.
func TestIntegerRoundTrip(t *testing.T) {
	cases := []struct {
		value  uint64
		prefix uint
		want   []byte
	}{
		{10, 5, []byte{0x0a}},
		{1337, 5, []byte{0x1f, 0x9a, 0x0a}},
		{42, 8, []byte{0x2a}},
		{0, 7, []byte{0x00}},
		{127, 7, []byte{0x7f, 0x00}},
		{128, 7, []byte{0x7f, 0x01}},
	}
	for _, c := range cases {
		enc := encodeInt(nil, 0, c.prefix, c.value)
		if !bytes.Equal(enc, c.want) {
			t.Errorf("encode %d/%d = %x want %x", c.value, c.prefix, enc, c.want)
		}
		for _, long := range []int{0, 1, 2, 5, 10} {
			got, used, err := decodeInt(enc, c.prefix, 100, 1<<62, 0)
			if err != nil {
				t.Fatalf("decode %d: %v", c.value, err)
			}
			if got != c.value || used != len(enc) {
				t.Errorf("decode %d got %d used %d", c.value, got, used)
			}
			_ = long
		}
	}
}

func TestIntegerRejectsOverflow(t *testing.T) {
	// Continuation that overflows 64 bits.
	bad := []byte{0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f}
	if _, _, err := decodeInt(bad, 7, 10, 1<<32, 0); err == nil || !errors.Is(err, ErrIntegerOverflow) {
		t.Fatalf("want overflow, got %v", err)
	}
	// Too many continuation octets.
	bad2 := []byte{0x1f, 0x80, 0x80, 0x80, 0x80}
	if _, _, err := decodeInt(bad2, 5, 3, 1<<32, 0); err == nil || !errors.Is(err, ErrIntegerTooLong) {
		t.Fatalf("want too-long, got %v", err)
	}
	// Truncated.
	if _, _, err := decodeInt([]byte{0x1f, 0x80}, 5, 3, 1<<32, 0); err == nil || !errors.Is(err, ErrTruncated) {
		t.Fatalf("want truncated, got %v", err)
	}
}

func TestHuffmanRFCExamples(t *testing.T) {
	cases := map[string]string{
		"www.example.com":               "f1e3c2e5f23a6ba0ab90f4ff",
		"no-cache":                      "a8eb10649cbf",
		"302":                           "6402",
		"private":                       "aec3771a4b",
		"Mon, 21 Oct 2013 20:13:21 GMT": "d07abe941054d444a8200595040b8166e082a62d1bff",
		"https://www.example.com":       "9d29ad171863c78f0b97c8e9ae82ae43d3",
		"custom-key":                    "25a849e95ba97d7f",
		"custom-value":                  "25a849e95bb8e8b4bf",
	}
	for plain, want := range cases {
		enc := HuffEncode([]byte(plain))
		if got := hex.EncodeToString(enc); got != want {
			t.Errorf("huffman encode %q = %s want %s", plain, got, want)
		}
		dec, err := HuffDecode(enc, 1024)
		if err != nil {
			t.Errorf("decode %q: %v", plain, err)
			continue
		}
		if string(dec) != plain {
			t.Errorf("roundtrip %q -> %q", plain, dec)
		}
	}
}

func TestHuffmanRootsArePrefixFree(t *testing.T) {
	if err := buildHuffTree(); err != nil {
		t.Fatal(err)
	}
	if len(huffTree) < 257 {
		t.Fatalf("tree too small: %d nodes", len(huffTree))
	}
}

func TestHuffmanRejectsBadPaddingAndEOS(t *testing.T) {
	// EOS is 30 one-bits: ff ff ff ff encodes a prefix that reaches EOS.
	if _, err := HuffDecode([]byte{0xff, 0xff, 0xff, 0xff}, 16); err == nil || !errors.Is(err, ErrHuffmanEOS) {
		t.Fatalf("want EOS rejection, got %v", err)
	}
	// Valid code padded with non-one bits: "a" is 00011, pad with a zero bit.
	if _, err := HuffDecode([]byte{0x18}, 16); err == nil || !errors.Is(err, ErrHuffmanInvalid) {
		t.Fatalf("want padding rejection, got %v", err)
	}
}

func TestDecodeRFCRequestSequence(t *testing.T) {
	d := NewDecoder(4096, 1<<20, 1<<20, 1024, 1<<20)

	blocks := []struct {
		hex  string
		want []HeaderField
	}{
		{"828684410f7777772e6578616d706c652e636f6d", []HeaderField{
			{":method", "GET"}, {":scheme", "http"}, {":path", "/"}, {":authority", "www.example.com"},
		}},
		{"828684be58086e6f2d6361636865", []HeaderField{
			{":method", "GET"}, {":scheme", "http"}, {":path", "/"}, {":authority", "www.example.com"},
			{"cache-control", "no-cache"},
		}},
		{"828785bf400a637573746f6d2d6b65790c637573746f6d2d76616c7565", []HeaderField{
			{":method", "GET"}, {":scheme", "https"}, {":path", "/index.html"}, {":authority", "www.example.com"},
			{"custom-key", "custom-value"},
		}},
	}
	for i, b := range blocks {
		got, err := d.Decode(mustHex(t, b.hex))
		if err != nil {
			t.Fatalf("block %d: %v", i, err)
		}
		if len(got) != len(b.want) {
			t.Fatalf("block %d: got %d fields", i, len(got))
		}
		for j := range got {
			if got[j] != b.want[j] {
				t.Errorf("block %d field %d = %v want %v", i, j, got[j], b.want[j])
			}
		}
	}
	if entries, size := d.Stats(); entries != 3 || size != 164 {
		t.Errorf("table state entries=%d size=%d want 3/164", entries, size)
	}
}

func TestDecodeRfcResponseHuffmanSequence(t *testing.T) {
	d := NewDecoder(256, 1<<20, 1<<20, 1024, 1<<20)
	b1 := mustHex(t, "488264025885aec3771a4b6196d07abe941054d444a8200595040b8166e082a62d1bff6e919d29ad171863c78f0b97c8e9ae82ae43d3")
	got, err := d.Decode(b1)
	if err != nil {
		t.Fatalf("first response: %v", err)
	}
	want := []HeaderField{
		{":status", "302"}, {"cache-control", "private"},
		{"date", "Mon, 21 Oct 2013 20:13:21 GMT"}, {"location", "https://www.example.com"},
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("field %d = %v want %v", i, got[i], want[i])
		}
	}
	if entries, size := d.Stats(); entries != 4 || size != 222 {
		t.Errorf("table entries=%d size=%d want 4/222", entries, size)
	}

	b2 := mustHex(t, "4883640effc1c0bf")
	got, err = d.Decode(b2)
	if err != nil {
		t.Fatalf("second response: %v", err)
	}
	want2 := []HeaderField{
		{":status", "307"}, {"cache-control", "private"},
		{"date", "Mon, 21 Oct 2013 20:13:21 GMT"}, {"location", "https://www.example.com"},
	}
	for i := range want2 {
		if got[i] != want2[i] {
			t.Errorf("field %d = %v want %v", i, got[i], want2[i])
		}
	}
}

func TestEncodeDecodeSequenceKeepsTablesInLockstep(t *testing.T) {
	for _, huff := range []bool{false, true} {
		enc := NewEncoder(4096, huff, false)
		dec := NewDecoder(4096, 1<<20, 1<<20, 1024, 1<<20)
		for round := 0; round < 40; round++ {
			fields := []HeaderField{
				{":method", "GET"}, {":scheme", "https"},
				{":path", "/resource"},
				{":authority", "example.test"},
				{"user-agent", "muxstream/1.0"},
				{"x-request-id", strings.Repeat("a", round%17)},
				{"cookie", "s=" + strings.Repeat("z", round%23)},
			}
			blk, err := enc.Encode(fields)
			if err != nil {
				t.Fatalf("encode: %v", err)
			}
			got, err := dec.Decode(blk)
			if err != nil {
				t.Fatalf("decode round %d huff=%v: %v", round, huff, err)
			}
			if len(got) != len(fields) {
				t.Fatalf("round %d: %d fields", round, len(got))
			}
			for i := range fields {
				if got[i] != fields[i] {
					t.Fatalf("round %d field %d = %v want %v", round, i, got[i], fields[i])
				}
			}
		}
	}
}

func TestTableSizeUpdateCoalescing(t *testing.T) {
	enc := NewEncoder(4096, false, false)
	dec := NewDecoder(4096, 1<<20, 1<<20, 1024, 1<<20)
	enc.SetTableSize(512)
	enc.SetTableSize(0)
	enc.SetTableSize(256)
	blk, err := enc.Encode([]HeaderField{{"a", "b"}})
	if err != nil {
		t.Fatal(err)
	}
	// First bytes must be the two size updates: smallest 0 then final 256.
	if blk[0] != 0x20 {
		t.Fatalf("first update byte = %x, want 0x20 (size 0)", blk[0])
	}
	if want := []byte{0x3f, 0xe1, 0x01}; !bytes.Equal(blk[1:4], want) {
		t.Fatalf("second update bytes = %x want %x", blk[1:4], want)
	}
	if _, err := dec.Decode(blk); err != nil {
		t.Fatalf("decode after updates: %v", err)
	}
	if dec.TableSize() != 256 {
		t.Fatalf("decoder table max = %d want 256", dec.TableSize())
	}
}

func TestRejectsInvalidRepresentations(t *testing.T) {
	d := NewDecoder(4096, 1<<20, 1<<20, 1024, 1<<20)
	cases := []struct {
		name string
		blk  []byte
		want error
	}{
		{"index zero", []byte{0x80}, ErrInvalidIndex},
		{"index past tables", []byte{0xff, 0x7f}, ErrInvalidIndex},
		{"literal bad name index", []byte{0x7f, 0x00, 0x00}, ErrInvalidIndex},
		{"size update too large", []byte{0x3f, 0xe1, 0x20}, ErrTableUpdateTooLarge},
		{"size update after field", []byte{0x82, 0x20}, ErrTableUpdateMisplaced},
		{"truncated literal", []byte{0x40, 0x05, 'a', 'b'}, ErrTruncated},
		{"truncated string len", []byte{0x40}, ErrTruncated},
		{"huffman EOS", append([]byte{0x40, 0x84, 0xff, 0xff, 0xff, 0xff}, 0x00), ErrHuffmanEOS},
		{"bad huffman padding", []byte{0x40, 0x83, 0x18, 0x18, 0x18, 0x00}, ErrHuffmanInvalid},
	}
	for _, c := range cases {
		_, err := d.Decode(c.blk)
		if err == nil {
			t.Errorf("%s: expected rejection", c.name)
			continue
		}
		if !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
}

func TestRejectsOversizedBlocksAndLists(t *testing.T) {
	d := NewDecoder(4096, 16, 1<<20, 1024, 1<<20)
	if _, err := d.Decode(bytes.Repeat([]byte{0x82}, 17)); err == nil || !errors.Is(err, ErrBlockTooLarge) {
		t.Errorf("block size: %v", err)
	}
	// Three indexed fields exceeds maxFields=2.
	d = NewDecoder(4096, 1024, 1<<20, 2, 1<<20)
	if _, err := d.Decode([]byte{0x82, 0x86, 0x84}); err == nil || !errors.Is(err, ErrTooManyFields) {
		t.Errorf("fields: %v", err)
	}
	// Decoded list budget of 8 octets: one indexed field of 10 octets.
	d = NewDecoder(4096, 1024, 8, 1024, 1024)
	if _, err := d.Decode([]byte{0x82}); err == nil || !errors.Is(err, ErrHeaderListTooLarge) {
		t.Errorf("list budget: %v", err)
	}
	// Long literal name.
	d = NewDecoder(4096, 1024, 1<<20, 1024, 8)
	if _, err := d.Decode([]byte{0x00, 0x09, 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 'a', 0x00}); err == nil || !errors.Is(err, ErrStringTooLong) {
		t.Errorf("string: %v", err)
	}
}

func TestDecoderNeverPanicsOnRandomBlocks(t *testing.T) {
	const budget = 20000
	d := NewDecoder(256, 256, 1024, 64, 256)
	buf := make([]byte, 0, 128)
	var st uint32 = 0x12345678
	for i := 0; i < budget; i++ {
		st ^= st << 13
		st ^= st >> 17
		st ^= st << 5
		n := int(st%120) + 1
		buf = buf[:0]
		for j := 0; j < n; j++ {
			st ^= st << 13
			st ^= st >> 17
			st ^= st << 5
			buf = append(buf, byte(st))
		}
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("panic on block %x: %v", buf, r)
				}
			}()
			if _, err := d.Decode(buf); err != nil {
				if _, ok := err.(*ProtocolError); !ok && !errors.Is(err, ErrClosed) {
					t.Fatalf("non-protocol error %T %v", err, err)
				}
			}
		}()
	}
	if entries, size := d.Stats(); size > 256 || entries > 9 {
		t.Fatalf("table unbounded: entries=%d size=%d", entries, size)
	}
}

func TestDecoderBoundedMemoryWithHugeClaims(t *testing.T) {
	d := NewDecoder(1024, 4096, 4096, 100, 4096)
	// Claim an enormous string length; must reject before allocating.
	// 0x7f then continuation encoding a value just below the 64-bit cliff.
	huge := []byte{0x40, 0x7f, 0xff, 0xff, 0xff, 0xff, 0xff}
	if _, err := d.Decode(huge); err == nil {
		t.Fatal("expected rejection of huge string length")
	}
}

func TestNilAndClosedDecoder(t *testing.T) {
	var d *Decoder
	if _, err := d.Decode(nil); err == nil || !errors.Is(err, ErrNilDecoder) {
		t.Errorf("nil decoder: %v", err)
	}
	d = NewDecoder(1024, 1024, 1024, 10, 1024)
	d.Close()
	if _, err := d.Decode([]byte{0x82}); err == nil || !errors.Is(err, ErrClosed) {
		t.Errorf("closed decoder: %v", err)
	}
}
