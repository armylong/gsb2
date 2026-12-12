package mosaic

import (
	"bufio"
	"encoding/binary"
	"io"
	"os"
	"strconv"
)

// OutputFormat selects the extraction encoding.
type OutputFormat int

const (
	// FormatText writes decimal tile ids, one requested row per line.
	FormatText OutputFormat = iota
	// FormatRaw writes the requested surface as little-endian uint32 ids,
	// row-major, exactly Region.W*Region.H*4 bytes.
	FormatRaw
)

// ExtractResult describes one extraction.
type ExtractResult struct {
	Ordinal     int
	Region      Region
	RowsWritten int
	Bytes       int64
	Warnings    []Warning
}

// ExtractPath reads exactly one image (ordinal is 1-based) and optionally a
// rectangular region of it, applying that image's patch records in order
// (last valid write wins). Only the requested surface is written to out.
//
// The whole package is scanned first so that damage in other images is
// reported but does not prevent reading this frame; patches for the target
// frame are retained in a sparse per-row overlay, and rows are streamed.
func ExtractPath(path string, ordinal int, reg Region, fmtOut OutputFormat, out io.Writer) (*ExtractResult, error) {
	if ordinal < 1 {
		return nil, pkgError(CodeImageNotFound, SegPackageHeader, -1, "图像序号从 1 开始", nil)
	}
	rep, patches, err := ScanPath(path, ScanOptions{KeepPatchesForOrdinal: ordinal})
	if err != nil {
		return nil, err
	}
	var idx *FrameIndex
	for _, f := range rep.Frames {
		if f.Ordinal == ordinal {
			idx = f
			break
		}
	}
	if idx == nil {
		avail := make([]int, 0, len(rep.Frames))
		for _, f := range rep.Frames {
			avail = append(avail, f.Ordinal)
		}
		return nil, frameError(ordinal, CodeImageNotFound, SegImageHeader, -1,
			"包内没有第 "+itoa(ordinal)+" 幅图像（实际帧序号: "+intList(avail)+"）", nil)
	}
	if idx.Err != nil {
		return nil, idx.Err
	}
	reg, rerr := reg.Normalize(idx.Header.Width, idx.Header.Height)
	if rerr != nil {
		return nil, frameError(ordinal, CodeRegion, SegImageHeader, idx.Offset, rerr.Error(), nil)
	}

	res := &ExtractResult{Ordinal: ordinal, Region: reg}
	for _, w := range rep.Warnings {
		if w.Image == ordinal {
			res.Warnings = append(res.Warnings, w)
		}
	}

	// Group patches by target row, preserving record order within a row.
	// Out-of-range records are skipped here; ScanPath already reported them
	// as warnings and they count as invalid changes.
	byY := make(map[uint32][]Patch)
	for _, p := range patches {
		if p.Y >= idx.Header.Height || p.X >= idx.Header.Width {
			continue
		}
		byY[p.Y] = append(byY[p.Y], p)
	}

	f, err := os.Open(path)
	if err != nil {
		return nil, pkgError(CodeIO, SegPackageHeader, -1, "无法重新打开包文件", err)
	}
	defer f.Close()
	size, _ := f.Seek(0, io.SeekEnd)
	span := FrameSpan(rep, idx, size)
	sec := io.NewSectionReader(f, idx.Offset, span)

	cw := &countingWriter{w: out}
	bw := bufio.NewWriterSize(cw, bufferSize)
	rawBuf := make([]byte, 4)

	hnd := FrameHandlers{
		OnRow: func(y int, cells []uint32) error {
			y64 := int64(y)
			if y64 < reg.Y0 || y64 >= reg.Y0+reg.H {
				return nil
			}
			// Apply this row's patches in record order. Repeated coverage of
			// the same cell is overwritten in order: the final assignment
			// is the last valid change. byY only holds in-bounds records.
			for _, p := range byY[uint32(y)] {
				cells[p.X] = p.Color
			}
			sub := cells[reg.X0 : reg.X0+reg.W]
			if fmtOut == FormatRaw {
				for _, c := range sub {
					binary.LittleEndian.PutUint32(rawBuf, c)
					if _, err := bw.Write(rawBuf); err != nil {
						return err
					}
				}
			} else if err := writeTextRow(bw, sub); err != nil {
				return err
			}
			res.RowsWritten++
			return nil
		},
	}
	if _, _, perr := ParseSection(sec, idx.Ordinal, hnd); perr != nil {
		return res, perr
	}
	if err := bw.Flush(); err != nil {
		return res, err
	}
	res.Bytes = cw.n
	return res, nil
}

// countingWriter counts bytes written.
type countingWriter struct {
	w io.Writer
	n int64
}

func (c *countingWriter) Write(p []byte) (int, error) {
	n, err := c.w.Write(p)
	c.n += int64(n)
	return n, err
}

// writeTextRow writes one row of decimal ids separated by single spaces and
// terminated by LF, without building a whole-line string.
func writeTextRow(w io.Writer, cells []uint32) error {
	var scratch [24]byte
	for i, c := range cells {
		if i > 0 {
			if _, err := w.Write([]byte{' '}); err != nil {
				return err
			}
		}
		b := strconv.AppendUint(scratch[:0], uint64(c), 10)
		if _, err := w.Write(b); err != nil {
			return err
		}
	}
	_, err := w.Write([]byte{'\n'})
	return err
}

func intList(vs []int) string {
	out := ""
	for i, v := range vs {
		if i > 0 {
			out += ","
		}
		out += strconv.Itoa(v)
	}
	return out
}
