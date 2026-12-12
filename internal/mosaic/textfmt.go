package mosaic

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"unicode"
)

// Text dialect keywords. The reader tolerates the sparse spellings used by
// the old production line format and the later recolor dialect.
var (
	textImageKeywords = map[string]bool{
		"@image": true, "image": true, "@img": true, "img": true,
		"pattern": true, "@pattern": true,
		"@图案": true, "图案": true,
	}
	textPatchKeywords = map[string]bool{
		"@patch": true, "patch": true,
		"@recolor": true, "recolor": true,
		"@换色": true, "换色": true,
	}
)

// ImportReport summarizes a text→package import.
type ImportReport struct {
	Images  int
	Lines   int
	Rows    int
	Patches int
}

// ImportText streams the line-oriented mosaic text dialect into a binary
// package written to w. It is the bridge for the old production files:
// rows of decimal tile numbers (0 = transparent) and later recolor lines.
func ImportText(r io.Reader, w io.Writer) (*ImportReport, error) {
	pw, err := NewPackageWriter(w)
	if err != nil {
		return nil, err
	}
	rep := &ImportReport{}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), MaxTextLineBytes)

	var fw *FrameWriter
	var ordinal int
	var curW int
	var rowScratch []uint32
	// Patches are buffered per image and emitted only after all row blocks,
	// because the binary frame layout mandates rows first. This also
	// canonicalizes text files whose patch lines are interleaved with rows.
	var imgPatches []Patch
	finishFrame := func() error {
		if fw != nil {
			for _, p := range imgPatches {
				if err := fw.WritePatch(p); err != nil {
					return err
				}
			}
			if err := fw.EndFrame(); err != nil {
				return err
			}
			fw = nil
			imgPatches = nil
		}
		return nil
	}

	for lineNo := 1; sc.Scan(); lineNo++ {
		rep.Lines = lineNo
		raw := sc.Text()
		line := raw
		if i := strings.IndexByte(line, '#'); i >= 0 {
			line = line[:i]
		}
		line = strings.TrimSpace(strings.TrimSuffix(line, "\r"))
		if line == "" {
			continue
		}
		// Bound tokenization before strings.Fields allocates a slice: a
		// legitimate line has at most MaxDimension row tokens (plus a few
		// header/patch tokens).
		if countFields(line) > int(MaxDimension)+64 {
			return rep, frameError(ordinal, CodeLimit, SegTextRowPrefix+strconv.Itoa(lineNo), -1,
				"文本单行字段数超过允许上限，拒绝解析", nil)
		}
		tokens := strings.Fields(line)
		kw := strings.ToLower(tokens[0])

		if textImageKeywords[kw] {
			h, perr := parseTextHeader(tokens[1:], ordinal+1, lineNo)
			if perr != nil {
				return rep, perr
			}
			if err := finishFrame(); err != nil {
				return rep, err
			}
			ordinal++
			rep.Images = ordinal
			curW = int(h.Width)
			rowScratch = rowScratch[:0]
			imgPatches = imgPatches[:0]
			fw, err = pw.BeginFrame(h)
			if err != nil {
				return rep, err
			}
			continue
		}

		if textPatchKeywords[kw] {
			if fw == nil {
				return rep, pkgError(CodeTextFormat, SegTextPatchPrefix+strconv.Itoa(lineNo), -1,
					"换色行出现在任何图案头之前", nil)
			}
			p, perr := parseTextPatch(tokens[1:], ordinal, lineNo)
			if perr != nil {
				return rep, perr
			}
			if len(imgPatches) >= MaxPatchRecords {
				return rep, frameError(ordinal, CodeLimit, SegTextPatchPrefix+strconv.Itoa(lineNo), -1,
					"单幅换色记录数超过允许上限", nil)
			}
			imgPatches = append(imgPatches, p)
			rep.Patches++
			continue
		}

		// Otherwise: one row of tile numbers.
		if fw == nil {
			return rep, pkgError(CodeTextFormat, SegTextRowPrefix+strconv.Itoa(lineNo), -1,
				"编号行出现在任何图案头之前（缺少 @image 尺寸声明）", nil)
		}
		if len(tokens) != curW {
			return rep, frameError(ordinal, CodeSizeMismatch,
				SegTextRowPrefix+strconv.Itoa(lineNo), -1,
				fmt.Sprintf("该行有 %d 个编号，但当前图案宽度为 %d", len(tokens), curW), nil)
		}
		if cap(rowScratch) < len(tokens) {
			rowScratch = make([]uint32, len(tokens))
		} else {
			rowScratch = rowScratch[:len(tokens)]
		}
		for i, tok := range tokens {
			v, perr := parseTextCell(tok, ordinal, lineNo)
			if perr != nil {
				return rep, perr
			}
			rowScratch[i] = v
		}
		if err := fw.WriteRow(rowScratch); err != nil {
			return rep, err
		}
		rep.Rows++
	}
	if err := sc.Err(); err != nil {
		if err == bufio.ErrTooLong {
			return rep, frameError(ordinal+1, CodeLimit, SegTextRowPrefix+strconv.Itoa(rep.Lines+1), -1,
				"文本行长度超过允许上限", err)
		}
		return rep, pkgError(CodeIO, SegPackageHeader, -1, "读取文本时失败", err)
	}
	if err := finishFrame(); err != nil {
		return rep, err
	}
	if ordinal == 0 {
		return rep, pkgError(CodeTextFormat, SegPackageHeader, -1,
			"文本中没有任何图案头（@image 宽 高）", nil)
	}
	return rep, nil
}

