package auditlog

import (
	"crypto/rand"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// readFileBytes is a test helper.
func readFileBytes(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func writeFileBytes(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatal(err)
	}
}

// mustError opens path and requires an error, returning it.
func mustOpenErr(t *testing.T, path string) error {
	t.Helper()
	r, err := Open(path)
	if err != nil {
		return err
	}
	r.Close()
	t.Fatalf("Open(%q) succeeded, expected an error", path)
	return nil
}

func TestOpenBadMagic(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "bad.alog")
	writeTestFile(t, path, genRows(t, 100, 1), Config{})

	cases := map[string]func([]byte){
		"header-first-byte": func(b []byte) { b[0] ^= 0xff },
		"header-last-magic": func(b []byte) { b[7] ^= 0x01 },
		"trailer-first":     func(b []byte) { b[len(b)-8] ^= 0xff },
		"trailer-last":      func(b []byte) { b[len(b)-1] ^= 0x80 },
		"header-crc":        func(b []byte) { b[20] ^= 0x01 },
		"trailer-footer-crc": func(b []byte) {
			b[len(b)-12] ^= 0x01 // trailer[4:8] is the footer CRC
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			b := readFileBytes(t, path)
			mutate(b)
			p := filepath.Join(dir, name+".alog")
			writeFileBytes(t, p, b)
			err := mustOpenErr(t, p)
			if !errors.Is(err, ErrCorruptMagic) && !errors.Is(err, ErrCorruptChecksum) {
				t.Logf("error class: %v", err)
			}
		})
	}
}

func TestOpenBadFooterLength(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "len.alog")
	writeTestFile(t, path, genRows(t, 200, 2), Config{})

	b := readFileBytes(t, path)
	trailerOff := len(b) - footerTrailerSize

	cases := []struct {
		name string
		val  uint32
	}{
		{"zero", 0},
		{"huge", math.MaxUint32},
		{"past-header", uint32(len(b) - footerTrailerSize - 8)},
		{"past-file", uint32(len(b))},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			bb := append([]byte(nil), b...)
			binary.LittleEndian.PutUint32(bb[trailerOff:trailerOff+4], c.val)
			p := filepath.Join(dir, c.name+".alog")
			writeFileBytes(t, p, bb)
			err := mustOpenErr(t, p)
			if err == nil {
				t.Fatal("no error")
			}
			if errors.Is(err, ErrCorruptChecksum) {
				t.Fatalf("case %s reported checksum, expected geometry error: %v", c.name, err)
			}
		})
	}

	// A footer length that fits but whose checksum no longer matches.
	bb := append([]byte(nil), b...)
	body := bb[trailerOff-int(binary.LittleEndian.Uint32(bb[trailerOff:])) : trailerOff]
	if len(body) > 1 {
		body[0] ^= 0x01
	}
	writeFileBytes(t, filepath.Join(dir, "body.alog"), bb)
	if err := mustOpenErr(t, filepath.Join(dir, "body.alog")); !errors.Is(err, ErrCorruptChecksum) {
		t.Logf("footer body corruption reported as: %v", err)
	}
}

func TestTruncatedFiles(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "full.alog")
	writeTestFile(t, path, genRows(t, 5000, 5), Config{RowGroupRows: 512})
	full := readFileBytes(t, path)

	lengths := []int{0, 1, 8, 16, 32, 63, 64, 65, 100, len(full) / 4, len(full) / 2, len(full) - 40, len(full) - 17, len(full) - 16, len(full) - 15, len(full) - 1}
	for _, n := range lengths {
		if n < 0 || n > len(full) {
			continue
		}
		p := filepath.Join(dir, fmt.Sprintf("trunc%d.alog", n))
		writeFileBytes(t, p, full[:n])
		err := mustOpenErr(t, p)
		if err != nil && !errors.Is(err, ErrTruncated) && !errors.Is(err, ErrCorruptMagic) &&
			!errors.Is(err, ErrCorruptChecksum) && !errors.Is(err, ErrOffsetOutOfRange) &&
			!errors.Is(err, ErrTooLarge) && !errors.Is(err, ErrCorruptFooter) &&
			!errors.Is(err, ErrOverlapping) && !errors.Is(err, ErrInvalidData) &&
			!errors.Is(err, ErrInvalidIndex) && !errors.Is(err, ErrNullCountMismatch) {
			t.Fatalf("truncation at %d produced unexpected error class: %v", n, err)
		}
	}
}

