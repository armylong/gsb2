package mosaic

import (
	"bytes"
	"encoding/binary"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// --- helpers -------------------------------------------------------------

func writeTestPackage(t *testing.T, pkg *Package) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "test.mpk")
	f, err := os.Create(path)
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if err := WritePackage(f, pkg); err != nil {
		f.Close()
		t.Fatalf("WritePackage: %v", err)
	}
	if err := f.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	return path
}

func rawCells(t *testing.T, buf *bytes.Buffer, w, h int) []uint32 {
	t.Helper()
	if buf.Len() != w*h*4 {
		t.Fatalf("raw output %d bytes, want %d (region %dx%d)", buf.Len(), w*h*4, w, h)
	}
	out := make([]uint32, w*h)
	for i := range out {
		out[i] = binary.LittleEndian.Uint32(buf.Bytes()[i*4:])
	}
	return out
}

func gridOf(rows ...[]uint32) []uint32 {
	var g []uint32
	for _, r := range rows {
		g = append(g, r...)
	}
	return g
}

// --- requirement 1 & 2: round trip, determinism, patch last-wins ----------

func TestRoundTripDeterminismAndPatchOrder(t *testing.T) {
	base1 := gridOf(
		[]uint32{1, 2, 0, 4, 5, 6},
		[]uint32{7, 8, 9, 10, 0, 12},
		[]uint32{13, 14, 15, 16, 17, 18},
		[]uint32{0, 20, 21, 22, 23, 0},
	)
	// Expected final grid of image 1:
	//  (0,0) base 1 -> patch color 7
	//  (2,1) base 9 -> patch 9 -> patch 3 (last valid wins)
	//  (9,9) out of range -> ignored
	want1 := gridOf(
		[]uint32{7, 2, 0, 4, 5, 6},
		[]uint32{7, 8, 3, 10, 0, 12},
		[]uint32{13, 14, 15, 16, 17, 18},
		[]uint32{0, 20, 21, 22, 23, 0},
	)
	base2 := gridOf(
		[]uint32{1, 0, 3},
		[]uint32{4, 5, 6},
		[]uint32{7, 0, 9},
	)
	want2 := gridOf(
		[]uint32{1, 0, 3},
		[]uint32{4, 8, 6}, // patch (1,1)=8 over base 5
		[]uint32{7, 0, 9},
	)
	base3 := gridOf(
		[]uint32{25, 26, 0, 28},
		[]uint32{0, 30, 31, 0},
	)
	pkg := &Package{Version: FormatV2, Images: []*Image{
		{Width: 6, Height: 4, Cells: base1, Patches: []Patch{
			{X: 2, Y: 1, Color: 9},
			{X: 2, Y: 1, Color: 3},
			{X: 0, Y: 0, Color: 7},
			{X: 9, Y: 9, Color: 5}, // invalid: outside image
		}},
		{Width: 3, Height: 3, Cells: base2, Patches: []Patch{{X: 1, Y: 1, Color: 8}}},
		{Width: 4, Height: 2, Cells: base3},
	}}

	// Same input generated repeatedly -> byte-identical output.
	b1, err := WritePackageBytes(pkg)
	if err != nil {
		t.Fatal(err)
	}
	b2, err := WritePackageBytes(pkg)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(b1, b2) {
		t.Fatal("重复生成的包字节不一致")
	}

	path := writeTestPackage(t, pkg)
	got, err := ReadPackageFile(path)
	if err != nil {
		t.Fatalf("ReadPackageFile: %v", err)
	}
	if len(got.Images) != 3 {
		t.Fatalf("图像数 = %d, want 3", len(got.Images))
	}
	for i, im := range got.Images {
		want := [][]uint32{want1, want2, base3}[i]
		if !slices.Equal(im.FinalGrid(), want) {
			t.Fatalf("第%d幅终格不一致\n got=%v\nwant=%v", i+1, im.FinalGrid(), want)
		}
		// Base cells and patch records survive the binary round trip.
		base := [][]uint32{base1, base2, base3}[i]
		if !slices.Equal(im.Cells, base) {
			t.Fatalf("第%d幅底图编号在读写后改变", i+1)
		}
	}
	if len(got.Images[0].Patches) != 4 {
		t.Fatalf("换色记录数 = %d, want 4（含越界记录，语义层忽略）", len(got.Images[0].Patches))
	}

	// Canonical rewrite of the read-back package is byte-stable and equal
	// to a fresh encode of the original input.
	rewritten, err := WritePackageBytes(got)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(rewritten, b1) {
		t.Fatal("回读再生成与首次生成的字节不一致（新旧版本回读稳定性）")
	}

	// Scan report flags the out-of-range patch as a warning, not failure.
	rep, _, err := ScanPath(path, ScanOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if !rep.OK() {
		t.Fatalf("合法包扫描不应有损坏帧: %+v", rep.Frames)
	}
	if len(rep.Warnings) != 1 || rep.Warnings[0].Image != 1 {
		t.Fatalf("越界换色应有 1 条第1幅警告，got %+v", rep.Warnings)
	}
}

// --- requirement 2: single image / region extraction --------------------

func TestExtractRegionOnlyRequestedSurface(t *testing.T) {
	cells := gridOf(
		[]uint32{1, 2, 3, 4, 5},
		[]uint32{6, 7, 8, 9, 10},
		[]uint32{11, 12, 13, 14, 15},
	)
	pkg := &Package{Images: []*Image{{Width: 5, Height: 3, Cells: cells, Patches: []Patch{
		{X: 2, Y: 1, Color: 99}, // inside region x[1,4) y[0,2): cell (2,1)
		{X: 0, Y: 2, Color: 77}, // outside region
	}}}}
	path := writeTestPackage(t, pkg)

	// Whole image raw: exactly 5*3*4 bytes and patched values.
	var full bytes.Buffer
	res, err := ExtractPath(path, 1, Region{}, FormatRaw, &full)
	if err != nil {
		t.Fatal(err)
	}
	if res.RowsWritten != 3 || full.Len() != 60 {
		t.Fatalf("整幅提取异常: rows=%d bytes=%d", res.RowsWritten, full.Len())
	}
	got := rawCells(t, &full, 5, 3)
	want := append([]uint32(nil), cells...)
	want[1*5+2] = 99
	want[2*5+0] = 77
	if !slices.Equal(got, want) {
		t.Fatalf("整幅终格错误: %v want %v", got, want)
	}

	// Sub-region [1,0)+3x2: only that surface, patch (2,1) applied,
	// patch (0,2) excluded.
	var reg bytes.Buffer
	res, err = ExtractPath(path, 1, Region{X0: 1, Y0: 0, W: 3, H: 2}, FormatRaw, &reg)
	if err != nil {
		t.Fatal(err)
	}
	if res.RowsWritten != 2 {
		t.Fatalf("区域行数 = %d, want 2", res.RowsWritten)
	}
	gotReg := rawCells(t, &reg, 3, 2)
	wantReg := []uint32{
		2, 3, 4,
		7, 99, 9,
	}
	if !slices.Equal(gotReg, wantReg) {
		t.Fatalf("区域结果错误: %v want %v", gotReg, wantReg)
	}

	// Text region has exactly 2 lines.
	var txt bytes.Buffer
	if _, err := ExtractPath(path, 1, Region{X0: 1, Y0: 1, W: 2, H: 1}, FormatText, &txt); err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimRight(txt.String(), "\n"), "\n")
	if len(lines) != 1 || lines[0] != "7 99" {
		t.Fatalf("文本区域输出错误: %q", txt.String())
	}

	// Out-of-range region is a structured bad-region error.
	if _, err := ExtractPath(path, 1, Region{X0: 4, Y0: 0, W: 2, H: 1}, FormatRaw, &bytes.Buffer{}); err == nil {
		t.Fatal("越界区域应当报错")
	} else if pe := AsError(err); pe == nil || pe.Code != CodeRegion {
		t.Fatalf("应为 bad-region 错误, got %v", err)
	}
}

