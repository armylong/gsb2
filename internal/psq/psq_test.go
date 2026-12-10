package psq

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"
)

func fixedTestTime() time.Time { return time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC) }

func mustCreateStore(t *testing.T, path, shoot string) *Store {
	t.Helper()
	st, err := CreateStore(path, shoot, fixedTestTime(), "test")
	if err != nil {
		t.Fatalf("CreateStore: %v", err)
	}
	return st
}

func addTestPhoto(t *testing.T, st *Store, seq uint64, id string, payload []byte, annos ...KV) *AddOutcome {
	t.Helper()
	out, err := st.Add(PhotoInput{Reader: bytes.NewReader(payload), Size: int64(len(payload))},
		AddOptions{Seq: seq, PhotoID: id, ContentType: "application/x-ps-photo", Annotations: annos})
	if err != nil {
		t.Fatalf("Add seq=%d: %v", seq, err)
	}
	return out
}

func shaHex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// ---- round trip ------------------------------------------------------------

func TestWriterScannerRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "rt.psq")
	st := mustCreateStore(t, path, "SHOOT-RT")
	payloadBig := bytes.Repeat([]byte("PSQ-ROUNTRIP-"), 200_000) // ~2.8 MiB -> 3 chunks
	annos := []KV{{Key: "caption", Value: "正常说明"}, {Key: "实验条件", Value: "未知说明保留"}}
	addTestPhoto(t, st, 2, "RT-0002", []byte("photo-two"), annos...)
	addTestPhoto(t, st, 1, "RT-0001", payloadBig)
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	a, err := OpenArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	recs := a.Records()
	if len(recs) != 2 {
		t.Fatalf("want 2 records, got %d", len(recs))
	}
	if recs[0].Seq != 1 || recs[1].Seq != 2 {
		t.Fatalf("expected sequence order [1 2], got [%d %d]", recs[0].Seq, recs[1].Seq)
	}
	r1 := recs[0]
	if r1.Size != int64(len(payloadBig)) || r1.SHA256 != shaHex(payloadBig) {
		t.Fatalf("record1 size/hash mismatch: %+v", r1)
	}
	if r1.ChunkCount != 3 {
		t.Fatalf("want 3 data chunks for ~2.8MiB, got %d", r1.ChunkCount)
	}
	r2 := recs[1]
	var hasUnknown bool
	for _, kv := range r2.UnknownAnnotations {
		if kv.Key == "实验条件" && kv.Value == "未知说明保留" {
			hasUnknown = true
		}
	}
	if !hasUnknown {
		t.Fatalf("unknown annotation not preserved: %+v", r2.UnknownAnnotations)
	}
	if len(r2.Annotations) != 1 || r2.Annotations[0].Key != "caption" {
		t.Fatalf("known annotations split wrong: %+v", r2.Annotations)
	}
	// Streaming export must reproduce raw bytes exactly.
	var buf bytes.Buffer
	if err := a.ExportTo(r1, &buf); err != nil {
		t.Fatalf("ExportTo: %v", err)
	}
	if !bytes.Equal(buf.Bytes(), payloadBig) {
		t.Fatal("exported bytes differ from input")
	}
	if len(a.Diagnostics()) != 1 {
		t.Fatalf("expected exactly one info diagnostic for unknown annotation, got %+v", a.Diagnostics())
	}
	if a.ScanResult().HasErrors() {
		t.Fatalf("unexpected error diagnostics: %+v", a.ScanResult().ErrorDiagnostics())
	}
}

// ---- requirement 2: stable numbering across staged receive ---------------

