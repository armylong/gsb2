package mosaic

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
)

// asPkgError converts a plain writer error into the structured diagnostic
// type used by the streaming pipeline.
func asPkgError(err error, segment string, offset int64, msg string) *Error {
	var pe *Error
	if errors.As(err, &pe) {
		return pe
	}
	return pkgError(CodeIO, segment, offset, msg, err)
}

// ImageReport is the per-image verification result.
type ImageReport struct {
	Ordinal       int      `json:"ordinal"`
	Offset        int64    `json:"offset"`
	Width         uint32   `json:"width"`
	Height        uint32   `json:"height"`
	Rows          int      `json:"rows"`
	Patches       int      `json:"patches"`
	Status        string   `json:"status"` // ok | broken
	FinalSHA256   string   `json:"final_sha256,omitempty"`
	RewriteSHA256 string   `json:"rewrite_sha256,omitempty"`
	Match         bool     `json:"match"`
	Warnings      []string `json:"warnings,omitempty"`
	Error         *Error   `json:"error,omitempty"`
}

// VerifyReport is the whole-package verification result.
type VerifyReport struct {
	File          string         `json:"file"`
	FormatVersion uint16         `json:"format_version"`
	Images        []*ImageReport `json:"images"`
	Rewrite       string         `json:"rewrite,omitempty"`
	// OK is true only when every frame is structurally valid and, when a
	// rewrite was requested, the rewritten package's final grids hash equal.
	OK bool `json:"ok"`
}

// MarshalJSON keeps the structured diagnostic readable in JSON output.
func (e *Error) MarshalJSON() ([]byte, error) {
	if e == nil {
		return []byte("null"), nil
	}
	return json.Marshal(struct {
		Code    string `json:"code"`
		Image   int    `json:"image"`
		Segment string `json:"segment"`
		Offset  int64  `json:"offset"`
		Message string `json:"message"`
	}{
		Code:    string(e.Code),
		Image:   e.Image,
		Segment: e.Segment,
		Offset:  e.Offset,
		Message: e.Message,
	})
}

// finalGridHasher feeds the canonical final grid (patches applied, row
// major, uint32 LE per cell) plus dimensions into a SHA-256 hash.
func newFinalGridHasher(w, h uint32) hash.Hash {
	hsh := sha256.New()
	_, _ = hsh.Write([]byte("MOSAIC-FINAL-GRID-V1"))
	var b [8]byte
	le.PutUint32(b[0:4], w)
	le.PutUint32(b[4:8], h)
	_, _ = hsh.Write(b[:])
	return hsh
}

// collectPatchesPass parses the patch section of one good frame and groups
// records by target row in record order.
func collectPatchesPass(f *os.File, fi *FrameIndex, rep *ScanReport, size int64) ([]Patch, map[uint32][]Patch, []Warning, *Error) {
	span := FrameSpan(rep, fi, size)
	sec := io.NewSectionReader(f, fi.Offset, span)
	var patches []Patch
	var warns []Warning
	hnd := FrameHandlers{
		OnPatch: func(p Patch, _ int) error {
			patches = append(patches, p)
			return nil
		},
		OnWarning: func(w Warning) { warns = append(warns, w) },
	}
	hdr, _, perr := ParseSection(sec, fi.Ordinal, hnd)
	if perr != nil {
		return nil, nil, warns, perr
	}
	byY := make(map[uint32][]Patch)
	for _, p := range patches {
		if p.X < hdr.Width && p.Y < hdr.Height {
			byY[p.Y] = append(byY[p.Y], p)
		}
	}
	return patches, byY, warns, nil
}

