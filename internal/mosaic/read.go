package mosaic

import (
	"bufio"
	"encoding/binary"
	"hash/crc32"
	"io"
	"os"
	"strconv"
)

// bufferSize is the per-file read buffer. It stays small so streaming
// commands keep a low resident footprint on hundred-million-cell packages.
const bufferSize = 1 << 16

// countingReader wraps a reader and counts bytes pulled from it.
type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// logicalPos reports how many bytes the parser has logically consumed from
// the underlying reader: bytes pulled by bufio minus bytes still buffered.
func logicalPos(cr *countingReader, br *bufio.Reader) int64 {
	return cr.n - int64(br.Buffered())
}

// FrameHandlers receives decoded content while a frame body is parsed.
// The cells slice passed to OnRow is reused and must not be retained.
type FrameHandlers struct {
	OnRow     func(row int, cells []uint32) error
	OnPatch   func(p Patch, recordIndex int) error
	OnWarning func(Warning)
	// OnPatchSectionStart, when set, is called once with the absolute
	// stream offset of the patch section's first length field.
	OnPatchSectionStart func(absOffset int64)
}

type bodyStats struct {
	rows    int
	patches int
}

// frameReader reads one frame and maintains the running frame CRC over
// every byte that belongs to the frame (the final trailer is read outside
// the hashed path).
type frameReader struct {
	br      *bufio.Reader
	h       hash32
	ordinal int
	start   int64
	off     int64 // bytes consumed relative to frame start

	payload []byte
	cells   []uint32
}

func newFrameReader(br *bufio.Reader, ordinal int, start int64, seed []byte) *frameReader {
	fr := &frameReader{br: br, h: crc32.NewIEEE(), ordinal: ordinal, start: start}
	if len(seed) > 0 {
		_, _ = fr.h.Write(seed)
		fr.off += int64(len(seed))
	}
	return fr
}

func (fr *frameReader) absOff() int64 { return fr.start + fr.off }

// readFull reads exactly len(p) bytes, feeding them to the frame CRC.
func (fr *frameReader) readFull(p []byte, segment string) *Error {
	_, err := io.ReadFull(fr.br, p)
	if err != nil {
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			return frameError(fr.ordinal, CodeTruncated, segment, fr.absOff(),
				"数据在该段中途截断", err)
		}
		return frameError(fr.ordinal, CodeIO, segment, fr.absOff(), "读取失败", err)
	}
	_, _ = fr.h.Write(p)
	fr.off += int64(len(p))
	return nil
}

func (fr *frameReader) readU32(segment string) (uint32, *Error) {
	var b [4]byte
	if e := fr.readFull(b[:], segment); e != nil {
		return 0, e
	}
	return le.Uint32(b[:]), nil
}

// readPackageHeader validates the 32-byte file header. Package-level
// failure is fatal: without a valid container header no image boundary can
// be trusted.
func readPackageHeader(br *bufio.Reader) (uint16, *Error) {
	hdr := make([]byte, PackageHeaderSize)
	if _, err := io.ReadFull(br, hdr); err != nil {
		return 0, pkgError(CodeTruncated, SegPackageHeader, 0,
			"包头不足 32 字节，文件已截断", err)
	}
	if string(hdr[0:8]) != PackageMagic {
		return 0, pkgError(CodeBadMagic, SegPackageHeader, 0,
			"不是 MOSAICPK 包（魔数不匹配）", nil)
	}
	storedCRC := le.Uint32(hdr[24:28])
	if crc32.ChecksumIEEE(hdr[:24]) != storedCRC {
		return 0, pkgError(CodeHeaderCRC, SegPackageHeader, 24,
			"包头 CRC32 校验失败，包头已损坏", nil)
	}
	hs := le.Uint32(hdr[12:16])
	if hs != PackageHeaderSize {
		return 0, pkgError(CodeBadHeader, SegPackageHeader, 12,
			"包头长度字段异常", nil)
	}
	version := le.Uint16(hdr[8:10])
	if version != FormatV1 && version != FormatV2 {
		return 0, pkgError(CodeUnsupportedVer, SegPackageHeader, 8,
			"不支持的包格式版本", nil)
	}
	return version, nil
}

