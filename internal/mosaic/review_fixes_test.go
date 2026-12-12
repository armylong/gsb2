package mosaic

import (
	"bytes"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// Regression for the independent review's Finding 1: corrupting a frame's
// MSIG sync marker at a boundary must be reported as that physical slot's
// broken image (correct 1-based ordinal), must not renumber later frames,
// and --strict/verify semantics must see the damage.
func TestCorruptedFrameMarkerKeepsOrdinals(t *testing.T) {
	dir := generateExamplesIn(t)
	good := filepath.Join(dir, "cases", "good-three.mpk")
	data, err := os.ReadFile(good)
	if err != nil {
		t.Fatal(err)
	}
	var offsets []int
	for off := 0; off+4 <= len(data); off++ {
		if bytes.Equal(data[off:off+4], []byte(FrameMagic)) {
			offsets = append(offsets, off)
		}
	}
	if len(offsets) != 3 {
		t.Fatalf("good-three 应有 3 个帧魔数，got %v", offsets)
	}

	// Flip every byte of every marker: each mutated slot is diagnosed.
	for mi, off := range offsets {
		for bp := 0; bp < 4; bp++ {
			mut := append([]byte(nil), data...)
			mut[off+bp] ^= 0xFF
			p := filepath.Join(t.TempDir(), "magic.mpk")
			if err := os.WriteFile(p, mut, 0o644); err != nil {
				t.Fatal(err)
			}
			rep, _, err := ScanPath(p, ScanOptions{})
			if err != nil {
				t.Fatalf("marker#%d byte#%d: ScanPath 致命错误 %v", mi, bp, err)
			}
			if len(rep.Frames) != 3 {
				t.Fatalf("marker#%d byte#%d: 应保留 3 个物理槽位，got %d", mi, bp, len(rep.Frames))
			}
			wantSlot := mi + 1
			var broken *FrameIndex
			for _, fi := range rep.Frames {
				if fi.Ordinal == wantSlot {
					broken = fi
				}
			}
			if broken == nil || broken.Err == nil {
				t.Fatalf("marker#%d byte#%d: 第%d幅应报损坏; frames=%+v", mi, bp, wantSlot, rep.Frames)
			}
			if broken.Err.Code != CodeBadMagic || broken.Err.Segment != SegImageHeader {
				t.Fatalf("marker#%d byte#%d: 诊断应为 bad-magic/image-header, got %s %s",
					mi, bp, broken.Err.Code, broken.Err.Segment)
			}
			if rep.OK() {
				t.Fatalf("marker#%d byte#%d: 报告不应 OK", mi, bp)
			}
			// Other slots keep their dimensions and remain readable.
			for _, fi := range rep.Frames {
				if fi.Ordinal == wantSlot {
					continue
				}
				if fi.Err != nil {
					t.Fatalf("marker#%d byte#%d: 未受损的第%d幅不应报错: %v", mi, bp, fi.Ordinal, fi.Err)
				}
			}
		}
	}

	// Detailed scenario: corrupt frame 2 marker (first magic byte).
	mut := append([]byte(nil), data...)
	mut[offsets[1]] ^= 0x01
	p := filepath.Join(t.TempDir(), "magic-f2.mpk")
	if err := os.WriteFile(p, mut, 0o644); err != nil {
		t.Fatal(err)
	}
	rep, _, _ := ScanPath(p, ScanOptions{})
	f2 := findFrame(rep, 2)
	if f2 == nil || f2.Err == nil || f2.Err.Code != CodeBadMagic || f2.Offset != int64(offsets[1]) {
		t.Fatalf("第2幅魔数损坏定位错误: %+v", f2)
	}
	f3 := findFrame(rep, 3)
	if f3 == nil || f3.Err != nil || f3.Header.Width != 12 || f3.Header.Height != 12 {
		t.Fatalf("物理第3幅应保持 #3 且 12x12 可读: %+v", f3)
	}
	// Extracting the damaged ordinal fails with the same location.
	if _, err := ExtractPath(p, 2, Region{}, FormatRaw, &bytes.Buffer{}); AsError(err) == nil ||
		AsError(err).Code != CodeBadMagic {
		t.Fatalf("提取魔数损坏的第2幅应报 bad-magic, got %v", err)
	}
	// The surviving later image extracts exactly 12*12*4 bytes.
	var raw bytes.Buffer
	if _, err := ExtractPath(p, 3, Region{}, FormatRaw, &raw); err != nil {
		t.Fatalf("提取幸存第3幅失败: %v", err)
	}
	if raw.Len() != 12*12*4 {
		t.Fatalf("幸存帧 raw 字节数 %d", raw.Len())
	}
	// Verify reports not-OK and still fingerprints the good frames.
	vr, err := VerifyPath(p, "")
	if err != nil || vr.OK {
		t.Fatalf("含魔数损坏帧的 verify 应 OK=false (err=%v)", err)
	}
	statuses := map[int]string{}
	for _, ir := range vr.Images {
		statuses[ir.Ordinal] = ir.Status
	}
	if statuses[2] != "broken" || statuses[3] != "ok" {
		t.Fatalf("verify 逐幅状态错误: %v", statuses)
	}

	// Trailing non-frame bytes after the last image become an extra broken
	// slot instead of being silently ignored.
	trail := append(append([]byte(nil), data...), []byte("XXXX")...)
	tp := filepath.Join(t.TempDir(), "trail.mpk")
	if err := os.WriteFile(tp, trail, 0o644); err != nil {
		t.Fatal(err)
	}
	trep, _, _ := ScanPath(tp, ScanOptions{})
	if len(trep.Frames) != 4 || findFrame(trep, 4) == nil || findFrame(trep, 4).Err == nil {
		t.Fatalf("尾部杂字节应记为第4个损坏槽位: %+v", trep.Frames)
	}
}

// Regression for Finding 2: patch lines interleaved with (or preceding) row
// lines are canonicalized after all rows and produce a readable package
// with the correct last-write grid.
func TestReviewFixInterleavedTextPatches(t *testing.T) {
	text := "@image 3 3\n1 2 3\n4 5 6\n@patch 1 1 88\n7 8 9\n"
	dir := t.TempDir()
	p := filepath.Join(dir, "inter.mpk")
	f, err := os.Create(p)
	if err != nil {
		t.Fatal(err)
	}
	rep, err := ImportText(strings.NewReader(text), f)
	f.Close()
	if err != nil {
		t.Fatalf("交错换色文本导入应被规范化而非报错: %v", err)
	}
	if rep.Patches != 1 || rep.Rows != 3 {
		t.Fatalf("导入统计异常: %+v", rep)
	}
	pkg, err := ReadPackageFile(p)
	if err != nil {
		t.Fatalf("规范化后的包必须能被本工具读回: %v", err)
	}
	want := []uint32{1, 2, 3, 4, 88, 6, 7, 8, 9}
	if got := pkg.Images[0].FinalGrid(); !slices.Equal(got, want) {
		t.Fatalf("交错换色规范化终格错误: %v want %v", got, want)
	}
	vr, err := VerifyPath(p, filepath.Join(dir, "rewrite.mpk"))
	if err != nil || !vr.OK {
		t.Fatalf("规范化包 verify/rewrite 应通过: err=%v report=%+v", err, vr)
	}

	// Patch before any row is likewise buffered and applied.
	pre := "@image 2 2\n@patch 0 0 9\n1 2\n3 4\n"
	p2 := filepath.Join(dir, "pre.mpk")
	f2, _ := os.Create(p2)
	if _, err := ImportText(strings.NewReader(pre), f2); err != nil {
		f2.Close()
		t.Fatal(err)
	}
	f2.Close()
	pkg2, err := ReadPackageFile(p2)
	if err != nil {
		t.Fatal(err)
	}
	if got := pkg2.Images[0].FinalGrid(); !slices.Equal(got, []uint32{9, 2, 3, 4}) {
		t.Fatalf("行前换色终格错误: %v", got)
	}
}

// Regression for Finding 3: int64-overflowing region flags are rejected as a
// bad region instead of panicking or producing an empty fake success.
func TestReviewFixRegionOverflow(t *testing.T) {
	pkg := &Package{Images: []*Image{{Width: 6, Height: 4, Cells: make([]uint32, 24)}}}
	path := writeTestPackage(t, pkg)
	badRegions := []Region{
		{X0: 1, W: math.MaxInt64},
		{Y0: 1, H: math.MaxInt64},
		{X0: math.MaxInt64, W: 1},
		{W: math.MaxInt64, H: math.MaxInt64},
	}
	for i, rg := range badRegions {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("溢出区域 %d 触发 panic: %v", i, r)
				}
			}()
			_, err := ExtractPath(path, 1, rg, FormatRaw, &bytes.Buffer{})
			pe := AsError(err)
			if pe == nil || pe.Code != CodeRegion {
				t.Fatalf("溢出区域 %d 应报 bad-region, got %v", i, err)
			}
		}()
	}
	if _, err := (Region{W: math.MaxInt64}).Normalize(10, 10); err == nil {
		t.Fatal("Normalize 应拒绝溢出宽度")
	}
	// A normal huge-but-in-range default still works.
	if _, err := (Region{}).Normalize(6, 4); err != nil {
		t.Fatalf("默认区域归一化失败: %v", err)
	}
}

// A text line with an absurd token count is rejected before the Fields
// allocation amplification.
func TestReviewFixTextFieldCountGuard(t *testing.T) {
	longRow := "@image 2 1\n" + strings.Repeat("1 ", int(MaxDimension)+100) + "\n"
	var buf bytes.Buffer
	_, err := ImportText(strings.NewReader(longRow), &buf)
	pe := AsError(err)
	if pe == nil || pe.Code != CodeLimit {
		t.Fatalf("超字段数文本行应报 declared-limit, got %v", err)
	}
}