// Patch state must never leak from one image into the next.
func TestPatchesDoNotLeakBetweenImages(t *testing.T) {
	pkg := &Package{Images: []*Image{
		{Width: 2, Height: 2, Cells: []uint32{1, 2, 3, 4}, Patches: []Patch{{X: 0, Y: 0, Color: 99}}},
		{Width: 2, Height: 2, Cells: []uint32{1, 2, 3, 4}}, // same coords, no patches
		{Width: 3, Height: 1, Cells: []uint32{5, 5, 5}, Patches: []Patch{{X: 2, Y: 0, Color: 0}}},
	}}
	path := writeTestPackage(t, pkg)

	var b1 bytes.Buffer
	if _, err := ExtractPath(path, 1, Region{}, FormatRaw, &b1); err != nil {
		t.Fatal(err)
	}
	if got := rawCells(t, &b1, 2, 2); got[0] != 99 {
		t.Fatalf("第1幅换色未生效: %v", got)
	}
	var b2 bytes.Buffer
	if _, err := ExtractPath(path, 2, Region{}, FormatRaw, &b2); err != nil {
		t.Fatal(err)
	}
	if got := rawCells(t, &b2, 2, 2); !slices.Equal(got, []uint32{1, 2, 3, 4}) {
		t.Fatalf("上一幅换色串到了第2幅: %v", got)
	}
	var b3 bytes.Buffer
	if _, err := ExtractPath(path, 3, Region{}, FormatRaw, &b3); err != nil {
		t.Fatal(err)
	}
	if got := rawCells(t, &b3, 3, 1); !slices.Equal(got, []uint32{5, 5, 0}) {
		t.Fatalf("第3幅换透明格失败: %v", got)
	}
}