// validateFrameHeader checks the 56-byte image header and returns the
// decoded fields. hb is the complete header including the 4 magic bytes.
func validateFrameHeader(hb []byte, ordinal int) (FrameHeader, *Error) {
	h := FrameHeader{}
	if len(hb) != FrameHeaderSize {
		return h, frameError(ordinal, CodeTruncated, SegImageHeader, -1,
			"图像头不足 56 字节", nil)
	}
	off := int64(0) // caller supplies absolute offset via wrapper if needed
	_ = off
	if string(hb[0:4]) != FrameMagic {
		return h, frameError(ordinal, CodeBadMagic, SegImageHeader, -1,
			"图像帧魔数不匹配", nil)
	}
	if le.Uint32(hb[4:8]) != FrameHeaderSize {
		return h, frameError(ordinal, CodeBadHeader, SegImageHeader, -1,
			"图像头长度字段异常", nil)
	}
	if le.Uint16(hb[8:10]) != HeaderVersion {
		return h, frameError(ordinal, CodeUnsupportedVer, SegImageHeader, -1,
			"不支持的图像头版本", nil)
	}
	h.Flags = le.Uint16(hb[10:12])
	h.Width = le.Uint32(hb[12:16])
	h.Height = le.Uint32(hb[16:20])
	h.Encoding = hb[20]
	h.PatchLayout = hb[21]
	h.DeclaredRows = le.Uint32(hb[36:40])

	if crc32.ChecksumIEEE(hb[:52]) != le.Uint32(hb[52:56]) {
		return h, frameError(ordinal, CodeHeaderCRC, SegImageHeader, -1,
			"图像头 CRC32 校验失败（尺寸或字段可能已损坏）", nil)
	}
	if h.Encoding != EncUVarint {
		return h, frameError(ordinal, CodeUnsupportedVer, SegImageHeader, -1,
			"不支持的格子编号编码", nil)
	}
	if h.PatchLayout != PatchLayoutAbsent && h.PatchLayout != PatchLayoutRecords {
		return h, frameError(ordinal, CodeBadHeader, SegImageHeader, -1,
			"未知的换色段布局标记", nil)
	}
	if h.Width < 1 || h.Width > MaxDimension || h.Height < 1 || h.Height > MaxDimension {
		return h, frameError(ordinal, CodeLimit, SegImageHeader, -1,
			fmtLimitDim(h.Width, h.Height), nil)
	}
	if h.DeclaredRows != h.Height {
		return h, frameError(ordinal, CodeSizeMismatch, SegImageHeader, -1,
			"自报行数与高度字段矛盾", nil)
	}
	return h, nil
}

func fmtLimitDim(w, h uint32) string {
	return "图像尺寸 " + u32Str(w) + "x" + u32Str(h) +
		" 超过允许上限 " + u32Str(MaxDimension) + "x" + u32Str(MaxDimension) +
		"，拒绝按声明分配内存"
}

func u32Str(v uint32) string {
	return strconv.FormatUint(uint64(v), 10)
}

// decodeRowPayload decodes exactly width uvarint cell ids from payload into
// dst (len(dst)==width) and requires the payload to be consumed exactly
// (catches row cell-count mismatches and trailing/garbage bytes).
func decodeRowPayload(payload []byte, dst []uint32, ordinal int, segment string) *Error {
	width := len(dst)
	off := 0
	for i := 0; i < width; i++ {
		v, n := binary.Uvarint(payload[off:])
		if n == 0 {
			return frameError(ordinal, CodeEncoding, segment, -1,
				"行内彩砖编号的变长编码不完整（局部编码损坏）", nil)
		}
		if n < 0 || v > uint64(^uint32(0)) {
			return frameError(ordinal, CodeEncoding, segment, -1,
				"行内彩砖编号超出 uint32 范围", nil)
		}
		dst[i] = uint32(v)
		off += n
	}
	if off != len(payload) {
		return frameError(ordinal, CodeSizeMismatch, segment, -1,
			"行字节长度与按宽度解码出的格子数矛盾（声明尺寸与数据不符）", nil)
	}
	return nil
}