// countFields counts whitespace-separated fields without allocating a slice,
// used to bound strings.Fields on hostile long lines.
func countFields(s string) int {
	n := 0
	inField := false
	for _, r := range s {
		if unicode.IsSpace(r) {
			inField = false
		} else if !inField {
			inField = true
			n++
		}
	}
	return n
}

func parseTextHeader(tokens []string, ordinal, lineNo int) (FrameHeader, *Error) {
	h := FrameHeader{Encoding: EncUVarint, PatchLayout: PatchLayoutRecords}
	var haveW, haveH bool
	bare := 0
	for _, tok := range tokens {
		if strings.Contains(tok, "=") {
			kv := strings.SplitN(tok, "=", 2)
			key := strings.ToLower(strings.TrimSpace(kv[0]))
			val := strings.TrimSpace(kv[1])
			switch key {
			case "width", "w", "宽":
				v, e := strconv.ParseUint(val, 10, 32)
				if e != nil {
					return h, textErr(ordinal, lineNo, SegImageHeader, "宽度不是合法整数: "+val, e)
				}
				h.Width = uint32(v)
				haveW = true
			case "height", "h", "高":
				v, e := strconv.ParseUint(val, 10, 32)
				if e != nil {
					return h, textErr(ordinal, lineNo, SegImageHeader, "高度不是合法整数: "+val, e)
				}
				h.Height = uint32(v)
				haveH = true
			case "index", "id", "no", "序号", "编号":
				// ordinal is assigned by document order; explicit ids are
				// accepted but do not reorder frames.
			case "name", "名称":
				// ignored
			default:
				// Unknown key=value is tolerated (forward compatibility).
			}
			continue
		}
		// Bare token: first two numeric tokens are width/height; a numeric
		// token beyond that is ignored; non-numeric tokens are names.
		if v, e := strconv.ParseUint(tok, 10, 32); e == nil {
			bare++
			if bare == 1 && !haveW {
				h.Width = uint32(v)
				haveW = true
			} else if bare == 2 && !haveH {
				h.Height = uint32(v)
				haveH = true
			}
		}
	}
	if !haveW || !haveH {
		return h, textErr(ordinal, lineNo, SegImageHeader,
			"图案头缺少宽高，应形如 `@image 12 8` 或 `@image width=12 height=8`", nil)
	}
	if h.Width < 1 || h.Width > MaxDimension || h.Height < 1 || h.Height > MaxDimension {
		return h, textErr(ordinal, lineNo, SegImageHeader, fmtLimitDim(h.Width, h.Height), nil)
	}
	h.DeclaredRows = h.Height
	return h, nil
}

func parseTextPatch(tokens []string, ordinal, lineNo int) (Patch, *Error) {
	// Keyed form: x=.. y=.. color=.. (all tokens must be key=value).
	for _, tok := range tokens {
		if strings.Contains(tok, "=") {
			return parseKeyedPatch(tokens, ordinal, lineNo)
		}
	}
	var p Patch
	if len(tokens) != 3 {
		return p, textErr(ordinal, lineNo, SegTextPatchPrefix+strconv.Itoa(lineNo),
			"换色行需要三个参数 `X Y 颜色编号`，实际 "+strconv.Itoa(len(tokens))+" 个", nil)
	}
	vals := make([]uint32, 3)
	for i, tok := range tokens {
		v, e := strconv.ParseUint(tok, 10, 32)
		if e != nil {
			return p, textErr(ordinal, lineNo, SegTextPatchPrefix+strconv.Itoa(lineNo),
				"换色参数不是合法整数: "+tok, e)
		}
		vals[i] = uint32(v)
	}
	p.X, p.Y, p.Color = vals[0], vals[1], vals[2]
	return p, nil
}

func parseKeyedPatch(tokens []string, ordinal, lineNo int) (Patch, *Error) {
	var p Patch
	seen := map[string]bool{}
	for _, tok := range tokens {
		if !strings.Contains(tok, "=") {
			return p, textErr(ordinal, lineNo, SegTextPatchPrefix+strconv.Itoa(lineNo),
				"键值形式的换色行不能混有位置参数: "+tok, nil)
		}
		kv := strings.SplitN(tok, "=", 2)
		key := strings.ToLower(strings.TrimSpace(kv[0]))
		val := strings.TrimSpace(kv[1])
		v, e := strconv.ParseUint(val, 10, 32)
		if e != nil {
			return p, textErr(ordinal, lineNo, SegTextPatchPrefix+strconv.Itoa(lineNo),
				"换色参数不是合法整数: "+val, e)
		}
		switch key {
		case "x":
			p.X = uint32(v)
			seen["x"] = true
		case "y":
			p.Y = uint32(v)
			seen["y"] = true
		case "color", "c", "colour", "颜色", "色号":
			p.Color = uint32(v)
			seen["color"] = true
		}
	}
	if !seen["x"] || !seen["y"] || !seen["color"] {
		return p, textErr(ordinal, lineNo, SegTextPatchPrefix+strconv.Itoa(lineNo),
			"键值换色行必须包含 x= y= color= 三个字段", nil)
	}
	return p, nil
}

