package mosaic

import (
	"encoding/binary"
	"hash/crc32"
	"os"
	"path/filepath"
	"strings"
)

// LegacySampleText is the hand-written line dialect sample shipped under
// examples/. It exercises multiple sizes, transparent cells, both patch
// spellings, repeated coverage of one cell (last write wins) and one
// out-of-range invalid change.
const LegacySampleText = `# 镶嵌画旧图案包（文本生产方言样例）
# 0 表示透明格；@image 声明 宽 高；行内是一行行彩砖编号
@image 6 4
1 2 0 4 5 6
7 8 9 10 0 12
13 14 15 16 17 18
0 20 21 22 23 0
@patch 2 1 9
@patch 2 1 3
@patch x=0 y=0 color=7
@patch 9 9 5

# 更早的写法：IMAGE 宽 高，换色行用 PATCH
IMAGE 3 3
1 0 3
4 5 6
7 0 9
PATCH 1 1 8

# 键值式表头，纯底图
@image width=4 height=2
25 26 0 28
0 30 31 0
`

// OldProductionText is the oldest line-only dialect: several images, no
// recolor section at all.
const OldProductionText = `# 最早的生产文件：只有一行行彩砖编号，用 IMAGE 头分幅
IMAGE 5 3
1 2 3 0 5
6 0 8 9 10
11 12 13 14 15
PATTERN 4 2
16 17 18 19
0 21 0 23
`

// WriteExamples materializes the demo tree under dir:
//
//	dir/sample.legacy.txt          rich text dialect sample
//	dir/old-production.txt         oldest line-only dialect
//	dir/sample.mpk                 imported current-format package
//	dir/cases/good-three.mpk       three healthy deterministic images
//	dir/cases/old-v1.mpk           old binary format (version 1, no patches)
//	dir/cases/bad-*.mpk            every required corruption class
func WriteExamples(dir string) error {
	if err := os.MkdirAll(filepath.Join(dir, "cases"), 0o755); err != nil {
		return err
	}
	if err := writeFile(filepath.Join(dir, "sample.legacy.txt"), []byte(LegacySampleText)); err != nil {
		return err
	}
	if err := writeFile(filepath.Join(dir, "old-production.txt"), []byte(OldProductionText)); err != nil {
		return err
	}

	sampleMPK := filepath.Join(dir, "sample.mpk")
	sf, err := os.Create(sampleMPK)
	if err != nil {
		return err
	}
	if _, err := ImportText(strings.NewReader(LegacySampleText), sf); err != nil {
		sf.Close()
		return err
	}
	if err := sf.Close(); err != nil {
		return err
	}

	specs, err := ParseSpecs("24x16:seed=1:patches=6,40x60:seed=2:patches=12,12x12:seed=3:patches=4")
	if err != nil {
		return err
	}
	goodPath := filepath.Join(dir, "cases", "good-three.mpk")
	if err := GenerateFile(goodPath, specs); err != nil {
		return err
	}

	if err := writeOldV1Case(filepath.Join(dir, "cases", "old-v1.mpk")); err != nil {
		return err
	}
	if err := writeMutationCases(dir, goodPath); err != nil {
		return err
	}
	if err := writeCraftedCases(dir); err != nil {
		return err
	}
	return nil
}

func writeFile(path string, data []byte) error {
	return os.WriteFile(path, data, 0o644)
}

// --- raw wire builders used only to craft adversarial fixtures ----------

func appendU32(b []byte, v uint32) []byte {
	var x [4]byte
	binary.LittleEndian.PutUint32(x[:], v)
	return append(b, x[:]...)
}

func u32Bytes(v uint32) []byte {
	var b [4]byte
	binary.LittleEndian.PutUint32(b[:], v)
	return b[:]
}

// buildPackageHeader assembles the 32-byte package header.
func buildPackageHeader(version uint16) []byte {
	h := make([]byte, PackageHeaderSize)
	copy(h[0:8], PackageMagic)
	binary.LittleEndian.PutUint16(h[8:10], version)
	binary.LittleEndian.PutUint32(h[12:16], PackageHeaderSize)
	binary.LittleEndian.PutUint32(h[16:20], 1)
	binary.LittleEndian.PutUint32(h[24:28], crc32.ChecksumIEEE(h[:24]))
	return h
}

