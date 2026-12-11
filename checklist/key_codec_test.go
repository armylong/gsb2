package checklist

import (
	"bytes"
	"testing"
)

func TestFrameKeyCanonicalOrder(t *testing.T) {
	cases := []FrameKey{
		{Station: "AST", Date: "2026-12-11", Frame: 1},
		{Station: "AST", Date: "2026-12-11", Frame: 2},
		{Station: "AST", Date: "2026-12-11", Frame: 10},
		{Station: "AST", Date: "2026-12-11", Frame: 100},
		{Station: "AST", Date: "2026-12-12", Frame: 1},
		{Station: "BHT", Date: "2026-12-11", Frame: 1},
	}
	prev := ""
	for _, k := range cases {
		c := k.Canonical()
		if c <= prev {
			t.Fatalf("order violated: %q after %q (%+v)", c, prev, k)
		}
		back, err := ParseCanonical(c)
		if err != nil || back != k {
			t.Fatalf("roundtrip %q: %+v err=%v", c, back, err)
		}
		prev = c
	}
	if err := (FrameKey{Station: "A\x00", Date: "2026-12-11", Frame: 1}).Validate(); err == nil {
		t.Fatal("expected validation error for control char station")
	}
	if err := (FrameKey{Station: "A", Date: "12/11/2026", Frame: 1}).Validate(); err == nil {
		t.Fatal("expected date validation error")
	}
	if err := (FrameKey{Station: "A", Date: "2026-12-11", Frame: -1}).Validate(); err == nil {
		t.Fatal("expected negative frame error")
	}
}

func TestCursorTokenBound(t *testing.T) {
	p := cursorPayload{V: "V-000003", A: FrameKey{Station: "A", Date: "2026-01-01", Frame: 42}.Canonical(), S: 9, Sc: "A\x1f2026-01-01\x1f"}
	tok := encodeCursor(p)
	got, err := decodeCursor(tok)
	if err != nil {
		t.Fatal(err)
	}
	if got != p {
		t.Fatalf("cursor roundtrip %+v != %+v", got, p)
	}
	if _, err := decodeCursor("ac1.not-base64!"); err == nil {
		t.Fatal("expected bad cursor error")
	}
	if _, err := decodeCursor("garbage"); err == nil {
		t.Fatal("expected prefix error")
	}
}

func TestFrameCodecRoundTripAndCRC(t *testing.T) {
	c := Cell{
		Key: FrameKey{Station: "ST", Date: "2026-12-11", Frame: 7}.Canonical(),
		Seq: 42, BornSeq: 1, Op: 'c', Flags: cellFlagFocus,
		Focus: 1.25, FState: uint8(FocusCorrected), FNote: "tweaked",
		Reason:    "dew",
		StatusSeq: 3, StatusGrp: "night", StatusReq: "r-n",
		FocusSeq: 42, FocusGrp: "dayB", FocusReq: "r-c",
	}
	cb := encodeCell(c)
	got, err := decodeCell(cb)
	if err != nil {
		t.Fatal(err)
	}
	if got != c {
		t.Fatalf("cell roundtrip mismatch:\n got %+v\nwant %+v", got, c)
	}

	txn := dataTxn{RequestID: "req-1", Group: "g1", Kind: 'v', Cells: []Cell{c, c}}
	payload := encodeDataTxn(txn)
	back, err := decodeDataTxn(payload)
	if err != nil {
		t.Fatal(err)
	}
	if back.RequestID != "req-1" || len(back.Cells) != 2 || back.Kind != 'v' {
		t.Fatalf("txn roundtrip: %+v", back)
	}

	frame := encodeFrame(frameKindData, 7, payload)
	fr, err := readFrameAt(bytes.NewReader(frame), 0)
	if err != nil {
		t.Fatal(err)
	}
	if fr.seq != 7 || !bytes.Equal(fr.payload, payload) || fr.end != int64(len(frame)) {
		t.Fatalf("frame decode wrong: %+v", fr)
	}

	// Flip a payload byte -> checksum failure.
	bad := append([]byte(nil), frame...)
	bad[frameHeaderLen+5] ^= 0xff
	if _, err := readFrameAt(bytes.NewReader(bad), 0); err == nil {
		t.Fatal("expected checksum error after byte flip")
	}
	// Truncated frame -> error.
	if _, err := readFrameAt(bytes.NewReader(frame[:len(frame)-10]), 0); err == nil {
		t.Fatal("expected truncation error")
	}
}

func TestBlockIndexCodec(t *testing.T) {
	idx := []blockIndex{
		{firstKey: "a", offset: 10, payloadLen: 100, count: 3},
		{firstKey: "b\x1fx", offset: 110, payloadLen: 200, count: 5},
	}
	blob := encodeBlockIndex(idx)
	got, err := decodeBlockIndex(blob)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[1] != idx[1] {
		t.Fatalf("index roundtrip %+v", got)
	}
}