func TestStagedReceivingStableNumberingAndExport(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "grow.psq")
	st := mustCreateStore(t, path, "SHOOT-GROW")
	early := map[uint64][]byte{}
	for seq := uint64(1); seq <= 3; seq++ {
		payload := []byte(fmt.Sprintf("early-photo-%06d-", seq) + strings.Repeat("x", 1000))
		early[seq] = payload
		addTestPhoto(t, st, seq, fmt.Sprintf("GROW-%05d", seq), payload)
	}
	if err := st.Sync(); err != nil {
		t.Fatal(err)
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}

	// Engineer previews the first three while the shoot is still being filled.
	first, err := OpenArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	earlyBytes := map[uint64][]byte{}
	earlyOffsets := map[uint64]int64{}
	for seq, p := range early {
		r, ok := first.RecordBySeq(seq)
		if !ok {
			t.Fatalf("early seq %d missing", seq)
		}
		var buf bytes.Buffer
		if err := first.ExportTo(r, &buf); err != nil {
			t.Fatal(err)
		}
		earlyBytes[seq] = buf.Bytes()
		earlyOffsets[seq] = r.StartOffset
		if !bytes.Equal(buf.Bytes(), p) {
			t.Fatalf("early export seq %d mismatch", seq)
		}
	}
	firstList := []uint64{}
	for _, r := range first.Records() {
		firstList = append(firstList, r.Seq)
	}
	first.Close()
	if !sort.SliceIsSorted(firstList, func(i, j int) bool { return firstList[i] < firstList[j] }) {
		t.Fatalf("early list not sorted: %v", firstList)
	}

	// Device fills the rest; the same process reopens the archive and ingests.
	st2, err := OpenStore(path)
	if err != nil {
		t.Fatal(err)
	}
	for seq := uint64(4); seq <= 6; seq++ {
		payload := []byte(fmt.Sprintf("late-photo-%06d-", seq) + strings.Repeat("y", 1000))
		addTestPhoto(t, st2, seq, fmt.Sprintf("GROW-%05d", seq), payload)
	}
	// Resend of photo #2 (same identity + bytes): must be a duplicate, no append.
	dup := addTestPhoto(t, st2, 2, "GROW-00002", early[2])
	if dup.Status != "duplicate" || dup.Reason != "photo_id" {
		t.Fatalf("resend not deduplicated: %+v", dup)
	}
	// Same PhotoID/seq but different content is a conflict, not an overwrite.
	_, err = st2.Add(PhotoInput{Reader: bytes.NewReader([]byte("DIFFERENT-BYTES")), Size: 16},
		AddOptions{Seq: 2, PhotoID: "GROW-00002"})
	if err == nil || !strings.Contains(err.Error(), "conflict") {
		t.Fatalf("expected conflict error, got %v", err)
	}
	// Same content under a different identity is a content duplicate.
	dupContent, err := st2.Add(PhotoInput{Reader: bytes.NewReader(early[1]), Size: int64(len(early[1]))},
		AddOptions{Seq: 99, PhotoID: "ALIEN-ID"})
	if err != nil {
		t.Fatal(err)
	}
	if dupContent.Status != "duplicate" || dupContent.Reason != "content" || dupContent.Record.Seq != 1 {
		t.Fatalf("content dedupe wrong: %+v", dupContent)
	}
	if err := st2.Close(); err != nil {
		t.Fatal(err)
	}

	// Final whole-package open.
	final, err := OpenArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	defer final.Close()
	finalRecs := final.Records()
	if len(finalRecs) != 6 {
		t.Fatalf("want 6 unique records after补齐, got %d", len(finalRecs))
	}
	gotSeqs := make([]uint64, len(finalRecs))
	for i, r := range finalRecs {
		gotSeqs[i] = r.Seq
	}
	wantSeqs := []uint64{1, 2, 3, 4, 5, 6}
	if fmt.Sprint(gotSeqs) != fmt.Sprint(wantSeqs) {
		t.Fatalf("final numbering %v != %v", gotSeqs, wantSeqs)
	}
	// Already-visible photos keep both their number and their bytes and offset.
	for seq, want := range earlyBytes {
		r, ok := final.RecordBySeq(seq)
		if !ok {
			t.Fatalf("final missing seq %d", seq)
		}
		if r.StartOffset != earlyOffsets[seq] {
			t.Fatalf("seq %d offset moved %d -> %d (append-only invariant broken)", seq, earlyOffsets[seq], r.StartOffset)
		}
		var buf bytes.Buffer
		if err := final.ExportTo(r, &buf); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(buf.Bytes(), want) {
			t.Fatalf("seq %d content changed after补齐", seq)
		}
	}

	// Repeated full exports are byte-for-byte identical.
	d1 := filepath.Join(dir, "export-a")
	d2 := filepath.Join(dir, "export-b")
	rep1, err := final.ExportDir(d1, nil)
	if err != nil {
		t.Fatal(err)
	}
	rep2, err := final.ExportDir(d2, nil)
	if err != nil {
		t.Fatal(err)
	}
	if rep1.Files[0].File != rep2.Files[0].File || rep1.Bytes != rep2.Bytes {
		t.Fatal("export reports differ")
	}
	assertDirTreeEqual(t, d1, d2)
}

