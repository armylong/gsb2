package mosaic

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// Requirement 4: a row at the documented width cap with complete data is
// read end to end, including the far-end cell and a region at the edge.
func TestLongRowAtWidthCap(t *testing.T) {
	const W32 = MaxDimension // 1,000,000
	const W = int64(W32)
	cells := make([]uint32, W32)
	for i := range cells {
		if i%97 == 0 {
			cells[i] = 0 // transparent
		} else {
			cells[i] = uint32(i%250) + 1
		}
	}
	pkg := &Package{Images: []*Image{{Width: W32, Height: 1, Cells: cells}}}
	path := writeTestPackage(t, pkg)

	rep, _, err := ScanPath(path, ScanOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if !rep.OK() || rep.Frames[0].RowCount != 1 {
		t.Fatalf("百万格长行扫描异常: %+v", rep.Frames[0])
	}

	// Single far-end cell.
	var one bytes.Buffer
	if _, err := ExtractPath(path, 1, Region{X0: W - 1, Y0: 0, W: 1, H: 1}, FormatRaw, &one); err != nil {
		t.Fatal(err)
	}
	if got := binary.LittleEndian.Uint32(one.Bytes()); got != cells[W32-1] {
		t.Fatalf("末端编号 = %d, want %d", got, cells[W32-1])
	}

	// Edge strip of 10 cells matches.
	var strip bytes.Buffer
	if _, err := ExtractPath(path, 1, Region{X0: W - 10, Y0: 0, W: 10, H: 1}, FormatRaw, &strip); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 10; i++ {
		if got := binary.LittleEndian.Uint32(strip.Bytes()[i*4:]); got != cells[int(W32)-10+i] {
			t.Fatalf("边缘第 %d 格不符", i)
		}
	}
}

// A height near the cap with one column: one million tiny rows must parse.
func TestTallImageAtHeightCap(t *testing.T) {
	const H32 = MaxDimension
	const H = int64(H32)
	cells := make([]uint32, H32) // width 1
	for y := range cells {
		cells[y] = uint32(y%19) + 1
	}
	pkg := &Package{Images: []*Image{{Width: 1, Height: H32, Cells: cells}}}
	path := writeTestPackage(t, pkg)

	rep, _, err := ScanPath(path, ScanOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if !rep.OK() || rep.Frames[0].RowCount != int(H32) {
		t.Fatalf("百万行高图扫描异常 rows=%d err=%v", rep.Frames[0].RowCount, err)
	}
	var last bytes.Buffer
	if _, err := ExtractPath(path, 1, Region{X0: 0, Y0: H - 1, W: 1, H: 1}, FormatRaw, &last); err != nil {
		t.Fatal(err)
	}
	if got := binary.LittleEndian.Uint32(last.Bytes()); got != cells[H32-1] {
		t.Fatalf("最后一行编号 = %d want %d", got, cells[H32-1])
	}
}

// Shortest possible image with a full-range tile id (5-byte varint).
func TestShortestRowMaxTileID(t *testing.T) {
	pkg := &Package{Images: []*Image{{Width: 1, Height: 1, Cells: []uint32{^uint32(0)}}}}
	path := writeTestPackage(t, pkg)
	got, err := ReadPackageFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if got.Images[0].Cell(0, 0) != ^uint32(0) {
		t.Fatalf("最大 uint32 编号往返失败: %d", got.Images[0].Cell(0, 0))
	}
}

// Gross declarations are rejected at the header/row gate before any
// proportional allocation.
func TestGrossDeclarationsRejectedBeforeMemory(t *testing.T) {
	dir := t.TempDir()

	mkPkg := func(name string, frame []byte) string {
		p := filepath.Join(dir, name)
		if err := os.WriteFile(p, append(buildPackageHeader(FormatV2), frame...), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}

	// Width far above cap, valid header CRC.
	f := assembleFrame(FrameHeader{Width: 0xFFFFFFFE, Height: 1, Encoding: EncUVarint,
		PatchLayout: PatchLayoutAbsent, DeclaredRows: 1}, nil)
	rep, _, err := ScanPath(mkPkg("w.mpk", f), ScanOptions{})
	if err != nil {
		t.Fatalf("帧级超限应进入报告而非整体失败: %v", err)
	}
	bad := findFrame(rep, 1)
	if bad == nil || bad.Err == nil || bad.Err.Code != CodeLimit || bad.Err.Segment != SegImageHeader {
		t.Fatalf("超大宽度诊断错误: %+v", bad)
	}

	// Height far above cap.
	f = assembleFrame(FrameHeader{Width: 1, Height: 0xFFFFFFFF, Encoding: EncUVarint,
		PatchLayout: PatchLayoutAbsent, DeclaredRows: 0xFFFFFFFF}, nil)
	rep, _, err = ScanPath(mkPkg("h.mpk", f), ScanOptions{})
	if err != nil {
		t.Fatalf("帧级超限应进入报告而非整体失败: %v", err)
	}
	bad = findFrame(rep, 1)
	if bad == nil || bad.Err == nil || bad.Err.Code != CodeLimit {
		t.Fatalf("超大高度声明应报 declared-limit, got %+v", bad)
	}

	// Spec parser applies the same cap.
	if _, err := ParseSpecs("2000000x1"); err == nil {
		t.Fatal("ParseSpecs 应拒绝超上限尺寸")
	}
	if _, err := ParseSpecs("1x1000001"); err == nil {
		t.Fatal("ParseSpecs 应拒绝超上限高度")
	}
}

// Old binary version 1 (rows only, no patch section) reads and rewrites to
// the current format with identical final grids.
func TestOldBinaryV1Readback(t *testing.T) {
	dir := generateExamplesIn(t)
	path := filepath.Join(dir, "cases", "old-v1.mpk")

	rep, _, err := ScanPath(path, ScanOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if rep.Version != FormatV1 || !rep.OK() || len(rep.Frames) != 2 {
		t.Fatalf("v1 包扫描异常: version=%d ok=%v frames=%d", rep.Version, rep.OK(), len(rep.Frames))
	}

	// Extract both images from the v1 file.
	var b1, b2 bytes.Buffer
	if _, err := ExtractPath(path, 1, Region{}, FormatRaw, &b1); err != nil {
		t.Fatal(err)
	}
	if _, err := ExtractPath(path, 2, Region{}, FormatRaw, &b2); err != nil {
		t.Fatal(err)
	}
	want1 := []uint32{1, 2, 0, 4, 5, 6, 0, 8, 9, 10, 11, 12, 13, 14, 15}
	want2 := []uint32{0, 0, 7, 8, 0, 0}
	if got := rawCells(t, &b1, 5, 3); !slices.Equal(got, want1) {
		t.Fatalf("v1 第1幅: %v want %v", got, want1)
	}
	if got := rawCells(t, &b2, 3, 2); !slices.Equal(got, want2) {
		t.Fatalf("v1 第2幅: %v want %v", got, want2)
	}

	// Rewrite to v2 and compare fingerprints.
	rewrite := filepath.Join(dir, "v1-to-v2.mpk")
	vr, err := VerifyPath(path, rewrite)
	if err != nil {
		t.Fatal(err)
	}
	if !vr.OK {
		t.Fatalf("v1->v2 校对失败: %s", FormatVerifyText(vr))
	}
	rrep, hashes, err := FingerprintPath(rewrite)
	if err != nil {
		t.Fatal(err)
	}
	if rrep.Version != FormatV2 {
		t.Fatalf("重写包版本应为 2, got %d", rrep.Version)
	}
	for i, ir := range vr.Images {
		if hashes[i] != ir.FinalSHA256 {
			t.Fatalf("v1 新旧版本回读指纹不一致 (image %d)", i+1)
		}
	}
}
