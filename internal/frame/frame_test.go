package frame

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestEncodeReadRoundtrip(t *testing.T) {
	f := Frame{Type: TypeOp, Seq: 42, TxID: "tx-1", OpIndex: 7, Payload: EncodeOpPayload([]byte("k"), []byte("v"))}
	raw, err := Encode(f)
	if err != nil {
		t.Fatal(err)
	}
	r := NewReader(bytes.NewReader(raw))
	got, err := r.ReadFrame()
	if err != nil {
		t.Fatal(err)
	}
	if got.Seq != 42 || got.TxID != "tx-1" || got.OpIndex != 7 || got.Type != TypeOp {
		t.Fatalf("decoded frame mismatch: %+v", got)
	}
	k, v, err := DecodeOpPayload(got.Payload)
	if err != nil || string(k) != "k" || string(v) != "v" {
		t.Fatalf("op payload = %q %q err=%v", k, v, err)
	}
	if _, err := r.ReadFrame(); err != nil {
		// expect EOF
		if err.Error() != "EOF" {
			t.Fatalf("expected EOF, got %v", err)
		}
	}
}

func TestScanTruncatedTail(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "log")
	var blocks [][]byte
	for i := 0; i < 5; i++ {
		raw, err := Encode(Frame{Type: TypeOp, Seq: uint64(i + 1), TxID: "t", OpIndex: uint32(i), Payload: []byte{byte(i)}})
		if err != nil {
			t.Fatal(err)
		}
		blocks = append(blocks, raw)
	}
	var full bytes.Buffer
	for _, b := range blocks {
		full.Write(b)
	}
	if err := os.WriteFile(path, full.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	frames, tail, err := ScanFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(frames) != 5 {
		t.Fatalf("frames=%d want 5", len(frames))
	}
	if tail != int64(full.Len()) {
		t.Fatalf("tail=%d size=%d", tail, full.Len())
	}

	// Cut 9 bytes off the end (inside the last frame's CRC/tail).
	cut := full.Bytes()[:full.Len()-9]
	if err := os.WriteFile(path, cut, 0o644); err != nil {
		t.Fatal(err)
	}
	frames, tail, err = ScanFile(path)
	if err != nil {
		t.Fatalf("scan with torn tail should not error: %v", err)
	}
	if len(frames) != 4 {
		t.Fatalf("after tear frames=%d want 4 (last torn frame dropped)", len(frames))
	}
	if tail != frames[3].Offset+int64(len(frames[3].Raw)) {
		t.Fatalf("truncation point %d not after last good frame %d", tail, frames[3].Offset+int64(len(frames[3].Raw)))
	}
}

func TestScanBadCRCFails(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "log")
	raw, _ := Encode(Frame{Type: TypeOp, Seq: 1, TxID: "t", Payload: []byte("abc")})
	raw[len(raw)-1] ^= 0xff // corrupt CRC byte
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, _, err := ScanFile(path); err == nil {
		t.Fatal("expected CRC corruption error")
	}
}

func TestCommitDigestCodec(t *testing.T) {
	digest := bytes.Repeat([]byte{0x7f}, 32)
	p, err := EncodeCommit(3, digest)
	if err != nil {
		t.Fatal(err)
	}
	n, got, err := DecodeCommit(p)
	if err != nil || n != 3 || !bytes.Equal(got[:], digest) {
		t.Fatalf("commit codec mismatch n=%d digest=%x err=%v", n, got, err)
	}
}
