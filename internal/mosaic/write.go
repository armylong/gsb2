package mosaic

import (
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"io"
)

var le = binary.LittleEndian

// PackageWriter writes a MOSAICPK package as a stream. It never buffers a
// whole image: rows are encoded one at a time into a reused scratch buffer.
type PackageWriter struct {
	w io.Writer
	n int64 // bytes written
}

// NewPackageWriter writes the current-format (v2) package header.
func NewPackageWriter(w io.Writer) (*PackageWriter, error) {
	pw := &PackageWriter{w: w}
	hdr := make([]byte, PackageHeaderSize)
	copy(hdr[0:8], PackageMagic)
	le.PutUint16(hdr[8:10], FormatV2)
	le.PutUint16(hdr[10:12], 0) // flags
	le.PutUint32(hdr[12:16], PackageHeaderSize)
	le.PutUint32(hdr[16:20], 1) // writer/header layout version
	// hdr[20:24] reserved zero
	le.PutUint32(hdr[24:28], crc32.ChecksumIEEE(hdr[:24]))
	// hdr[28:32] reserved zero
	if _, err := pw.w.Write(hdr); err != nil {
		return nil, err
	}
	pw.n += PackageHeaderSize
	return pw, nil
}

// BytesWritten reports the number of bytes emitted so far.
func (pw *PackageWriter) BytesWritten() int64 { return pw.n }

// BeginFrame starts a new image frame and writes its checksummed header.
// The caller must write exactly Header.Height rows (via WriteRow) and, when
// Header.PatchLayout == PatchLayoutRecords, any number of patches (via
// WritePatch), then call EndFrame.
func (pw *PackageWriter) BeginFrame(h FrameHeader) (*FrameWriter, error) {
	if h.Width < 1 || h.Width > MaxDimension || h.Height < 1 || h.Height > MaxDimension {
		return nil, pkgError(CodeLimit, SegImageHeader, pw.n,
			"图像尺寸超出允许上限", nil)
	}
	if h.Encoding != EncUVarint {
		return nil, pkgError(CodeUnsupportedVer, SegImageHeader, pw.n,
			"不支持的格子编号编码", nil)
	}
	if h.PatchLayout != PatchLayoutAbsent && h.PatchLayout != PatchLayoutRecords {
		return nil, pkgError(CodeBadHeader, SegImageHeader, pw.n,
			"未知的换色段布局标记", nil)
	}
	if h.DeclaredRows == 0 {
		h.DeclaredRows = h.Height
	}
	if h.DeclaredRows != h.Height {
		return nil, pkgError(CodeSizeMismatch, SegImageHeader, pw.n,
			"表头声明行数与高度不一致", nil)
	}

	fw := &FrameWriter{pw: pw, h: crc32.NewIEEE(), header: h}
	hdr := make([]byte, FrameHeaderSize)
	copy(hdr[0:4], FrameMagic)
	le.PutUint32(hdr[4:8], FrameHeaderSize)
	le.PutUint16(hdr[8:10], HeaderVersion)
	le.PutUint16(hdr[10:12], h.Flags)
	le.PutUint32(hdr[12:16], h.Width)
	le.PutUint32(hdr[16:20], h.Height)
	hdr[20] = h.Encoding
	hdr[21] = h.PatchLayout
	// hdr[22:24] reserved
	// hdr[24:28] reserved
	// hdr[28:36] reserved u64
	le.PutUint32(hdr[36:40], h.DeclaredRows)
	// hdr[40:52] reserved
	le.PutUint32(hdr[52:56], crc32.ChecksumIEEE(hdr[:52]))
	if err := fw.writeFrameBytes(hdr); err != nil {
		return nil, err
	}
	return fw, nil
}

// FrameWriter streams one image frame.
type FrameWriter struct {
	pw             *PackageWriter
	h              hash32
	header         FrameHeader
	rowScratch     []byte
	patchScratch   []byte
	rowsWritten    int
	patchesWritten int
	ended          bool
}

// hash32 is the subset of hash.Hash32 used while framing.
type hash32 interface {
	Write(p []byte) (n int, err error)
	Sum32() uint32
	Reset()
}

// writeFrameBytes emits bytes that belong to the frame and therefore are
// covered by the frame CRC.
func (fw *FrameWriter) writeFrameBytes(b []byte) error {
	if _, err := fw.pw.w.Write(b); err != nil {
		return err
	}
	fw.pw.n += int64(len(b))
	_, _ = fw.h.Write(b)
	return nil
}

func (fw *FrameWriter) writeU32(v uint32) error {
	var b [4]byte
	le.PutUint32(b[:], v)
	return fw.writeFrameBytes(b[:])
}