func assertDirTreeEqual(t *testing.T, a, b string) {
	t.Helper()
	wa := map[string]string{}
	wb := map[string]string{}
	filepath.WalkDir(a, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(a, p)
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		wa[rel] = shaHex(b)
		return nil
	})
	filepath.WalkDir(b, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		rel, _ := filepath.Rel(b, p)
		bb, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		wb[rel] = shaHex(bb)
		return nil
	})
	if len(wa) != len(wb) {
		t.Fatalf("file sets differ: %d vs %d", len(wa), len(wb))
	}
	for name, h := range wa {
		if wb[name] != h {
			t.Fatalf("file %s differs between repeated exports", name)
		}
	}
}

// ---- requirement 3/4: malformed inputs ------------------------------------

// buildTwoGoodAndHalf writes a valid preamble+header, two committed records
// via the low-level block codec and a truncated third data frame.
func buildHalfStream() []byte {
	var b []byte
	pre := make([]byte, PreambleSize)
	copy(pre[0:8], Magic)
	binary.LittleEndian.PutUint16(pre[8:10], FormatVersion)
	b = append(b, pre...)
	hdrPayload := encodeTLVString(nil, TagShootID, "SHOOT-HALF-TEST")
	hdrPayload = encodeTLVUint64(hdrPayload, TagCreatedAtNano, uint64(fixedTestTime().UnixNano()))
	b = append(b, frameForTest(BlockShootHeader, hdrPayload)...)
	b = append(b, recordFrameForTest(1, "H-1", []byte("one"))...)
	b = append(b, recordFrameForTest(2, "H-2", bytes.Repeat([]byte("2"), 5000))...)
	// Half of record 3: complete Begin, Data header declares 200000, only
	// 12345 payload bytes follow and the CRC trailer is missing.
	begin := encodeTLVUint64(nil, TagSeq, 3)
	begin = encodeTLVString(begin, TagPhotoID, "H-3")
	b = append(b, frameForTest(BlockRecordBegin, begin)...)
	dh := make([]byte, BlockHeaderSize)
	copy(dh[0:4], BlockMagic)
	binary.LittleEndian.PutUint16(dh[4:6], BlockData)
	binary.LittleEndian.PutUint32(dh[8:12], 200_000)
	b = append(b, dh...)
	b = append(b, bytes.Repeat([]byte("z"), 12_345)...)
	return b
}

func frameForTest(typ uint16, payload []byte) []byte {
	var out bytes.Buffer
	if err := WriteBlock(&out, typ, 0, payload); err != nil {
		panic(err)
	}
	return out.Bytes()
}