func decodePatchPayload(p []byte, ordinal int, segment string) (Patch, *Error) {
	var pa Patch
	if len(p) < 9 {
		return pa, frameError(ordinal, CodeBadPatch, segment, -1,
			"换色记录载荷过短", nil)
	}
	pa.X = le.Uint32(p[0:4])
	pa.Y = le.Uint32(p[4:8])
	v, n := binary.Uvarint(p[8:])
	if n <= 0 || 8+n != len(p) || v > uint64(^uint32(0)) {
		return pa, frameError(ordinal, CodeEncoding, segment, -1,
			"换色记录的颜色编号编码损坏", nil)
	}
	pa.Color = uint32(v)
	return pa, nil
}

// parseFrameBody consumes the rows, optional patch section and trailer of a
// frame whose header has already been validated.
func parseFrameBody(fr *frameReader, h FrameHeader, hnd FrameHandlers) (bodyStats, *Error) {
	var st bodyStats

	// --- base rows -------------------------------------------------------
	for row := 0; row < int(h.Height); row++ {
		seg := SegBaseRowPrefix + itoa(row+1)
		rowStart := fr.absOff() // offset of this row's length prefix
		rowLen, errE := fr.readU32(seg)
		if errE != nil {
			return st, errE
		}
		if rowLen < 1 || int(rowLen) > MaxRowBytes {
			return st, frameError(fr.ordinal, CodeLimit, seg, fr.absOff(),
				"行块声明长度 "+u32Str(rowLen)+" 超出允许上限，拒绝读取", nil)
		}
		if cap(fr.payload) < int(rowLen) {
			fr.payload = make([]byte, rowLen)
		} else {
			fr.payload = fr.payload[:rowLen]
		}
		payload := fr.payload
		if errE := fr.readFull(payload, seg); errE != nil {
			return st, errE
		}

		// Independent row CRC over [length prefix][payload].
		var lenBuf [4]byte
		le.PutUint32(lenBuf[:], rowLen)
		rc := crc32.NewIEEE()
		_, _ = rc.Write(lenBuf[:])
		_, _ = rc.Write(payload)
		storedRowCRC, errE := fr.readU32(seg)
		if errE != nil {
			return st, errE
		}
		if storedRowCRC != rc.Sum32() {
			return st, frameError(fr.ordinal, CodeRowCRC, seg, fr.absOff()-4,
				"行 CRC32 不匹配，该行数据损坏", nil)
		}

		// Decode into the reusable cell slice.
		if cap(fr.cells) < int(h.Width) {
			fr.cells = make([]uint32, h.Width)
		}
		rowCells := fr.cells[:h.Width]
		if e := decodeRowPayload(payload, rowCells, fr.ordinal, seg); e != nil {
			e.Offset = rowStart
			return st, e
		}
		if hnd.OnRow != nil {
			if err := hnd.OnRow(row, rowCells); err != nil {
				return st, frameError(fr.ordinal, CodeIO, seg, fr.absOff(),
					"行处理回调失败", err)
			}
		}
		st.rows++
	}

	// --- local recolor records ------------------------------------------
	if h.PatchLayout == PatchLayoutRecords {
		if hnd.OnPatchSectionStart != nil {
			hnd.OnPatchSectionStart(fr.absOff())
		}
		for rec := 0; ; rec++ {
			seg := SegPatchRecordPref + itoa(rec+1)
			recStart := fr.absOff() // offset of this record's length prefix
			recLen, errE := fr.readU32(seg)
			if errE != nil {
				return st, errE
			}
			if recLen == 0 {
				// Section terminator; the u32(0) was hashed as frame bytes.
				break
			}
			if recLen < 9 || int(recLen) > MaxPatchRecordBytes {
				return st, frameError(fr.ordinal, CodeSizeMismatch, seg, fr.absOff(),
					"换色记录长度异常", nil)
			}
			if rec >= MaxPatchRecords {
				return st, frameError(fr.ordinal, CodeLimit, seg, fr.absOff(),
					"单幅换色记录数超过允许上限", nil)
			}
			recPayload := make([]byte, recLen)
			if errE := fr.readFull(recPayload, seg); errE != nil {
				return st, errE
			}
			var lenBuf [4]byte
			le.PutUint32(lenBuf[:], recLen)
			rc := crc32.NewIEEE()
			_, _ = rc.Write(lenBuf[:])
			_, _ = rc.Write(recPayload)
			storedRecCRC, errE := fr.readU32(seg)
			if errE != nil {
				return st, errE
			}
			if storedRecCRC != rc.Sum32() {
				return st, frameError(fr.ordinal, CodeRecordCRC, seg, fr.absOff()-4,
					"换色记录 CRC32 不匹配，该段编码损坏", nil)
			}
			p, errE := decodePatchPayload(recPayload, fr.ordinal, seg)
			if errE != nil {
				errE.Offset = recStart
				return st, errE
			}
			if p.X >= h.Width || p.Y >= h.Height {
				w := Warning{Image: fr.ordinal, Segment: seg,
					Message: "换色坐标 (" + u32Str(p.X) + "," + u32Str(p.Y) +
						") 超出图面 " + u32Str(h.Width) + "x" + u32Str(h.Height) +
						"，按无效变化忽略"}
				if hnd.OnWarning != nil {
					hnd.OnWarning(w)
				}
			}
			if hnd.OnPatch != nil {
				if err := hnd.OnPatch(p, rec); err != nil {
					return st, frameError(fr.ordinal, CodeIO, seg, fr.absOff(),
						"换色处理回调失败", err)
				}
			}
			st.patches++
		}
	}

	// --- frame trailer CRC ----------------------------------------------
	var trailer [4]byte
	if _, err := io.ReadFull(fr.br, trailer[:]); err != nil {
		return st, frameError(fr.ordinal, CodeTruncated, SegFrameTrailer, fr.absOff(),
			"帧尾 CRC 不足 4 字节，帧被截断", err)
	}
	if le.Uint32(trailer[:]) != fr.h.Sum32() {
		return st, frameError(fr.ordinal, CodeFrameCRC, SegFrameTrailer, fr.absOff(),
			"整帧 CRC32 不匹配，帧内存在未定位的损坏", nil)
	}
	return st, nil
}