// WriteRow appends one row. len(cells) must equal the frame width.
// Tile ids are encoded as uvarint; the row block carries its byte length
// and an independent CRC32 so a damaged row is localized precisely.
func (fw *FrameWriter) WriteRow(cells []uint32) error {
	if fw.ended {
		return pkgError(CodeBadHeader, SegImageHeader, fw.pw.n, "帧已经结束，不能再写行", nil)
	}
	if len(cells) != int(fw.header.Width) {
		return frameError(0, CodeSizeMismatch, SegBaseRowPrefix+itoa(fw.rowsWritten+1),
			fw.pw.n, "写入的行格子数与图像宽度不一致", nil)
	}
	fw.rowScratch = fw.rowScratch[:0]
	for _, c := range cells {
		var vb [binary.MaxVarintLen32]byte
		n := binary.PutUvarint(vb[:], uint64(c))
		fw.rowScratch = append(fw.rowScratch, vb[:n]...)
	}
	if len(fw.rowScratch) > MaxRowBytes {
		return frameError(0, CodeLimit, SegBaseRowPrefix+itoa(fw.rowsWritten+1), fw.pw.n,
			"行编码长度超过允许上限", nil)
	}
	var lenBuf [4]byte
	le.PutUint32(lenBuf[:], uint32(len(fw.rowScratch)))

	rc := crc32.NewIEEE()
	_, _ = rc.Write(lenBuf[:])
	_, _ = rc.Write(fw.rowScratch)
	rowCRC := rc.Sum32()

	if err := fw.writeFrameBytes(lenBuf[:]); err != nil {
		return err
	}
	if err := fw.writeFrameBytes(fw.rowScratch); err != nil {
		return err
	}
	var crcBuf [4]byte
	le.PutUint32(crcBuf[:], rowCRC)
	if err := fw.writeFrameBytes(crcBuf[:]); err != nil {
		return err
	}
	fw.rowsWritten++
	return nil
}

// WritePatch appends one recolor record in overwrite order.
func (fw *FrameWriter) WritePatch(p Patch) error {
	if fw.ended {
		return pkgError(CodeBadHeader, SegImageHeader, fw.pw.n, "帧已经结束，不能再写换色记录", nil)
	}
	if fw.header.PatchLayout != PatchLayoutRecords {
		return frameError(0, CodeBadPatch, SegPatchRecordPref+itoa(fw.patchesWritten+1),
			fw.pw.n, "该帧没有换色段布局，不能写换色记录", nil)
	}
	if fw.patchesWritten >= MaxPatchRecords {
		return frameError(0, CodeLimit, SegPatchRecordPref+itoa(fw.patchesWritten+1), fw.pw.n,
			"单幅换色记录数超过允许上限", nil)
	}
	fw.patchScratch = fw.patchScratch[:0]
	var xy [8]byte
	le.PutUint32(xy[0:4], p.X)
	le.PutUint32(xy[4:8], p.Y)
	fw.patchScratch = append(fw.patchScratch, xy[:]...)
	var cb [binary.MaxVarintLen32]byte
	n := binary.PutUvarint(cb[:], uint64(p.Color))
	fw.patchScratch = append(fw.patchScratch, cb[:n]...)

	recLen := len(fw.patchScratch)
	var lenBuf [4]byte
	le.PutUint32(lenBuf[:], uint32(recLen))
	rc := crc32.NewIEEE()
	_, _ = rc.Write(lenBuf[:])
	_, _ = rc.Write(fw.patchScratch)

	if err := fw.writeFrameBytes(lenBuf[:]); err != nil {
		return err
	}
	if err := fw.writeFrameBytes(fw.patchScratch); err != nil {
		return err
	}
	var crcBuf [4]byte
	le.PutUint32(crcBuf[:], rc.Sum32())
	if err := fw.writeFrameBytes(crcBuf[:]); err != nil {
		return err
	}
	fw.patchesWritten++
	return nil
}

// EndFrame writes the patch terminator (if needed) and the frame CRC
// trailer.
func (fw *FrameWriter) EndFrame() error {
	if fw.ended {
		return nil
	}
	if fw.rowsWritten != int(fw.header.Height) {
		return frameError(0, CodeSizeMismatch, SegImageHeader, fw.pw.n,
			fmt.Sprintf("实际写入 %d 行，表头高度为 %d", fw.rowsWritten, fw.header.Height), nil)
	}
	if fw.header.PatchLayout == PatchLayoutRecords {
		if err := fw.writeU32(0); err != nil { // patch-section terminator
			return err
		}
	}
	// Trailer CRC is not covered by itself: emit it directly.
	var tb [4]byte
	le.PutUint32(tb[:], fw.h.Sum32())
	if _, err := fw.pw.w.Write(tb[:]); err != nil {
		return err
	}
	fw.pw.n += 4
	fw.ended = true
	return nil
}

// itoa is a tiny allocation-free integer formatter for segment suffixes.
func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}