func recordFrameForTest(seq uint64, id string, payload []byte) []byte {
	var b []byte
	begin := encodeTLVUint64(nil, TagSeq, seq)
	begin = encodeTLVString(begin, TagPhotoID, id)
	b = append(b, frameForTest(BlockRecordBegin, begin)...)
	b = append(b, frameForTest(BlockData, payload)...)
	sum := sha256.Sum256(payload)
	end := encodeTLVUint64(nil, TagPayloadSize, uint64(len(payload)))
	end = encodeTLV(end, TagPayloadSHA256, sum[:])
	end = encodeTLVUint32(end, TagChunkCount, 1)
	b = append(b, frameForTest(BlockRecordEnd, end)...)
	return b
}

func TestScanTruncatedHalfRecord(t *testing.T) {
	raw := buildHalfStream()
	res := ScanSeeker(bytes.NewReader(raw), DefaultScanOptions())
	if len(res.Records) != 2 {
		t.Fatalf("half record must not be visible; got %d records", len(res.Records))
	}
	if res.Records[0].Seq != 1 || res.Records[1].Seq != 2 {
		t.Fatalf("committed records changed: %+v", res.Records)
	}
	var foundTrunc bool
	for _, d := range res.Diagnostics {
		if d.Code == CodeTruncatedRecord {
			foundTrunc = true
			if d.ShootID != "SHOOT-HALF-TEST" {
				t.Fatalf("diagnostic missing shoot id: %+v", d)
			}
			if d.RecordSeq != 3 || d.PhotoID != "H-3" {
				t.Fatalf("diagnostic must identify half photo #3/H-3: %+v", d)
			}
			if d.OffsetStart <= 0 || d.OffsetEnd != int64(len(raw)) {
				t.Fatalf("range wrong: [%d,%d) file=%d", d.OffsetStart, d.OffsetEnd, len(raw))
			}
		}
	}
	if !foundTrunc {
		t.Fatalf("expected truncated_record diagnostic, got %+v", res.Diagnostics)
	}
}

func TestScanBadMagic(t *testing.T) {
	res := ScanSeeker(bytes.NewReader([]byte("not a psq file at all")), DefaultScanOptions())
	if len(res.Records) != 0 {
		t.Fatal("bad magic must yield no records")
	}
	d := res.Diagnostics[0]
	if d.Code != CodeBadMagic || d.OffsetStart != 0 || d.OffsetEnd != 8 {
		t.Fatalf("bad magic diagnostic wrong: %+v", d)
	}
}

func TestScanCRCDamageKeepsNeighbors(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "crc.psq")
	st := mustCreateStore(t, path, "SHOOT-CRC-TEST")
	p1 := []byte("record-one")
	p2 := bytes.Repeat([]byte("B"), 5000)
	p3 := []byte("record-three")
	o1 := addTestPhoto(t, st, 1, "C-1", p1)
	o2 := addTestPhoto(t, st, 2, "C-2", p2)
	addTestPhoto(t, st, 3, "C-3", p3)
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	// Flip a payload byte inside record #2's first data block.
	idx := -1
	for off := o2.Record.StartOffset; off+BlockHeaderSize <= int64(len(raw)); off++ {
		if bytes.Equal(raw[off:off+4], []byte(BlockMagic)) &&
			binary.LittleEndian.Uint16(raw[off+4:off+6]) == BlockData {
			idx = int(off)
			break
		}
	}
	if idx < 0 {
		t.Fatal("data block of record 2 not found")
	}
	raw[idx+BlockHeaderSize+7] ^= 0xFF
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := ScanFile(path)
	if err != nil {
		t.Fatal(err)
	}
	seqs := []uint64{}
	for _, r := range res.Records {
		seqs = append(seqs, r.Seq)
	}
	if fmt.Sprint(seqs) != "[1 3]" {
		t.Fatalf("damaged record 2 must be dropped but 1 and 3 kept, got %v", seqs)
	}
	codes := map[string]bool{}
	for _, d := range res.Diagnostics {
		codes[d.Code] = true
	}
	if !codes[CodeChecksumMismatch] || !codes[CodeRecordCorrupt] {
		t.Fatalf("expected checksum + corrupt diagnostics, got %+v", res.Diagnostics)
	}
	// Healthy neighbors still export correctly.
	a, err := OpenArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	r1, _ := a.RecordBySeq(1)
	var buf bytes.Buffer
	if err := a.ExportTo(r1, &buf); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(buf.Bytes(), p1) {
		t.Fatal("healthy record 1 corrupted by neighbor damage")
	}
	_ = o1
}

