package store

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWALTornTailTruncationAndAppend(t *testing.T) {
	dir := t.TempDir()
	walDir := filepath.Join(dir, "wal")
	if err := os.MkdirAll(walDir, 0o755); err != nil {
		t.Fatal(err)
	}
	seg := filepath.Join(walDir, segmentName(1))

	rec1 := &Record{Seq: 1, BizID: "T-1", Kind: KindTransfer, CreatedAt: time.Now(),
		Ops: []Op{{Loc: "A", Delta: -1}, {Loc: "B", Delta: 1}}}
	rec2 := &Record{Seq: 2, BizID: "R-1", Kind: KindReversal, RefBizID: "T-1", CreatedAt: time.Now(),
		Ops: []Op{{Loc: "A", Delta: 1}, {Loc: "B", Delta: -1}}}
	f1 := encodeFrame(encodeRecord(rec1))
	f2 := encodeFrame(encodeRecord(rec2))

	// A fully written prefix followed by a half-written third frame whose
	// length header promises far more payload than is present.
	partial := []byte(walMagic)
	partial = append(partial, walFrameVer)
	partial = appendU32(partial, 4096) // claimed payload length
	partial = appendU32(partial, 0xdeadbeef)
	partial = append(partial, []byte("half")...)

	raw := append(append(append([]byte{}, f1...), f2...), partial...)
	if err := os.WriteFile(seg, raw, 0o644); err != nil {
		t.Fatal(err)
	}

	recs, err := RecoverWAL(walDir)
	if err != nil {
		t.Fatalf("RecoverWAL: %v", err)
	}
	if len(recs) != 2 {
		t.Fatalf("recovered %d records, want 2", len(recs))
	}
	if recs[0].BizID != "T-1" || recs[1].BizID != "R-1" {
		t.Fatalf("unexpected records: %+v %+v", recs[0], recs[1])
	}
	st, err := os.Stat(seg)
	if err != nil {
		t.Fatal(err)
	}
	wantSize := int64(len(f1) + len(f2))
	if st.Size() != wantSize {
		t.Fatalf("torn tail not truncated: size=%d want %d", st.Size(), wantSize)
	}

	// After repair the segment is appendable and new records recover.
	w, err := OpenWALForWrite(walDir, recs)
	if err != nil {
		t.Fatal(err)
	}
	rec3 := &Record{Seq: 3, BizID: "T-2", Kind: KindTransfer, CreatedAt: time.Now(),
		Ops: []Op{{Loc: "A", Delta: -2}, {Loc: "C", Delta: 2}}}
	if err := w.AppendFrames(encodeFrame(encodeRecord(rec3)), 3, 3); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	recs2, err := RecoverWAL(walDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs2) != 3 || recs2[2].Seq != 3 {
		t.Fatalf("after append recovered %d records: %+v", len(recs2), recs2)
	}
}

func TestWALBadCRCTailRepaired(t *testing.T) {
	dir := t.TempDir()
	walDir := filepath.Join(dir, "wal")
	_ = os.MkdirAll(walDir, 0o755)
	seg := filepath.Join(walDir, segmentName(1))
	rec := &Record{Seq: 1, BizID: "seed", Kind: KindSeed,
		Ops: []Op{{Loc: "A", Delta: 100}}}
	frame := encodeFrame(encodeRecord(rec))
	// Corrupt one payload byte of a second full-looking frame: CRC must fail
	// and the invalid tail must be cut.
	bad := append([]byte{}, frame...)
	bad[walHeaderSize+3] ^= 0xff
	good := append([]byte{}, frame...)
	if err := os.WriteFile(seg, append(good, bad...), 0o644); err != nil {
		t.Fatal(err)
	}
	recs, err := RecoverWAL(walDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(recs) != 1 {
		t.Fatalf("want 1 good record after CRC-tail repair, got %d", len(recs))
	}
}

func TestCheckpointEncodeDecodeRoundTrip(t *testing.T) {
	cp := &CheckpointData{
		Seq:     42,
		Horizon: 7,
		Locs: []CheckpointLoc{
			{ID: "L00001", Versions: []Version{{Seq: 1, Bal: 100}, {Seq: 40, Bal: 90}}},
			{ID: "L00000", Versions: []Version{{Seq: 1, Bal: 50}}}, // unsorted input stays as encoded order? encoder writes given order
		},
	}
	raw := encodeCheckpoint(cp)
	got, err := decodeCheckpoint(raw)
	if err != nil {
		t.Fatal(err)
	}
	if got.Seq != 42 || got.Horizon != 7 || len(got.Locs) != 2 {
		t.Fatalf("bad header: %+v", got)
	}
	if got.Locs[0].ID != "L00001" || len(got.Locs[0].Versions) != 2 ||
		got.Locs[0].Versions[1].Bal != 90 {
		t.Fatalf("bad loc0: %+v", got.Locs[0])
	}
	// Corrupt trailer CRC detection.
	bad := append([]byte{}, raw...)
	bad[len(bad)-1] ^= 0xff
	if _, err := decodeCheckpoint(bad); err == nil {
		t.Fatal("expected CRC error for corrupted checkpoint")
	}
}

func TestBalanceAtChainBinarySearch(t *testing.T) {
	vs := []Version{{Seq: 1, Bal: 10}, {Seq: 2, Bal: 8}, {Seq: 5, Bal: 12}}
	cases := []struct {
		seq int64
		bal int64
		ok  bool
	}{
		{0, 0, false},
		{1, 10, true},
		{2, 8, true},
		{3, 8, true},
		{4, 8, true},
		{5, 12, true},
		{99, 12, true}, // caller guards high-water mark
	}
	for _, c := range cases {
		got, ok := balanceAtChainOK(vs, uint64(c.seq))
		if got != c.bal || ok != c.ok {
			t.Errorf("seq %d: got (%d,%v), want (%d,%v)", c.seq, got, ok, c.bal, c.ok)
		}
	}
	if upperBoundSeq(vs, 3) != 2 {
		t.Errorf("upperBoundSeq(3) = %d want 2", upperBoundSeq(vs, 3))
	}
}