// assembleFrame wraps a raw body (row blocks + optional patch bytes) in a
// valid header and frame CRC trailer.
func assembleFrame(h FrameHeader, body []byte) []byte {
	hb := make([]byte, FrameHeaderSize)
	copy(hb[0:4], FrameMagic)
	binary.LittleEndian.PutUint32(hb[4:8], FrameHeaderSize)
	binary.LittleEndian.PutUint16(hb[8:10], HeaderVersion)
	binary.LittleEndian.PutUint16(hb[10:12], h.Flags)
	binary.LittleEndian.PutUint32(hb[12:16], h.Width)
	binary.LittleEndian.PutUint32(hb[16:20], h.Height)
	hb[20] = h.Encoding
	hb[21] = h.PatchLayout
	binary.LittleEndian.PutUint32(hb[36:40], h.DeclaredRows)
	binary.LittleEndian.PutUint32(hb[52:56], crc32.ChecksumIEEE(hb[:52]))

	out := make([]byte, 0, len(hb)+len(body)+4)
	out = append(out, hb...)
	out = append(out, body...)
	frameCRC := crc32.ChecksumIEEE(out)
	out = append(out, u32Bytes(frameCRC)...)
	return out
}

// rowBlockBytes builds a checksummed row block from encoded payload.
func rowBlockBytes(payload []byte) []byte {
	var b []byte
	b = appendU32(b, uint32(len(payload)))
	b = append(b, payload...)
	rc := crc32.NewIEEE()
	rc.Write(u32Bytes(uint32(len(payload))))
	rc.Write(payload)
	b = appendU32(b, rc.Sum32())
	return b
}

func encodeCells(cells []uint32) []byte {
	var p []byte
	var vb [binary.MaxVarintLen32]byte
	for _, c := range cells {
		n := binary.PutUvarint(vb[:], uint64(c))
		p = append(p, vb[:n]...)
	}
	return p
}

func patchSectionBytes(patches []Patch) []byte {
	var body []byte
	for _, p := range patches {
		payload := make([]byte, 0, 13)
		payload = appendU32(payload, p.X)
		payload = appendU32(payload, p.Y)
		var vb [binary.MaxVarintLen32]byte
		n := binary.PutUvarint(vb[:], uint64(p.Color))
		payload = append(payload, vb[:n]...)
		body = appendU32(body, uint32(len(payload)))
		body = append(body, payload...)
		rc := crc32.NewIEEE()
		rc.Write(u32Bytes(uint32(len(payload))))
		rc.Write(payload)
		body = appendU32(body, rc.Sum32())
	}
	body = appendU32(body, 0) // terminator
	return body
}

func writeOldV1Case(path string) error {
	// Version 1 package: two patchless frames using PatchLayoutAbsent.
	var body1 []byte
	for _, row := range [][]uint32{
		{1, 2, 0, 4, 5},
		{6, 0, 8, 9, 10},
		{11, 12, 13, 14, 15},
	} {
		body1 = append(body1, rowBlockBytes(encodeCells(row))...)
	}
	f1 := assembleFrame(FrameHeader{
		Width: 5, Height: 3, Encoding: EncUVarint, PatchLayout: PatchLayoutAbsent, DeclaredRows: 3,
	}, body1)

	var body2 []byte
	for _, row := range [][]uint32{{0, 0, 7}, {8, 0, 0}} {
		body2 = append(body2, rowBlockBytes(encodeCells(row))...)
	}
	f2 := assembleFrame(FrameHeader{
		Width: 3, Height: 2, Encoding: EncUVarint, PatchLayout: PatchLayoutAbsent, DeclaredRows: 2,
	}, body2)

	pkg := append(buildPackageHeader(FormatV1), f1...)
	pkg = append(pkg, f2...)
	return writeFile(path, pkg)
}