func TestScanUnknownBlockAndAnnotations(t *testing.T) {
	payload := []byte("unknown-fields-payload")
	var b []byte
	b = append(b, buildHeaderOnly("SHOOT-UNKNOWN-TEST")...)
	begin := encodeTLVUint64(nil, TagSeq, 1)
	begin = encodeTLVString(begin, TagPhotoID, "U-1")
	b = append(b, frameForTest(BlockRecordBegin, begin)...)
	annoPayload := encodeKVsForTest([]KV{
		{Key: "caption", Value: "已知"},
		{Key: "future.field", Value: "keep-me"},
		{Key: "实验说明", Value: "未知"},
	})
	b = append(b, frameForTest(BlockAnnotations, annoPayload)...)
	b = append(b, frameForTest(0x7777, []byte("mystery-block"))...)
	b = append(b, recordDataEndForTest(1, payload)...)
	res := ScanSeeker(bytes.NewReader(b), DefaultScanOptions())
	if len(res.Records) != 1 {
		t.Fatalf("unknown extensions must not kill the record: %+v", res.Diagnostics)
	}
	r := res.Records[0]
	if len(r.UnknownAnnotations) != 2 {
		t.Fatalf("want 2 unknown annotations preserved, got %+v", r.UnknownAnnotations)
	}
	wantKeys := map[string]bool{"future.field": false, "实验说明": false}
	for _, kv := range r.UnknownAnnotations {
		if _, ok := wantKeys[kv.Key]; ok {
			wantKeys[kv.Key] = kv.Value == "keep-me" || kv.Value == "未知"
		}
	}
	for k, ok := range wantKeys {
		if !ok {
			t.Fatalf("unknown annotation %s not preserved correctly", k)
		}
	}
	codes := map[string]int{}
	for _, d := range res.Diagnostics {
		codes[d.Code]++
	}
	if codes[CodeUnknownBlock] == 0 || codes[CodeUnknownAnnotation] < 2 {
		t.Fatalf("expected unknown block + 2 annotation notices, got %+v", res.Diagnostics)
	}
}

func buildHeaderOnly(shoot string) []byte {
	var b []byte
	pre := make([]byte, PreambleSize)
	copy(pre[0:8], Magic)
	binary.LittleEndian.PutUint16(pre[8:10], FormatVersion)
	b = append(b, pre...)
	hp := encodeTLVString(nil, TagShootID, shoot)
	return append(b, frameForTest(BlockShootHeader, hp)...)
}

func recordDataEndForTest(seq uint64, payload []byte) []byte {
	var b []byte
	b = append(b, frameForTest(BlockData, payload)...)
	sum := sha256.Sum256(payload)
	end := encodeTLVUint64(nil, TagPayloadSize, uint64(len(payload)))
	end = encodeTLV(end, TagPayloadSHA256, sum[:])
	end = encodeTLVUint32(end, TagChunkCount, 1)
	return append(b, frameForTest(BlockRecordEnd, end)...)
}

func encodeKVsForTest(kvs []KV) []byte {
	p, err := encodeKVs(kvs)
	if err != nil {
		panic(err)
	}
	return p
}

// ---- directory / collection resilience ------------------------------------