func parseTextCell(tok string, ordinal, lineNo int) (uint32, *Error) {
	switch tok {
	case ".", "·", "T", "t", "透明":
		return 0, nil
	}
	v, err := strconv.ParseUint(tok, 10, 32)
	if err != nil {
		return 0, textErr(ordinal, lineNo, SegTextRowPrefix+strconv.Itoa(lineNo),
			"彩砖编号不是 0..4294967295 的整数: "+tok, err)
	}
	return uint32(v), nil
}

func textErr(ordinal, lineNo int, segment, msg string, err error) *Error {
	return frameError(ordinal, CodeTextFormat, segment, -1,
		msg+"（文本第 "+strconv.Itoa(lineNo)+" 行）", err)
}

// WriteTextPackage writes the canonical line dialect for a materialized
// package. When finalGrid is true each image is exported as the grid after
// all patches; otherwise base rows and patch lines are emitted in order.
func WriteTextPackage(w io.Writer, pkg *Package, finalGrid bool) error {
	bw := bufio.NewWriterSize(w, bufferSize)
	if _, err := bw.WriteString("# MOSAIC-TEXT/1 canonical export\n"); err != nil {
		return err
	}
	for i, im := range pkg.Images {
		if _, err := fmt.Fprintf(bw, "@image index=%d width=%d height=%d\n", i+1, im.Width, im.Height); err != nil {
			return err
		}
		if finalGrid {
			grid := im.FinalGrid()
			for y := 0; y < int(im.Height); y++ {
				if err := writeTextRow(bw, grid[y*int(im.Width):(y+1)*int(im.Width)]); err != nil {
					return err
				}
			}
		} else {
			for y := 0; y < int(im.Height); y++ {
				if err := writeTextRow(bw, im.Cells[y*int(im.Width):(y+1)*int(im.Width)]); err != nil {
					return err
				}
			}
			for _, p := range im.Patches {
				if _, err := fmt.Fprintf(bw, "@patch x=%d y=%d color=%d\n", p.X, p.Y, p.Color); err != nil {
					return err
				}
			}
		}
	}
	return bw.Flush()
}

// ExportPath streams a package to the canonical text dialect. mode is
// "final" (default; patches applied, only resulting grids) or "source"
// (base rows plus patch records). Damaged frames are skipped and reported in
// the returned scan report.
func ExportPath(path string, out io.Writer, mode string) (*ScanReport, error) {
	if mode == "" {
		mode = "final"
	}
	if mode != "final" && mode != "source" {
		return nil, pkgError(CodeBadHeader, SegPackageHeader, -1,
			"导出模式只能是 final 或 source", nil)
	}
	rep, _, err := ScanPath(path, ScanOptions{})
	if err != nil {
		return rep, err
	}
	f, err := os.Open(path)
	if err != nil {
		return rep, pkgError(CodeIO, SegPackageHeader, -1, "无法打开包文件", err)
	}
	defer f.Close()
	size, _ := f.Seek(0, io.SeekEnd)

	bw := bufio.NewWriterSize(out, bufferSize)
	if _, err := bw.WriteString("# MOSAIC-TEXT/1 canonical export\n"); err != nil {
		return rep, err
	}
	for _, fi := range rep.Frames {
		if fi.Err != nil {
			continue // reported in rep; CLI surfaces the locations
		}
		if _, err := fmt.Fprintf(bw, "@image index=%d width=%d height=%d\n",
			fi.Ordinal, fi.Header.Width, fi.Header.Height); err != nil {
			return rep, err
		}
		if mode == "source" {
			sec := io.NewSectionReader(f, fi.Offset, FrameSpan(rep, fi, size))
			hnd := FrameHandlers{
				OnRow: func(y int, cells []uint32) error {
					return writeTextRow(bw, cells)
				},
				OnPatch: func(p Patch, _ int) error {
					_, e := fmt.Fprintf(bw, "@patch x=%d y=%d color=%d\n", p.X, p.Y, p.Color)
					return e
				},
			}
			if _, _, perr := ParseSection(sec, fi.Ordinal, hnd); perr != nil {
				return rep, perr
			}
		} else {
			_, _, perr := processGoodFrame(f, fi, rep, size, nil,
				func(cells []uint32) error { return writeTextRow(bw, cells) })
			if perr != nil {
				return rep, perr
			}
		}
	}
	if err := bw.Flush(); err != nil {
		return rep, err
	}
	return rep, nil
}
