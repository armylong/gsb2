package mosaic

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// generateExamplesIn is shared by corruption tests.
func generateExamplesIn(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	if err := WriteExamples(dir); err != nil {
		t.Fatalf("WriteExamples: %v", err)
	}
	return dir
}

func findFrame(rep *ScanReport, ordinal int) *FrameIndex {
	for _, fi := range rep.Frames {
		if fi.Ordinal == ordinal {
			return fi
		}
	}
	return nil
}

// Requirement 3: every corruption class is reported with image ordinal and
// segment; legal frames (including later ones after resync) stay readable.
func TestAdversarialCorruptionMatrix(t *testing.T) {
	dir := generateExamplesIn(t)

	cases := []struct {
		file        string
		wantImage   int // 0 => package-level fatal from ScanPath
		wantCode    ErrorCode
		wantSegPref string
		survivor    int // ordinal of a frame that must still extract
		survW       int
		survH       int
	}{
		{"bad-truncated.mpk", 2, CodeTruncated, SegBaseRowPrefix, 1, 24, 16},
		{"bad-row-crc.mpk", 2, CodeRowCRC, SegBaseRowPrefix + "1", 3, 12, 12},
		{"bad-header-crc.mpk", 2, CodeHeaderCRC, SegImageHeader, 3, 12, 12},
		{"bad-patch-crc.mpk", 2, CodeRecordCRC, SegPatchRecordPref + "1", 3, 12, 12},
		{"bad-size.mpk", 1, CodeSizeMismatch, SegBaseRowPrefix + "2", 0, 0, 0},
		{"bad-encoding.mpk", 1, CodeEncoding, SegBaseRowPrefix + "1", 0, 0, 0},
		{"bad-oversize.mpk", 1, CodeLimit, SegImageHeader, 0, 0, 0},
		{"bad-rowlen.mpk", 1, CodeLimit, SegBaseRowPrefix + "1", 0, 0, 0},
		{"bad-magic.mpk", 0, CodeBadMagic, SegPackageHeader, 0, 0, 0},
		{"bad-pkg-trunc.mpk", 0, CodeTruncated, SegPackageHeader, 0, 0, 0},
	}

	for _, tc := range cases {
		t.Run(tc.file, func(t *testing.T) {
			path := filepath.Join(dir, tc.file)
			rep, _, err := ScanPath(path, ScanOptions{})

			if tc.wantImage == 0 {
				if err == nil {
					t.Fatalf("期望包级错误，扫描却成功: %+v", rep.Frames)
				}
				pe := AsError(err)
				if pe == nil {
					t.Fatalf("返回的不是 *Error: %T %v", err, err)
				}
				if pe.Image != 0 || pe.Code != tc.wantCode || !strings.HasPrefix(pe.Segment, tc.wantSegPref) {
					t.Fatalf("诊断不符: image=%d code=%s segment=%q; want image=0 code=%s seg~%s\n full=%v",
						pe.Image, pe.Code, pe.Segment, tc.wantCode, tc.wantSegPref, pe)
				}
				return
			}

			if err != nil {
				t.Fatalf("帧级损坏不应使 ScanPath 整体失败: %v", err)
			}
			bad := findFrame(rep, tc.wantImage)
			if bad == nil || bad.Err == nil {
				t.Fatalf("未定位到第%d幅损坏帧; frames=%+v", tc.wantImage, rep.Frames)
			}
			pe := bad.Err
			if pe.Image != tc.wantImage || pe.Code != tc.wantCode || !strings.HasPrefix(pe.Segment, tc.wantSegPref) {
				t.Fatalf("定位不符: image=%d code=%s segment=%q; want #%d %s ~%s\n %v",
					pe.Image, pe.Code, pe.Segment, tc.wantImage, tc.wantCode, tc.wantSegPref, pe)
			}
			if pe.Offset < 0 {
				t.Fatalf("诊断应带字节偏移: %v", pe)
			}

			if tc.survivor > 0 {
				good := findFrame(rep, tc.survivor)
				if good == nil || good.Err != nil {
					t.Fatalf("第%d幅合法帧应在报告中可读: %+v", tc.survivor, good)
				}
				var buf bytes.Buffer
				res, err := ExtractPath(path, tc.survivor, Region{}, FormatRaw, &buf)
				if err != nil {
					t.Fatalf("独立读取幸存的第%d幅失败: %v", tc.survivor, err)
				}
				if buf.Len() != tc.survW*tc.survH*4 || res.RowsWritten != tc.survH {
					t.Fatalf("幸存帧输出异常: bytes=%d rows=%d want %dx%d",
						buf.Len(), res.RowsWritten, tc.survW, tc.survH)
				}
				// Extracting the damaged frame itself must fail with the
				// same precise location.
				if _, err := ExtractPath(path, tc.wantImage, Region{}, FormatRaw, &bytes.Buffer{}); err == nil {
					t.Fatalf("提取损坏的第%d幅应当失败", tc.wantImage)
				} else if e2 := AsError(err); e2 == nil || e2.Image != tc.wantImage {
					t.Fatalf("损坏幅提取错误归属不对: %v", err)
				}
			}
		})
	}
}