func writeMutationCases(dir, goodPath string) error {
	data, err := os.ReadFile(goodPath)
	if err != nil {
		return err
	}
	rep, _, err := ScanPath(goodPath, ScanOptions{})
	if err != nil {
		return err
	}
	if len(rep.Frames) < 3 {
		return nil
	}
	f2 := rep.Frames[1]
	cases := map[string][]byte{}

	// Half truncation landing inside image 2's base rows.
	cut := f2.RowStart + 250
	if cut > int64(len(data)) {
		cut = int64(len(data)) / 2
	}
	cases["bad-truncated.mpk"] = append([]byte(nil), data[:cut]...)

	// Flip a payload byte in image 2 row 1 -> stale row CRC.
	rowPayload := f2.RowStart + 4 // skip row length prefix
	bad := append([]byte(nil), data...)
	bad[rowPayload+3] ^= 0xFF
	cases["bad-row-crc.mpk"] = bad

	// Flip a width byte in image 2 header -> header CRC failure.
	badH := append([]byte(nil), data...)
	badH[f2.Offset+12] ^= 0xFF
	cases["bad-header-crc.mpk"] = badH

	// Corrupt a patch record payload in image 2 -> patch-record CRC, with
	// image 3 still intact after resync.
	if f2.PatchStart > 0 {
		badP := append([]byte(nil), data...)
		// Patch record: [u32 recLen][u32 x][u32 y][color...] ; mutate x.
		idx := f2.PatchStart + 4 + 2
		if idx < int64(len(badP)) {
			badP[idx] ^= 0x01
			cases["bad-patch-crc.mpk"] = badP
		}
	}

	for name, b := range cases {
		if err := writeFile(filepath.Join(dir, name), b); err != nil {
			return err
		}
	}
	return nil
}

func writeCraftedCases(dir string) error {
	// Gross dimension declaration: rejected at header before allocation.
	big := assembleFrame(FrameHeader{
		Width: 5_000_000, Height: 1, Encoding: EncUVarint,
		PatchLayout: PatchLayoutRecords, DeclaredRows: 1,
	}, nil)
	if err := writeFile(filepath.Join(dir, "bad-oversize.mpk"),
		append(buildPackageHeader(FormatV2), big...)); err != nil {
		return err
	}

	// Row block with an enormous declared length.
	badLenBody := appendU32(nil, 0xFFFFFFF0)
	badLen := assembleFrame(FrameHeader{
		Width: 4, Height: 1, Encoding: EncUVarint,
		PatchLayout: PatchLayoutAbsent, DeclaredRows: 1,
	}, badLenBody)
	if err := writeFile(filepath.Join(dir, "bad-rowlen.mpk"),
		append(buildPackageHeader(FormatV2), badLen...)); err != nil {
		return err
	}

	// Truncated varint inside an otherwise checksum-valid row.
	encBad := rowBlockBytes([]byte{0xFF, 0xFF, 0xFF})
	badEnc := assembleFrame(FrameHeader{
		Width: 4, Height: 1, Encoding: EncUVarint,
		PatchLayout: PatchLayoutAbsent, DeclaredRows: 1,
	}, encBad)
	if err := writeFile(filepath.Join(dir, "bad-encoding.mpk"),
		append(buildPackageHeader(FormatV2), badEnc...)); err != nil {
		return err
	}

	// Header says 4 columns on row 2 but the row encodes 6 cells:
	// self-reported size contradicts data.
	sizeBody := append(rowBlockBytes(encodeCells([]uint32{1, 2, 3, 4})),
		rowBlockBytes(encodeCells([]uint32{1, 2, 3, 4, 5, 6}))...)
	badSize := assembleFrame(FrameHeader{
		Width: 4, Height: 2, Encoding: EncUVarint,
		PatchLayout: PatchLayoutAbsent, DeclaredRows: 2,
	}, sizeBody)
	if err := writeFile(filepath.Join(dir, "bad-size.mpk"),
		append(buildPackageHeader(FormatV2), badSize...)); err != nil {
		return err
	}

	// Bad package magic.
	badMagic := append(buildPackageHeader(FormatV2),
		assembleFrame(FrameHeader{Width: 2, Height: 1, Encoding: EncUVarint,
			PatchLayout: PatchLayoutAbsent, DeclaredRows: 1},
			rowBlockBytes(encodeCells([]uint32{1, 2})))...)
	copy(badMagic[0:8], "XXXXXXXX")
	if err := writeFile(filepath.Join(dir, "bad-magic.mpk"), badMagic); err != nil {
		return err
	}

	// Package header truncated to a few bytes.
	if err := writeFile(filepath.Join(dir, "bad-pkg-trunc.mpk"),
		[]byte("MOSAICPK\x02\x00\x00\x00\x20")); err != nil {
		return err
	}
	return nil
}
