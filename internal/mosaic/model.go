package mosaic

import (
	"bytes"
	"io"
	"os"
)

// ReadPackage materializes a whole package into memory. It is intended for
// small/moderate packages and tests; packages near the 80M-cell scale must
// use ScanPath / ExtractPath / VerifyPath, which stream with bounded
// memory.
func ReadPackage(r io.Reader) (*Package, error) {
	// Buffer the stream to a file? No: ReadPackage is a convenience for
	// callers that already have a Reader; ScanPath needs a path for offset
	// features but works on any reader via the scanner internals. To keep
	// the public API simple we read through the streaming scanner here.
	sc := newScanner(r)
	version, perr := readPackageHeader(sc.br)
	if perr != nil {
		return nil, perr
	}
	pkg := &Package{Version: version}
	for {
		lr := sc.locateNext(true)
		if lr.fatal != nil {
			return pkg, lr.fatal
		}
		if len(lr.broken) > 0 {
			// The materializing API is intended for intact packages; report
			// the first damaged slot rather than silently renumbering.
			return pkg, lr.broken[0].Err
		}
		if lr.stop || lr.pf == nil {
			break
		}
		pf := lr.pf
		im := &Image{Width: pf.hdr.Width, Height: pf.hdr.Height}
		total := uint64(im.Width) * uint64(im.Height)
		if total > MaxMaterializedCells {
			return pkg, frameError(pf.ordinal, CodeLimit, SegImageHeader, pf.offset,
				"图像格子总数超过内存型读取上限，请改用流式 extract/verify", nil)
		}
		im.Cells = make([]uint32, total)
		hnd := FrameHandlers{
			OnRow: func(row int, cells []uint32) error {
				copy(im.Cells[row*int(im.Width):], cells)
				return nil
			},
			OnPatch: func(p Patch, _ int) error {
				im.Patches = append(im.Patches, p)
				return nil
			},
		}
		if _, ferr := parseFrameBody(pf.fr, pf.hdr, hnd); ferr != nil {
			return pkg, ferr
		}
		pkg.Images = append(pkg.Images, im)
	}
	return pkg, nil
}

// ReadPackageFile is the file-backed convenience wrapper.
func ReadPackageFile(path string) (*Package, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, pkgError(CodeIO, SegPackageHeader, -1, "无法打开包文件", err)
	}
	defer f.Close()
	return ReadPackage(f)
}

// WritePackage writes a Package deterministically. All ordering is taken
// from the structs (image order, row order, patch order); no timestamps or
// map iteration are involved, so identical input produces byte-identical
// output.
func WritePackage(w io.Writer, pkg *Package) error {
	pw, err := NewPackageWriter(w)
	if err != nil {
		return err
	}
	for _, im := range pkg.Images {
		if uint64(im.Width)*uint64(im.Height) != uint64(len(im.Cells)) {
			return pkgError(CodeSizeMismatch, SegImageHeader, pw.BytesWritten(),
				"图像 Cells 长度与宽高乘积不一致", nil)
		}
		h := FrameHeader{
			Width:        im.Width,
			Height:       im.Height,
			Encoding:     EncUVarint,
			PatchLayout:  PatchLayoutRecords,
			DeclaredRows: im.Height,
		}
		fw, err := pw.BeginFrame(h)
		if err != nil {
			return err
		}
		for y := 0; y < int(im.Height); y++ {
			row := im.Cells[y*int(im.Width) : (y+1)*int(im.Width)]
			if err := fw.WriteRow(row); err != nil {
				return err
			}
		}
		for _, p := range im.Patches {
			if err := fw.WritePatch(p); err != nil {
				return err
			}
		}
		if err := fw.EndFrame(); err != nil {
			return err
		}
	}
	return nil
}

// WritePackageBytes is a test helper.
func WritePackageBytes(pkg *Package) ([]byte, error) {
	var buf bytes.Buffer
	if err := WritePackage(&buf, pkg); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