// pendingFrame is a frame header already located and validated, with the
// reader positioned at the first body byte.
type pendingFrame struct {
	ordinal int
	offset  int64
	hdr     FrameHeader
	fr      *frameReader
}

// scanner drives a whole-package walk with resynchronization.
type scanner struct {
	cr  *countingReader
	br  *bufio.Reader
	seq int
}

func newScanner(r io.Reader) *scanner {
	cr, ok := r.(*countingReader)
	if !ok {
		cr = &countingReader{r: r}
	}
	return &scanner{cr: cr, br: bufio.NewReaderSize(cr, bufferSize)}
}

func (s *scanner) pos() int64 { return logicalPos(s.cr, s.br) }

// readExact4 reads four bytes at a frame boundary.
func (s *scanner) readExact4() ([4]byte, error) {
	var b [4]byte
	_, err := io.ReadFull(s.br, b[:])
	return b, err
}

// resyncHeader scans the stream forward for the next frame with a valid
// header. Seed holds bytes already consumed while looking for the marker
// (nil when the scan starts at a fresh position). On success it accounts the
// candidate as the next ordinal (s.seq++); callers are responsible for
// already accounting any damaged slot that preceded the scan. It returns
// nil at EOF or when no trustworthy header is found.
func (s *scanner) resyncHeader(seed []byte) *pendingFrame {
	var window [4]byte
	have := 0
	feed := func(b byte) {
		if have < 4 {
			window[have] = b
			have++
		} else {
			copy(window[:3], window[1:])
			window[3] = b
		}
	}
	for _, b := range seed {
		feed(b)
	}
	for {
		b, err := s.br.ReadByte()
		if err != nil {
			return nil // EOF or read error: no further frame
		}
		feed(b)
		if have < 4 || string(window[:]) != FrameMagic {
			continue
		}
		magicEnd := s.pos()
		candStart := magicEnd - 4
		var rest [FrameHeaderSize - 4]byte
		if _, err := io.ReadFull(s.br, rest[:]); err != nil {
			// Candidate header truncated: keep scanning after what we have.
			have = 0
			continue
		}
		var hb [FrameHeaderSize]byte
		copy(hb[0:4], FrameMagic)
		copy(hb[4:], rest[:])
		h, herr := validateFrameHeader(hb[:], s.seq+1)
		if herr != nil {
			// Plausible marker but invalid header: binary noise or a damaged
			// header; keep looking for the real next frame.
			have = 0
			continue
		}
		s.seq++
		fr := newFrameReader(s.br, s.seq, candStart, hb[:])
		return &pendingFrame{ordinal: s.seq, offset: candStart, hdr: h, fr: fr}
	}
}