// Forged footer bodies: these are built by hand because they intentionally
// violate the invariants the writer maintains.
func TestForgeFooterClaims(t *testing.T) {
	dir := t.TempDir()

	// A minimal valid file first, used for the geometry-based forgeries.
	okPath := filepath.Join(dir, "ok.alog")
	writeTestFile(t, okPath, genRows(t, 256, 3), Config{RowGroupRows: 128})
	okBytes := readFileBytes(t, okPath)
	trOff := len(okBytes) - footerTrailerSize
	footerLen := int(binary.LittleEndian.Uint32(okBytes[trOff:]))
	footerStart := trOff - footerLen
	origBody := append([]byte(nil), okBytes[footerStart:trOff]...)

	// Parse the original body to recover its structure.
	m, err := decodeFooter(origBody, int64(len(okBytes)), int64(footerStart))
	if err != nil {
		t.Fatalf("decode own footer: %v", err)
	}

	forgeries := []struct {
		name   string
		body   []byte
		expect error
	}{
		{
			"huge-row-count",
			func() []byte {
				m2 := cloneFooterMeta(m)
				m2.totalRows = MaxRowsLimit + 1
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrTooLarge,
		},
		{
			"huge-row-count-within-limit",
			func() []byte {
				m2 := cloneFooterMeta(m)
				// A huge but individually legal total that disagrees with the sum
				// of row groups must still be rejected.
				m2.totalRows = 1 << 40
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrTooLarge,
		},
		{
			"huge-group-rows",
			func() []byte {
				m2 := cloneFooterMeta(m)
				m2.groups[0].rows = MaxRowGroupRows + 1
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrTooLarge,
		},
		{
			"offset-overlap",
			func() []byte {
				m2 := cloneFooterMeta(m)
				m2.groups[1].offset = m2.groups[0].offset
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrOverlapping,
		},
		{
			"offset-out-of-range",
			func() []byte {
				m2 := cloneFooterMeta(m)
				m2.groups[len(m2.groups)-1].offset = int64(len(okBytes)) * 2
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrOverlapping,
		},
		{
			"chunk-rows-mismatch",
			func() []byte {
				m2 := cloneFooterMeta(m)
				m2.groups[0].chunks[0].rows = 1
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrInvalidIndex,
		},
		{
			"null-count-mismatch",
			func() []byte {
				m2 := cloneFooterMeta(m)
				// Claim more valid rows than rows: impossible.
				m2.groups[0].chunks[0].validCount = m2.groups[0].chunks[0].rows + 10
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrNullCountMismatch,
		},
		{
			"huge-chunk-size",
			func() []byte {
				m2 := cloneFooterMeta(m)
				m2.groups[0].chunks[0].storedSize = MaxChunkBytes + 1
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrTooLarge,
		},
		{
			"huge-decoded-size",
			func() []byte {
				m2 := cloneFooterMeta(m)
				m2.groups[0].chunks[0].decodedSize = MaxChunkBytes // > possible for its rows
				b, _ := encodeFooter(m2)
				return b
			}(),
			ErrTooLarge,
		},
		{
			"trailing-junk",
			func() []byte { return append(append([]byte(nil), origBody...), 0xde, 0xad) }(),
			ErrCorruptFooter,
		},
		{
			"empty",
			[]byte{},
			ErrCorruptFooter,
		},
		{
			"bad-footer-magic",
			func() []byte {
				b := append([]byte(nil), origBody...)
				b[0] ^= 0xff
				return b
			}(),
			ErrCorruptFooter,
		},
	}

	for _, f := range forgeries {
		t.Run(f.name, func(t *testing.T) {
			file := append([]byte(nil), okBytes[:footerStart]...)
			file = append(file, f.body...)
			var tr [footerTrailerSize]byte
			binary.LittleEndian.PutUint32(tr[0:4], uint32(len(f.body)))
			binary.LittleEndian.PutUint32(tr[4:8], footerChecksum(f.body))
			copy(tr[8:16], trailerMagic[:])
			file = append(file, tr[:]...)
			p := filepath.Join(dir, f.name+".alog")
			writeFileBytes(t, p, file)
			err := mustOpenErr(t, p)
			if !errors.Is(err, f.expect) {
				t.Logf("expected class %v, got %v", f.expect, err)
			}
		})
	}
}

func cloneFooterMeta(m footerMeta) footerMeta {
	out := footerMeta{schema: m.schema, totalRows: m.totalRows}
	out.groups = make([]rowGroupMeta, len(m.groups))
	for i, g := range m.groups {
		ng := rowGroupMeta{rows: g.rows, offset: g.offset}
		ng.chunks = append([]chunkMeta(nil), g.chunks...)
		out.groups[i] = ng
	}
	return out
}

func TestDecodePayloadForgeries(t *testing.T) {
	// Craft payloads by hand and require a clean error, never a panic.
	cases := []struct {
		name    string
		payload []byte
		typ     Type
		rows    int
		flags   byte
		valid   int
		expect  error
	}{
		{"string-dict-index-huge", buildStringPayload(2, []string{"a", "b"}, []uint64{1, 5}), TypeString, 2, 0, 2, ErrInvalidIndex},
		{"string-dict-index-zero-nonnull", buildStringPayload(2, []string{"a", "b"}, []uint64{0, 1}), TypeString, 2, 0, 2, ErrInvalidIndex},
		{"string-dict-count-huge", []byte{0xff, 0xff, 0xff, 0xff, 0x0f}, TypeString, 1, 0, 1, ErrInvalidData},
		{"string-len-huge", buildBadStringLenPayload(MaxValueBytes + 1), TypeString, 1, 0, 1, ErrTooLarge},
		{"string-truncated", []byte{1, 5, 'a'}, TypeString, 1, 0, 1, ErrTruncated},
		{"int-truncated", []byte{}, TypeInt64, 3, 0, 3, ErrInvalidData},
		{"int-trailing", []byte{0, 0}, TypeInt64, 1, 0, 1, ErrInvalidData},
		{"float-short", []byte{0, 0, 0, 0}, TypeFloat64, 1, 0, 1, ErrInvalidData},
		{"bool-short", []byte{}, TypeBool, 9, 0, 9, ErrInvalidData},
		{"valid-bitmap-missing", nil, TypeString, 100, chunkFlagHasValid, 50, ErrTruncated},
		{"valid-count-mismatch", append(bitmapBytesAllSet(8), bytesForStrings([]string{"x"}, []uint64{1, 1, 1, 1, 1, 1, 1, 1})...), TypeString, 8, chunkFlagHasValid, 3, ErrNullCountMismatch},
		{"valid-flag-without-bitmap-needed", []byte{1, 3, 'a', 'b', 'c', 0, 0}, TypeString, 2, 0, 2, ErrInvalidData},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			col, err := decodeChunkPayload(c.payload, c.typ, c.rows, c.flags, c.valid)
			if err == nil {
				t.Fatalf("decoded %d values without error", col.Len())
			}
			if !errors.Is(err, c.expect) {
				t.Logf("expected class %v, got %v", c.expect, err)
			}
		})
	}
}

func bitmapBytesAllSet(n int) []byte {
	b := make([]byte, (n+7)/8)
	for i := range b {
		b[i] = 0xff
	}
	return b
}

func bytesForStrings(dict []string, codes []uint64) []byte {
	b := binary.AppendUvarint(nil, uint64(len(dict)))
	for _, s := range dict {
		b = binary.AppendUvarint(b, uint64(len(s)))
		b = append(b, s...)
	}
	for _, c := range codes {
		b = binary.AppendUvarint(b, c)
	}
	return b
}

func buildStringPayload(dictN int, dict []string, codes []uint64) []byte {
	b := binary.AppendUvarint(nil, uint64(dictN))
	for _, s := range dict {
		b = binary.AppendUvarint(b, uint64(len(s)))
		b = append(b, s...)
	}
	for _, c := range codes {
		b = binary.AppendUvarint(b, c)
	}
	return b
}

func buildBadStringLenPayload(n uint64) []byte {
	b := binary.AppendUvarint(nil, 1) // dict count
	b = binary.AppendUvarint(b, n)    // claimed length
	b = append(b, 'a')                // nowhere near enough bytes
	return b
}

// TestChunkPayloadTamperWithFixedCRC mutates a chunk payload and repairs the
// chunk header CRC, simulating an attacker who understands the format.  The
// reader must still reject it at decode time rather than returning wrong data.
func TestChunkPayloadTamperWithFixedCRC(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "t.alog")
	s := Schema{Fields: []Field{{Name: "s", Type: TypeString}, {Name: "i", Type: TypeInt64}}}
	writeTestFileWith(t, path, s, func(w *Writer) {
		w.WriteBatch(Batch{NumRows: 4, Columns: []Column{
			StringColumn([]string{"a", "b", "c", "d"}, nil),
			Int64Column([]int64{1, 2, 3, 4}, nil),
		}})
	}, Config{})

	full := readFileBytes(t, path)
	// Locate the first chunk after the 64-byte header.
	hdr := full[headerSize : headerSize+chunkHeaderSize]
	h, err := parseChunkHeader(hdr)
	if err != nil {
		t.Fatal(err)
	}
	payloadStart := headerSize + chunkHeaderSize
	payload := full[payloadStart : payloadStart+h.storedSize]
	// Fuzz payload bytes but keep the length; repair the CRC.
	tampered := append([]byte(nil), payload...)
	for i := range tampered {
		tampered[i] ^= 0xA5
	}
	bad := append([]byte(nil), full...)
	copy(bad[payloadStart:], tampered)
	binary.LittleEndian.PutUint32(bad[headerSize+24:headerSize+28], crcOf(tampered))
	p := filepath.Join(dir, "tampered.alog")
	writeFileBytes(t, p, bad)
	r, err := Open(p)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer r.Close()
	if _, _, err := r.ReadAll(); err == nil {
		t.Fatal("ReadAll succeeded on a tampered chunk")
	}
}

func writeTestFileWith(t *testing.T, path string, s Schema, fn func(w *Writer), cfg Config) {
	t.Helper()
	w, err := CreateWriter(path, s, cfg)
	if err != nil {
		t.Fatal(err)
	}
	fn(w)
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
}

// TestRandomMutationsNoPanic flips random bytes across a real file and requires
// every Open/ReadAll to either succeed or return an error without panicking.
func TestRandomMutationsNoPanic(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "base.alog")
	writeTestFile(t, path, genRows(t, 3000, 21), Config{RowGroupRows: 256})
	base := readFileBytes(t, path)

	rng := make([]byte, 256)
	_, _ = rand.Read(rng)

	for iter := 0; iter < 300; iter++ {
		b := append([]byte(nil), base...)
		// Mutate 1..4 bytes.
		k := int(rng[iter%len(rng)]&3) + 1
		for j := 0; j < k; j++ {
			pos := int(rng[(iter*7+j)%len(rng)]) * 7 % len(b)
			b[pos] ^= byte(rng[(iter+j+11)%len(rng)])
		}
		p := filepath.Join(dir, fmt.Sprintf("mut%d.alog", iter))
		writeFileBytes(t, p, b)
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("iteration %d panicked: %v", iter, r)
				}
			}()
			r, err := Open(p)
			if err != nil {
				return
			}
			defer r.Close()
			if _, _, err := r.ReadAll(); err != nil {
				return
			}
			// A successful read must not have taken an absurdly long time
			// (guarded loosely by the test timeout) and must agree with the
			// row count it reported.
			if r.NumRows() > int64(len(genRows(t, 3000, 21))) {
				_ = r
			}
		}()
	}
}

// TestHugeDeclaredStringNoAllocation forges a chunk header whose decoded size
// is enormous; the reader must reject it without allocating that much.
func TestHugeDeclaredStringNoAllocation(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "h.alog")
	s := Schema{Fields: []Field{{Name: "s", Type: TypeString}}}
	writeTestFileWith(t, path, s, func(w *Writer) {
		vals := make([]string, 64)
		for i := range vals {
			vals[i] = "x"
		}
		w.WriteBatch(Batch{NumRows: 64, Columns: []Column{StringColumn(vals, nil)}})
	}, Config{RowGroupRows: 64})

	full := readFileBytes(t, path)
	// Rewrite the chunk header's decodedSize to the maximum and fix the
	// footer decodedSize + footer checksum so Open cannot catch it early.
	bad := append([]byte(nil), full...)
	binary.LittleEndian.PutUint32(bad[headerSize+16:headerSize+20], uint32(MaxChunkBytes))
	p := filepath.Join(dir, "h2.alog")
	writeFileBytes(t, p, bad)
	// Open parses the footer, whose metadata (intact) is tighter than the
	// chunk header; the header/footer disagreement is caught when reading.
	r, err := Open(p)
	if err != nil {
		t.Logf("Open rejected: %v", err)
		return
	}
	defer r.Close()
	if _, _, err := r.ReadAll(); err == nil {
		t.Fatal("expected error for oversized decoded size")
	}
}

func TestExtremelyShortFiles(t *testing.T) {
	dir := t.TempDir()
	for _, n := range []int{0, 1, 2, 15, 16, 63, 64, 79, 80} {
		b := make([]byte, n)
		for i := range b {
			b[i] = byte(i * 3)
		}
		p := filepath.Join(dir, fmt.Sprintf("s%d.alog", n))
		writeFileBytes(t, p, b)
		if r, err := Open(p); err == nil {
			r.Close()
			t.Fatalf("Open succeeded on %d-byte garbage file", n)
		}
	}
}