// processGoodFrame performs the streaming final-grid pass for one readable
// frame: it applies patches in order, hashes every final cell, and optionally
// writes a canonical frame to pw (rows re-encoded, patch records preserved
// in order). An optional rowSink receives each final row (used by text
// export). Memory is bounded to one row plus the sparse patch overlay.
func processGoodFrame(f *os.File, fi *FrameIndex, rep *ScanReport, size int64,
	pw *PackageWriter, rowSink func([]uint32) error) (string, []Warning, *Error) {
	_, byY, warns, perr := collectPatchesPass(f, fi, rep, size)
	if perr != nil {
		return "", warns, perr
	}
	hsh := newFinalGridHasher(fi.Header.Width, fi.Header.Height)

	var fw *FrameWriter
	if pw != nil {
		var err error
		fw, err = pw.BeginFrame(FrameHeader{
			Width:        fi.Header.Width,
			Height:       fi.Header.Height,
			Encoding:     EncUVarint,
			PatchLayout:  PatchLayoutRecords,
			DeclaredRows: fi.Header.Height,
		})
		if err != nil {
			return "", warns, asPkgError(err, SegImageHeader, fi.Offset, "写重写帧头失败")
		}
	}

	span := FrameSpan(rep, fi, size)
	sec := io.NewSectionReader(f, fi.Offset, span)
	var hashBuf [4]byte
	hnd := FrameHandlers{
		OnRow: func(y int, cells []uint32) error {
			for _, p := range byY[uint32(y)] {
				cells[p.X] = p.Color // sequential overwrite => last valid wins
			}
			for _, c := range cells {
				le.PutUint32(hashBuf[:], c)
				_, _ = hsh.Write(hashBuf[:])
			}
			if fw != nil {
				if err := fw.WriteRow(cells); err != nil {
					return err
				}
			}
			if rowSink != nil {
				if err := rowSink(cells); err != nil {
					return err
				}
			}
			return nil
		},
		OnPatch: func(p Patch, _ int) error {
			if fw != nil {
				return fw.WritePatch(p)
			}
			return nil
		},
	}
	if _, _, perr := ParseSection(sec, fi.Ordinal, hnd); perr != nil {
		return "", warns, perr
	}
	if fw != nil {
		if err := fw.EndFrame(); err != nil {
			return "", warns, asPkgError(err, SegFrameTrailer, fi.Offset, "写重写帧尾失败")
		}
	}
	return hex.EncodeToString(hsh.Sum(nil)), warns, nil
}

// FingerprintPath scans a package and returns the ordered final-grid SHA-256
// for every readable frame (aligned with rep.GoodFrames()).
func FingerprintPath(path string) (*ScanReport, []string, error) {
	rep, _, err := ScanPath(path, ScanOptions{})
	if err != nil {
		return rep, nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return rep, nil, pkgError(CodeIO, SegPackageHeader, -1, "无法打开包文件", err)
	}
	defer f.Close()
	size, _ := f.Seek(0, io.SeekEnd)
	hashes := make([]string, 0, len(rep.Frames))
	for _, fi := range rep.GoodFrames() {
		h, _, perr := processGoodFrame(f, fi, rep, size, nil, nil)
		if perr != nil {
			// A frame that scanned OK must not fail the second pass; report
			// it via the scan report path by returning the error.
			return rep, hashes, perr
		}
		hashes = append(hashes, h)
	}
	return rep, hashes, nil
}