// readHeader consumes and validates the 52 bytes following an already read
// 4-byte magic. The returned pendingFrame is non-nil even when *Error is
// non-nil so the caller can inspect the reader position.
func (s *scanner) readHeader(ord int, start int64, mg [4]byte) (*pendingFrame, *Error) {
	fr := newFrameReader(s.br, ord, start, mg[:])
	var rest [FrameHeaderSize - 4]byte
	if e := fr.readFull(rest[:], SegImageHeader); e != nil {
		return &pendingFrame{ordinal: ord, offset: start, fr: fr}, e
	}
	var hb [FrameHeaderSize]byte
	copy(hb[0:4], mg[:])
	copy(hb[4:], rest[:])
	h, herr := validateFrameHeader(hb[:], ord)
	if herr != nil {
		herr.Offset = start
		return &pendingFrame{ordinal: ord, offset: start, fr: fr}, herr
	}
	return &pendingFrame{ordinal: ord, offset: start, hdr: h, fr: fr}, nil
}

// locateResult is one step of the package walk: pf is the next header-valid
// frame to parse (nil at end), broken contains damaged slots accounted while
// locating it (for example a corrupted boundary marker or bad header CRC),
// fatal is a package-level I/O error, and stop means the walk must end
// (a truncated tail was recorded in broken).
type locateResult struct {
	pf     *pendingFrame
	broken []*FrameIndex
	fatal  *Error
	stop   bool
}

// locateNext finds the next frame. When boundary is true the stream is at a
// known frame boundary (package start or right after a clean frame trailer),
// so the first four bytes are treated as the next slot's marker: a non-magic
// value means that slot's sync is damaged and is recorded as a broken image
// before resynchronization. When boundary is false the previous frame died
// mid-body and the stream is scanned for the next marker without inventing a
// new slot.
func (s *scanner) locateNext(boundary bool) locateResult {
	start := s.pos()
	if !boundary {
		pf := s.resyncHeader(nil)
		if pf == nil {
			return locateResult{stop: true}
		}
		return locateResult{pf: pf}
	}

	mg, err := s.readExact4()
	if err == io.EOF {
		return locateResult{stop: true} // clean end of package
	}
	if err == io.ErrUnexpectedEOF {
		// 1..3 trailing bytes where a frame marker should be.
		s.seq++
		e := frameError(s.seq, CodeTruncated, SegImageHeader, start,
			"包尾残留不足 4 字节的帧标记，最后一幅不完整", err)
		return locateResult{stop: true, broken: []*FrameIndex{{Ordinal: s.seq, Offset: start, Err: e}}}
	}
	if err != nil {
		return locateResult{fatal: pkgError(CodeIO, SegPackageHeader, start, "读取包时失败", err)}
	}

	if string(mg[:]) != FrameMagic {
		// The expected next slot has a damaged/missing sync marker. Account
		// it as one broken image at its true ordinal, then resync to the
		// following trustworthy frame (which takes the next ordinal).
		s.seq++
		slot := s.seq
		e := frameError(slot, CodeBadMagic, SegImageHeader, start,
			"图像帧同步魔数 MSIG 损坏或缺失，该幅表头无法定位", nil)
		brk := []*FrameIndex{{Ordinal: slot, Offset: start, Err: e}}
		pf := s.resyncHeader(mg[:])
		if pf == nil {
			return locateResult{stop: true, broken: brk}
		}
		return locateResult{pf: pf, broken: brk}
	}

	// Marker intact at a boundary: count the slot and validate its header.
	s.seq++
	ord := s.seq
	pf, herr := s.readHeader(ord, start, mg)
	if herr != nil {
		bi := &FrameIndex{Ordinal: ord, Offset: start, Err: herr}
		// Header bytes are consumed; recover to the next valid frame so the
		// walk can continue with the later legal images.
		next := s.resyncHeader(nil)
		if next == nil {
			return locateResult{stop: true, broken: []*FrameIndex{bi}}
		}
		return locateResult{pf: next, broken: []*FrameIndex{bi}}
	}
	return locateResult{pf: pf}
}