func TestScanDirectoryAndCollectionContinue(t *testing.T) {
	dir := t.TempDir()
	// healthy file A
	st := mustCreateStore(t, filepath.Join(dir, "a-good.psq"), "SHOOT-DIR-A")
	addTestPhoto(t, st, 1, "A-1", []byte("aaa"))
	addTestPhoto(t, st, 2, "A-2", []byte("bbb"))
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	// half file B (hand crafted)
	if err := os.WriteFile(filepath.Join(dir, "b-half.psq"), buildHalfStream(), 0o644); err != nil {
		t.Fatal(err)
	}
	// bad magic C
	if err := os.WriteFile(filepath.Join(dir, "c-bad.psq"), []byte("garbage-not-psq"), 0o644); err != nil {
		t.Fatal(err)
	}
	// healthy file D must still be processed in the same ScanDirectory call.
	st2 := mustCreateStore(t, filepath.Join(dir, "d-good.psq"), "SHOOT-DIR-D")
	addTestPhoto(t, st2, 1, "D-1", []byte("ddd"))
	if err := st2.Close(); err != nil {
		t.Fatal(err)
	}

	rep, err := ScanDirectory(dir)
	if err != nil {
		t.Fatal(err)
	}
	if rep.HealthyFiles != 2 || rep.DamagedFiles != 2 {
		t.Fatalf("counts wrong: healthy=%d damaged=%d files=%d", rep.HealthyFiles, rep.DamagedFiles, len(rep.Files))
	}
	// a-good contributes 2, b-half contributes its 2 committed records (the
	// half #3 is not visible), d-good contributes 1; c-bad contributes 0.
	if rep.Records != 5 {
		t.Fatalf("want 5 recoverable records, got %d", rep.Records)
	}
	var sawD bool
	for _, f := range rep.Files {
		if strings.HasSuffix(f.Path, "d-good.psq") {
			sawD = true
			if f.ShootID != "SHOOT-DIR-D" || len(f.Records) != 1 {
				t.Fatalf("later healthy file not scanned: %+v", f)
			}
		}
		for _, d := range f.Diagnostics {
			if d.File == "" {
				t.Fatalf("directory diagnostic must carry file path: %+v", d)
			}
		}
	}
	if !sawD {
		t.Fatal("scan did not reach the healthy file after damaged ones")
	}

	// Collection API: same process opens the directory and serves the healthy
	// shoot even though sibling files are invalid.
	coll, err := OpenCollection(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer coll.Close()
	ids := coll.ShootIDs()
	// The half-photo file still has a valid header and two committed records,
	// so the collection opens it too; only the bad-magic file is excluded.
	if fmt.Sprint(ids) != "[SHOOT-DIR-A SHOOT-DIR-D SHOOT-HALF-TEST]" {
		t.Fatalf("collection shoot ids wrong: %v", ids)
	}
	var out bytes.Buffer
	if err := coll.ExportPhoto("SHOOT-DIR-D", 1, &out); err != nil {
		t.Fatal(err)
	}
	if out.String() != "ddd" {
		t.Fatalf("collection export wrong: %q", out.String())
	}
	// Complete photos inside the half-damaged file remain queryable.
	var halfOut bytes.Buffer
	if err := coll.ExportPhoto("SHOOT-HALF-TEST", 2, &halfOut); err != nil {
		t.Fatalf("healthy record in half file must be served: %v", err)
	}
	if halfOut.Len() != 5000 || !bytes.Equal(halfOut.Bytes(), bytes.Repeat([]byte("2"), 5000)) {
		t.Fatalf("half-file record #2 bytes wrong (len=%d)", halfOut.Len())
	}
	if len(coll.Diagnostics()) == 0 {
		t.Fatal("collection should surface sibling diagnostics")
	}
}

// ---- preview middle selection ---------------------------------------------

func TestPreviewMiddle(t *testing.T) {
	if start, ok := MiddleSelection(26, 3); !ok || start != 11 {
		t.Fatalf("middle selection 26/3 = %d,%v", start, ok)
	}
	if _, ok := MiddleSelection(2, 3); ok {
		t.Fatal("n > total must fail")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "mid.psq")
	st := mustCreateStore(t, path, "SHOOT-MID")
	for seq := uint64(1); seq <= 26; seq++ {
		addTestPhoto(t, st, seq, fmt.Sprintf("MID-%03d", seq), []byte(fmt.Sprintf("payload-%03d", seq)))
	}
	if err := st.Close(); err != nil {
		t.Fatal(err)
	}
	a, err := OpenArchive(path)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	outDir := filepath.Join(dir, "preview")
	res, err := a.PreviewMiddle(3, outDir)
	if err != nil {
		t.Fatal(err)
	}
	if res.FirstSeq != 12 || res.LastSeq != 14 || len(res.Files) != 3 {
		t.Fatalf("middle three wrong: first=%d last=%d files=%d", res.FirstSeq, res.LastSeq, len(res.Files))
	}
	entries, _ := os.ReadDir(outDir)
	if len(entries) != 4 { // 3 photos + preview-manifest.json
		t.Fatalf("preview dir entries = %d, want 4", len(entries))
	}
}

// ---- random malformed input must never panic -------------------------------

func TestRandomMalformedNoPanic(t *testing.T) {
	rng := rand.New(rand.NewSource(50129))
	prefixes := [][]byte{nil, []byte(Magic), []byte(Magic + "\x01\x00\x00\x00"), []byte(BlockMagic)}
	for iter := 0; iter < 2000; iter++ {
		n := rng.Intn(600)
		b := make([]byte, n)
		rng.Read(b)
		if iter%3 == 0 {
			p := prefixes[rng.Intn(len(prefixes))]
			b = append(append([]byte{}, p...), b...)
		}
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("ScanSeeker panicked on iteration %d bytes=%x: %v", iter, previewBytes(b, 64), r)
				}
			}()
			_ = ScanSeeker(bytes.NewReader(b), DefaultScanOptions())
		}()
	}
}