// --- text dialect --------------------------------------------------------

func TestLegacyTextDialectImportExportStable(t *testing.T) {
	dir := t.TempDir()
	txtPath := filepath.Join(dir, "legacy.txt")
	if err := os.WriteFile(txtPath, []byte(LegacySampleText), 0o644); err != nil {
		t.Fatal(err)
	}
	mpk1 := filepath.Join(dir, "a.mpk")
	rf, _ := os.Open(txtPath)
	wf, _ := os.Create(mpk1)
	rep, err := ImportText(rf, wf)
	rf.Close()
	wf.Close()
	if err != nil {
		t.Fatalf("ImportText: %v", err)
	}
	if rep.Images != 3 || rep.Rows != 4+3+2 || rep.Patches != 4+1 {
		t.Fatalf("导入统计异常: %+v", rep)
	}

	// Re-import the same text -> byte-identical package.
	mpk1b := filepath.Join(dir, "a2.mpk")
	rf2, _ := os.Open(txtPath)
	wf2, _ := os.Create(mpk1b)
	if _, err := ImportText(rf2, wf2); err != nil {
		t.Fatal(err)
	}
	rf2.Close()
	wf2.Close()
	d1, _ := os.ReadFile(mpk1)
	d2, _ := os.ReadFile(mpk1b)
	if !bytes.Equal(d1, d2) {
		t.Fatal("同一文本重复导入的包字节不一致")
	}

	pkg1, err := ReadPackageFile(mpk1)
	if err != nil {
		t.Fatal(err)
	}
	wantImg1 := []uint32{7, 2, 0, 4, 5, 6, 7, 8, 3, 10, 0, 12, 13, 14, 15, 16, 17, 18, 0, 20, 21, 22, 23, 0}
	if !slices.Equal(pkg1.Images[0].FinalGrid(), wantImg1) {
		t.Fatalf("文本样例第1幅终格错误: %v", pkg1.Images[0].FinalGrid())
	}

	// Export final text, re-import, and compare every final grid.
	var exported bytes.Buffer
	if _, err := ExportPath(mpk1, &exported, "final"); err != nil {
		t.Fatal(err)
	}
	mpk2 := filepath.Join(dir, "reimport.mpk")
	wf3, _ := os.Create(mpk2)
	if _, err := ImportText(strings.NewReader(exported.String()), wf3); err != nil {
		wf3.Close()
		t.Fatalf("回导导出文本失败: %v\n--- text ---\n%s", err, exported.String())
	}
	wf3.Close()
	pkg2, err := ReadPackageFile(mpk2)
	if err != nil {
		t.Fatal(err)
	}
	if len(pkg2.Images) != len(pkg1.Images) {
		t.Fatalf("回导幅数 %d != %d", len(pkg2.Images), len(pkg1.Images))
	}
	for i := range pkg1.Images {
		if !slices.Equal(pkg1.Images[i].FinalGrid(), pkg2.Images[i].FinalGrid()) {
			t.Fatalf("文本往返后第%d幅终格变化", i+1)
		}
	}

	// Oldest line-only dialect with IMAGE/PATTERN headers.
	oldPath := filepath.Join(dir, "old.txt")
	if err := os.WriteFile(oldPath, []byte(OldProductionText), 0o644); err != nil {
		t.Fatal(err)
	}
	oldMPK := filepath.Join(dir, "old.mpk")
	ro, _ := os.Open(oldPath)
	wo, _ := os.Create(oldMPK)
	if _, err := ImportText(ro, wo); err != nil {
		t.Fatal(err)
	}
	ro.Close()
	wo.Close()
	oldPkg, err := ReadPackageFile(oldMPK)
	if err != nil {
		t.Fatal(err)
	}
	if len(oldPkg.Images) != 2 || oldPkg.Images[0].Width != 5 || oldPkg.Images[1].Height != 2 {
		t.Fatalf("旧纯行方言解析异常: %+v", oldPkg.Images)
	}
	if oldPkg.Images[0].Cell(2, 0) != 3 || oldPkg.Images[1].Cell(0, 1) != 0 {
		t.Fatal("旧方言透明格/编号读取错误")
	}
}