// VerifyPath fully validates path and fingerprints every image. When
// rewritePath is non-empty, all readable frames are streamed into a new
// canonical package and the rewrite's final grids are hashed and compared
// against the source. Damaged frames are reported but do not abort the
// walk; the returned report's OK is false if anything was broken or any
// hash differed.
func VerifyPath(path, rewritePath string) (*VerifyReport, error) {
	rep, _, err := ScanPath(path, ScanOptions{})
	if err != nil {
		return nil, err
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, pkgError(CodeIO, SegPackageHeader, -1, "无法打开包文件", err)
	}
	defer f.Close()
	size, _ := f.Seek(0, io.SeekEnd)

	vr := &VerifyReport{File: path, FormatVersion: rep.Version, Rewrite: rewritePath}

	var out *os.File
	var pw *PackageWriter
	if rewritePath != "" {
		out, err = os.Create(rewritePath)
		if err != nil {
			return vr, pkgError(CodeIO, SegPackageHeader, -1, "无法创建重写文件", err)
		}
		pw, err = NewPackageWriter(out)
		if err != nil {
			out.Close()
			return vr, err
		}
	}

	sourceHashes := []string{}
	warnByImage := map[int][]string{}
	for _, w := range rep.Warnings {
		warnByImage[w.Image] = append(warnByImage[w.Image], w.Message)
	}
	for _, fi := range rep.Frames {
		ir := &ImageReport{
			Ordinal:  fi.Ordinal,
			Offset:   fi.Offset,
			Width:    fi.Header.Width,
			Height:   fi.Header.Height,
			Rows:     fi.RowCount,
			Patches:  fi.PatchCount,
			Warnings: warnByImage[fi.Ordinal],
		}
		if fi.Err != nil {
			ir.Status = "broken"
			ir.Error = fi.Err
			vr.Images = append(vr.Images, ir)
			continue
		}
		h, _, perr := processGoodFrame(f, fi, rep, size, pw, nil)
		if perr != nil {
			ir.Status = "broken"
			ir.Error = perr
			vr.Images = append(vr.Images, ir)
			continue
		}
		ir.Status = "ok"
		ir.FinalSHA256 = h
		ir.Match = true
		vr.Images = append(vr.Images, ir)
		sourceHashes = append(sourceHashes, h)
	}

	if out != nil {
		if err := out.Close(); err != nil {
			return vr, pkgError(CodeIO, SegPackageHeader, -1, "关闭重写文件失败", err)
		}
	}

	allOK := rep.OK()
	if rewritePath != "" {
		rrep, rewriteHashes, ferr := FingerprintPath(rewritePath)
		if ferr != nil {
			return vr, ferr
		}
		if !rrep.OK() {
			allOK = false
		}
		// Rewrite contains exactly the good source frames, in order.
		gi := 0
		for _, ir := range vr.Images {
			if ir.Status != "ok" {
				continue
			}
			if gi >= len(rewriteHashes) || rewriteHashes[gi] != ir.FinalSHA256 {
				ir.Match = false
				allOK = false
				if gi < len(rewriteHashes) {
					ir.RewriteSHA256 = rewriteHashes[gi]
				}
			} else {
				ir.RewriteSHA256 = rewriteHashes[gi]
			}
			gi++
		}
		if gi != len(rewriteHashes) {
			allOK = false
		}
	}
	vr.OK = allOK
	return vr, nil
}

// FormatVerifyText renders the human-readable verification report.
func FormatVerifyText(vr *VerifyReport) string {
	s := fmt.Sprintf("包: %s  格式版本: %d  图像: %d\n", vr.File, vr.FormatVersion, len(vr.Images))
	for _, ir := range vr.Images {
		if ir.Status == "broken" {
			s += fmt.Sprintf("  #%d 损坏  %s\n", ir.Ordinal, ir.Error)
			continue
		}
		flag := "OK"
		if vr.Rewrite != "" && !ir.Match {
			flag = "不一致"
		}
		s += fmt.Sprintf("  #%d %s  %dx%d  行=%d 换色=%d  终格SHA256=%s",
			ir.Ordinal, flag, ir.Width, ir.Height, ir.Rows, ir.Patches, ir.FinalSHA256[:16])
		if vr.Rewrite != "" {
			s += fmt.Sprintf("  重写SHA=%s 匹配=%v", ir.RewriteSHA256[:16], ir.Match)
		}
		s += "\n"
		for _, w := range ir.Warnings {
			s += "    警告: " + w + "\n"
		}
	}
	if vr.Rewrite != "" {
		s += "重写: " + vr.Rewrite + "\n"
	}
	if vr.OK {
		s += "结论: 全部图像完整且读写校对一致\n"
	} else {
		s += "结论: 存在损坏帧或校对不一致，详见上方定位\n"
	}
	return s
}