func previewBytes(b []byte, n int) []byte {
	if len(b) < n {
		return b
	}
	return b[:n]
}

// FuzzScan feeds arbitrary bytes to the scanner; it must always return and
// never panic.  Seed corpus lives in testdata/fuzz (created below by the
// generator workflow / present in repo).
func FuzzScan(f *testing.F) {
	seeds := [][]byte{
		[]byte{},
		[]byte("short"),
		[]byte(Magic),
		buildHalfStream(),
	}
	for _, s := range seeds {
		f.Add(s)
	}
	f.Fuzz(func(t *testing.T, b []byte) {
		defer func() {
			if r := recover(); r != nil {
				t.Fatalf("panic on %d bytes: %v", len(b), r)
			}
		}()
		_ = ScanSeeker(bytes.NewReader(b), ScanOptions{ResyncAfterLoss: true})
	})
}

// ---- manifest seq filter ----------------------------------------------------

func TestParseSeqFilter(t *testing.T) {
	m, err := ParseSeqFilter("1-3,7,9-9")
	if err != nil {
		t.Fatal(err)
	}
	want := map[uint64]bool{1: true, 2: true, 3: true, 7: true, 9: true}
	if len(m) != len(want) {
		t.Fatalf("filter=%v", m)
	}
	for k := range want {
		if !m[k] {
			t.Fatalf("missing %d", k)
		}
	}
	if _, err := ParseSeqFilter("0-2"); err == nil {
		t.Fatal("seq 0 range must be rejected")
	}
	if _, err := ParseSeqFilter("abc"); err == nil {
		t.Fatal("garbage filter must error")
	}
}

// ---- diagnostic JSON shape sanity ------------------------------------------

func TestDiagnosticRangeJSON(t *testing.T) {
	d := Diagnostic{Code: CodeTruncatedRecord, Severity: SeverityError, File: "/tmp/x.psq",
		ShootID: "S", RecordSeq: 9, OffsetStart: 100, OffsetEnd: 999, Message: "x"}
	if !strings.Contains(d.Error(), "/tmp/x.psq") || !strings.Contains(d.Error(), "[100,999)") {
		t.Fatalf("diagnostic string wrong: %s", d.Error())
	}
}
