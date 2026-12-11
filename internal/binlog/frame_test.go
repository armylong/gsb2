package binlog

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAppendReadRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "log")
	w, err := OpenWriter(path, dir)
	if err != nil {
		t.Fatal(err)
	}
	want := []Frame{
		{Type: FrameAddTable, Seq: 1, Payload: []byte("alpha")},
		{Type: FrameCommit, Seq: 2, TxnID: TxnID{1, 2, 3}, Payload: []byte("beta")},
		{Type: FramePin, Seq: 3, Payload: []byte("gamma")},
	}
	for _, f := range want {
		if err := w.Append(f); err != nil {
			t.Fatal(err)
		}
	}
	if err := w.Sync(); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}

	res, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if res.Torn || len(res.Frames) != 3 {
		t.Fatalf("torn=%v frames=%d", res.Torn, len(res.Frames))
	}
	for i, f := range res.Frames {
		if f.Type != want[i].Type || f.Seq != want[i].Seq || string(f.Payload) != string(want[i].Payload) {
			t.Fatalf("frame %d mismatch: %+v", i, f)
		}
	}
	if res.Frames[1].TxnID != (TxnID{1, 2, 3}) {
		t.Fatal("txn id lost")
	}
}

func TestTornTailDetectedAndTruncated(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "log")
	w, _ := OpenWriter(path, dir)
	if err := w.Append(Frame{Type: FrameCommit, Seq: 1, Payload: []byte("complete")}); err != nil {
		t.Fatal(err)
	}
	if err := w.Sync(); err != nil {
		t.Fatal(err)
	}
	if err := w.Append(Frame{Type: FramePin, Seq: 2, Payload: make([]byte, 50)}); err != nil {
		t.Fatal(err)
	}
	if err := w.Flush(); err != nil {
		t.Fatal(err)
	}
	w.Close()

	// 砍掉最后一帧的一部分，制造尾部半帧。
	info, _ := os.Stat(path)
	if err := os.Truncate(path, info.Size()-13); err != nil {
		t.Fatal(err)
	}
	res, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if !res.Torn || len(res.Frames) != 1 || res.Frames[0].Seq != 1 {
		t.Fatalf("torn=%v frames=%d", res.Torn, len(res.Frames))
	}

	// 截断后重开追加，新帧紧接完整帧，再次读取干净。
	w2, err := OpenWriter(path, dir)
	if err != nil {
		t.Fatal(err)
	}
	if err := w2.TruncateTail(res.ValidSize); err != nil {
		t.Fatal(err)
	}
	if err := w2.Append(Frame{Type: FrameUnpin, Seq: 9, Payload: []byte("x")}); err != nil {
		t.Fatal(err)
	}
	w2.Sync()
	w2.Close()
	res2, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if res2.Torn || len(res2.Frames) != 2 || res2.Frames[1].Seq != 9 {
		t.Fatalf("reappend result wrong: %+v", res2)
	}
}

func TestPhysicalReorderRecoveredBySeq(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "log")
	w, _ := OpenWriter(path, dir)
	frames := []Frame{
		{Type: FrameAddTable, Seq: 1, Payload: []byte("a")},
		{Type: FrameCommit, Seq: 2, Payload: []byte("b")},
		{Type: FramePin, Seq: 3, Payload: []byte("c")},
		{Type: FrameCommit, Seq: 4, Payload: []byte("d")},
	}
	for _, f := range frames {
		_ = w.Append(f)
	}
	w.Sync()
	w.Close()

	raw, _ := os.ReadFile(path)
	// 按帧切分后逆序写回。
	var pieces [][]byte
	off := 0
	for off < len(raw) {
		plen := int(uint32(raw[off+29])<<24 | uint32(raw[off+30])<<16 |
			uint32(raw[off+31])<<8 | uint32(raw[off+32]))
		end := off + headerSize + plen + footerSize
		pieces = append(pieces, raw[off:end])
		off = end
	}
	out := make([]byte, 0, len(raw))
	for i := len(pieces) - 1; i >= 0; i-- {
		out = append(out, pieces[i]...)
	}
	if err := os.WriteFile(path, out, 0o644); err != nil {
		t.Fatal(err)
	}
	res, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	for i, f := range res.Frames {
		if f.Seq != uint64(i+1) {
			t.Fatalf("frame %d has seq %d", i, f.Seq)
		}
	}
}

func TestCorruptionBeyondTailRejected(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "log")
	w, _ := OpenWriter(path, dir)
	_ = w.Append(Frame{Type: FrameCommit, Seq: 1, Payload: []byte("aaaaaaaaaaaaaaaa")})
	_ = w.Append(Frame{Type: FrameCommit, Seq: 2, Payload: []byte("bbbbbbbbbbbbbbbb")})
	w.Sync()
	w.Close()

	raw, _ := os.ReadFile(path)
	// 破坏第一帧（非尾部）的一个载荷字节，必须报 ErrCorrupt 而非静默截断。
	raw[headerSize+2] ^= 0xFF
	if err := os.WriteFile(path, raw, 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Read(path); err == nil {
		t.Fatal("expected corruption error")
	}
}