// ScanOptions controls ScanPath.
type ScanOptions struct {
	// KeepPatchesForOrdinal retains the patch records of the given 1-based
	// frame in the returned Patch slice (0 disables retention).
	KeepPatchesForOrdinal int
}

// ScanPath walks every frame of the package at path. Damaged frames are
// recorded in the report and the walk resynchronizes to the next frame, so
// legal images are always enumerated independently.
func ScanPath(path string, opts ScanOptions) (*ScanReport, []Patch, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, nil, pkgError(CodeIO, SegPackageHeader, -1, "无法打开包文件", err)
	}
	defer f.Close()

	rep := &ScanReport{Path: path}
	sc := newScanner(f)
	version, perr := readPackageHeader(sc.br)
	if perr != nil {
		return rep, nil, perr
	}
	rep.Version = version

	var kept []Patch
	// boundary is true while the stream is positioned at a frame boundary
	// (package start or immediately after a clean frame trailer). After a
	// body parse error the stream is mid-frame and recovery must only scan.
	boundary := true

	process := func(pf *pendingFrame) {
		idx := &FrameIndex{
			Ordinal:    pf.ordinal,
			Offset:     pf.offset,
			Header:     pf.hdr,
			RowStart:   pf.fr.absOff(), // header fully consumed => first row length
			PatchStart: -1,
		}
		var framePatches []Patch
		hnd := FrameHandlers{
			OnWarning:           func(w Warning) { rep.Warnings = append(rep.Warnings, w) },
			OnPatchSectionStart: func(off int64) { idx.PatchStart = off },
		}
		if opts.KeepPatchesForOrdinal == pf.ordinal {
			hnd.OnPatch = func(p Patch, _ int) error {
				framePatches = append(framePatches, p)
				return nil
			}
		}
		st, ferr := parseFrameBody(pf.fr, pf.hdr, hnd)
		idx.RowCount = st.rows
		idx.PatchCount = st.patches
		if ferr != nil {
			idx.Err = ferr
		}
		rep.Frames = append(rep.Frames, idx)
		if opts.KeepPatchesForOrdinal == pf.ordinal && ferr == nil {
			kept = framePatches
		}
		// A clean trailer means the next byte is a frame boundary; a parse
		// failure leaves the stream somewhere inside the damaged frame.
		boundary = ferr == nil
	}

	for {
		lr := sc.locateNext(boundary)
		for _, bi := range lr.broken {
			rep.Frames = append(rep.Frames, bi)
		}
		if lr.fatal != nil {
			return rep, kept, lr.fatal
		}
		if lr.stop || lr.pf == nil {
			break
		}
		process(lr.pf)
	}
	return rep, kept, nil
}

// ParseSection parses one frame of ordinal positioned at its sync marker
// (typically an io.SectionReader over a known frame span).
func ParseSection(r io.Reader, ordinal int, hnd FrameHandlers) (FrameHeader, bodyStats, *Error) {
	sc := newScanner(r)
	start := sc.pos()
	mg, err := sc.readExact4()
	if err == io.EOF {
		return FrameHeader{}, bodyStats{}, frameError(ordinal, CodeTruncated, SegImageHeader, start,
			"区段中找不到图像帧", nil)
	}
	if err != nil {
		return FrameHeader{}, bodyStats{}, pkgError(CodeIO, SegPackageHeader, start, "读取区段失败", err)
	}
	if string(mg[:]) != FrameMagic {
		return FrameHeader{}, bodyStats{}, frameError(ordinal, CodeBadMagic, SegImageHeader, start,
			"区段起点不是图像帧同步魔数 MSIG", nil)
	}
	pf, he := sc.readHeader(ordinal, start, mg)
	if he != nil {
		return FrameHeader{}, bodyStats{}, he
	}
	st, ferr := parseFrameBody(pf.fr, pf.hdr, hnd)
	return pf.hdr, st, ferr
}

// FrameSpan returns the byte span of frame fi within a file of size size,
// using the next frame offset when available.
func FrameSpan(rep *ScanReport, fi *FrameIndex, size int64) int64 {
	for _, f := range rep.Frames {
		if f.Ordinal == fi.Ordinal+1 && f.Offset > fi.Offset {
			return f.Offset - fi.Offset
		}
	}
	return size - fi.Offset
}