func TestTextDialectErrorLocations(t *testing.T) {
	tests := []struct {
		name    string
		text    string
		wantSeg string
		wantImg int
	}{
		{"row count mismatch", "@image 2 2\n1 2\n3\n", SegTextRowPrefix + "3", 1},
		{"patch before header", "@patch 1 1 5\n@image 2 2\n1 2\n3 4\n", SegTextPatchPrefix + "1", 0},
		{"missing dims", "@image\n1 2\n3 4\n", SegImageHeader, 1},
		{"bad cell number", "@image 2 1\n1 x\n", SegTextRowPrefix + "2", 1},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			var buf bytes.Buffer
			_, err := ImportText(strings.NewReader(tc.text), &buf)
			pe := AsError(err)
			if pe == nil {
				t.Fatalf("期望文本错误，实际 nil")
			}
			if pe.Segment != tc.wantSeg && !strings.HasPrefix(pe.Segment, tc.wantSeg) {
				t.Fatalf("segment=%q want %q; err=%v", pe.Segment, tc.wantSeg, err)
			}
			if tc.wantImg != 0 && pe.Image != tc.wantImg {
				t.Fatalf("image=%d want %d", pe.Image, tc.wantImg)
			}
		})
	}

	// Chinese recolor keyword is accepted.
	text := "@image 2 2\n1 2\n3 4\n@换色 0 0 9\n"
	var buf bytes.Buffer
	if _, err := ImportText(strings.NewReader(text), &buf); err != nil {
		t.Fatalf("中文换色关键字解析失败: %v", err)
	}
	pkg, err := ReadPackage(bytes.NewReader(buf.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if pkg.Images[0].Cell(0, 0) != 1 || pkg.Images[0].FinalGrid()[0] != 9 {
		t.Fatalf("中文换色未生效: %v", pkg.Images[0].FinalGrid())
	}
}