// Scanning a bad package must not affect a subsequent package in the same
// process (no global parser state).
func TestPackageIndependenceAcrossFiles(t *testing.T) {
	dir := generateExamplesIn(t)
	bad := filepath.Join(dir, "bad-row-crc.mpk")
	good := filepath.Join(dir, "cases", "good-three.mpk")

	for i := 0; i < 3; i++ {
		rep, _, err := ScanPath(bad, ScanOptions{})
		if err != nil {
			t.Fatalf("bad scan: %v", err)
		}
		if rep.OK() || findFrame(rep, 2).Err == nil || findFrame(rep, 3).Err != nil {
			t.Fatalf("坏包扫描结果不符合预期 (iter %d)", i)
		}
		rep2, _, err := ScanPath(good, ScanOptions{})
		if err != nil {
			t.Fatalf("后续好包扫描失败: %v", err)
		}
		if !rep2.OK() || len(rep2.Frames) != 3 {
			t.Fatalf("后续包被前一个坏包影响: %+v", rep2.Frames)
		}
		var buf bytes.Buffer
		if _, err := ExtractPath(good, 2, Region{X0: 0, Y0: 0, W: 10, H: 10}, FormatRaw, &buf); err != nil {
			t.Fatalf("后续包局部取图失败: %v", err)
		}
		if buf.Len() != 10*10*4 {
			t.Fatalf("区域字节数 %d", buf.Len())
		}
	}
}

// Verify on a partially damaged package reports all frames and still
// produces a canonical rewrite of the good frames with matching hashes.
func TestVerifyPartialPackageAndSalvageRewrite(t *testing.T) {
	dir := generateExamplesIn(t)
	path := filepath.Join(dir, "bad-row-crc.mpk")
	rewrite := filepath.Join(dir, "salvage.mpk")

	vr, err := VerifyPath(path, rewrite)
	if err != nil {
		t.Fatal(err)
	}
	if vr.OK {
		t.Fatal("含损坏帧的包 verify 不应 OK")
	}
	if len(vr.Images) != 3 {
		t.Fatalf("报告应有 3 幅，got %d", len(vr.Images))
	}
	for _, ir := range vr.Images {
		switch ir.Ordinal {
		case 2:
			if ir.Status != "broken" || ir.Error == nil || ir.Error.Code != CodeRowCRC {
				t.Fatalf("第2幅应为 row-crc 损坏: %+v", ir)
			}
		case 1, 3:
			if ir.Status != "ok" || !ir.Match || ir.FinalSHA256 == "" {
				t.Fatalf("第%d幅应校对匹配: %+v", ir.Ordinal, ir)
			}
		}
	}
	// The salvage rewrite contains exactly the two good frames.
	rrep, hashes, err := FingerprintPath(rewrite)
	if err != nil {
		t.Fatal(err)
	}
	if !rrep.OK() || len(rrep.Frames) != 2 || len(hashes) != 2 {
		t.Fatalf(" salvage 重写包应只有 2 个完好帧: %+v", rrep.Frames)
	}
	goodHashes := []string{vr.Images[0].FinalSHA256, vr.Images[2].FinalSHA256}
	if hashes[0] != goodHashes[0] || hashes[1] != goodHashes[1] {
		t.Fatalf("抢救重写的终格指纹与原包合法帧不一致")
	}
}

// A cheap mutation/truncation fuzz: the parser must return a structured
// error (or succeed) and never panic on arbitrary byte damage.
func TestMutationFuzzNoPanic(t *testing.T) {
	dir := generateExamplesIn(t)
	good, err := os.ReadFile(filepath.Join(dir, "cases", "good-three.mpk"))
	if err != nil {
		t.Fatal(err)
	}

	// Truncations at many offsets.
	for cut := 1; cut < len(good); cut += 97 {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("truncation cut=%d caused panic: %v", cut, r)
				}
			}()
			tmp := filepath.Join(t.TempDir(), "fuzz.mpk")
			if err := os.WriteFile(tmp, good[:cut], 0o644); err != nil {
				t.Fatal(err)
			}
			_, _, _ = ScanPath(tmp, ScanOptions{})
		}()
	}
	// Single-byte flips at many offsets (length preserved).
	for off := 0; off < len(good); off += 131 {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("flip off=%d caused panic: %v", off, r)
				}
			}()
			mut := append([]byte(nil), good...)
			mut[off] ^= 0xA5
			tmp := filepath.Join(t.TempDir(), "fuzz.mpk")
			if err := os.WriteFile(tmp, mut, 0o644); err != nil {
				t.Fatal(err)
			}
			rep, _, err := ScanPath(tmp, ScanOptions{})
			if err == nil && rep.OK() {
				// A flip that happens to land in reserved/zero padding may
				// still pass; that is acceptable.
				_ = rep
			}
		}()
	}
}

// The shipped examples tree itself must pass the strict end-to-end checks.
func TestShippedExamplesAreValid(t *testing.T) {
	dir := generateExamplesIn(t)
	for _, p := range []string{"sample.mpk", "cases/good-three.mpk", "cases/old-v1.mpk"} {
		vr, err := VerifyPath(filepath.Join(dir, p), "")
		if err != nil {
			t.Fatalf("%s verify fatal: %v", p, err)
		}
		if !vr.OK {
			t.Fatalf("%s 应全部可读: %s", p, FormatVerifyText(vr))
		}
	}
}
