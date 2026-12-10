package psq

import (
	"crypto/sha256"
	"encoding/binary"
	"fmt"
	"hash"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// CodeRecordCorrupt marks a record whose block CRC failed or whose end
// metadata did not match the streamed payload.
const CodeRecordCorrupt = "record_corrupt"

// pendingRecord is the in-flight state of a record between RecordBegin and
// RecordEnd.
type pendingRecord struct {
	rec      Record
	known    []KV
	unknown  []KV
	hash     hash.Hash
	size     int64
	chunks   uint32
	poisoned bool
}

// ScanSeeker scans a PSQ stream.  All structural problems are collected into
// the returned ScanResult.Diagnostics; the function itself never panics on
// malformed input.
func ScanSeeker(rs io.ReadSeeker, opts ScanOptions) *ScanResult {
	res := &ScanResult{Records: []*Record{}, Diagnostics: []Diagnostic{}}
	pos := int64(0)

	read := func(buf []byte) (int, error) {
		n, err := io.ReadFull(rs, buf)
		pos += int64(n)
		return n, err
	}

	addDiag := func(d Diagnostic) {
		res.Diagnostics = append(res.Diagnostics, d)
	}

	// ---- preamble -------------------------------------------------------
	pre := make([]byte, PreambleSize)
	n, err := read(pre)
	if err != nil {
		if n == 0 && err == io.EOF {
			addDiag(Diagnostic{Code: CodeEmptyFile, Severity: SeverityError,
				OffsetStart: 0, OffsetEnd: 0, Message: "file is empty"})
			res.BytesRead = pos
			return res
		}
		addDiag(Diagnostic{Code: CodeTruncatedPreamble, Severity: SeverityError,
			OffsetStart: 0, OffsetEnd: int64(n),
			Message: fmt.Sprintf("preamble truncated: need %d bytes, got %d: %v", PreambleSize, n, err)})
		res.BytesRead = pos
		return res
	}
	if string(pre[0:8]) != Magic {
		addDiag(Diagnostic{Code: CodeBadMagic, Severity: SeverityError,
			OffsetStart: 0, OffsetEnd: 8,
			Message: fmt.Sprintf("bad magic %q, expected %q", pre[0:8], Magic)})
		res.BytesRead = pos
		return res
	}
	version := binary.LittleEndian.Uint16(pre[8:10])
	if version != FormatVersion {
		addDiag(Diagnostic{Code: CodeUnsupportedVersion, Severity: SeverityError,
			OffsetStart: 8, OffsetEnd: 10,
			Message: fmt.Sprintf("unsupported format version %d (supported %d)", version, FormatVersion)})
		res.BytesRead = pos
		return res
	}
	// pre[10:12] reserved flags.

	pbuf := make([]byte, 0, MaxDataChunk)
	var cur *pendingRecord

	finishTruncatedRecord := func(start, end int64, seq uint64, pid string) {
		addDiag(Diagnostic{
			Code: CodeTruncatedRecord, Severity: SeverityError,
			ShootID: shootIDOf(res), RecordSeq: seq, PhotoID: pid,
			OffsetStart: start, OffsetEnd: end,
			Message: "photo record is incomplete (missing RecordEnd or cut mid-frame); " +
				"earlier committed photos remain available",
		})
		cur = nil
	}

	// ---- block loop ------------------------------------------------------
	for {
		blockStart := pos
		hdr := make([]byte, BlockHeaderSize)
		hn, herr := read(hdr)
		if herr != nil {
			if hn == 0 && herr == io.EOF {
				break // clean boundary EOF
			}
			d := Diagnostic{Code: CodeTruncatedHeader, Severity: SeverityError,
				OffsetStart: blockStart, OffsetEnd: pos,
				Message: fmt.Sprintf("block header truncated at offset %d: %v", blockStart, herr)}
			addDiag(d)
			if cur != nil {
				finishTruncatedRecord(cur.rec.StartOffset, pos, cur.rec.Seq, cur.rec.PhotoID)
			}
			break
		}
		if string(hdr[0:4]) != BlockMagic {
			addDiag(Diagnostic{Code: CodeBadBlockMagic, Severity: SeverityError,
				OffsetStart: blockStart, OffsetEnd: blockStart + 4,
				Message: fmt.Sprintf("expected block marker %q at offset %d, got %q",
					BlockMagic, blockStart, hdr[0:4])})
			if opts.ResyncAfterLoss {
				cand, ok := resyncToBlock(rs, pos)
				if ok {
					addDiag(Diagnostic{Code: CodeResynced, Severity: SeverityInfo,
						OffsetStart: blockStart, OffsetEnd: cand,
						Message: fmt.Sprintf("resynchronised to next valid block at offset %d", cand)})
					if _, err := rs.Seek(cand, io.SeekStart); err == nil {
						pos = cand
						continue
					}
				}
			}
			if cur != nil {
				finishTruncatedRecord(cur.rec.StartOffset, pos, cur.rec.Seq, cur.rec.PhotoID)
			}
			break
		}

		typ := binary.LittleEndian.Uint16(hdr[4:6])
		flags := binary.LittleEndian.Uint16(hdr[6:8])
		length := binary.LittleEndian.Uint32(hdr[8:12])
		_ = flags

		capPayload := uint32(MaxMetaPayload)
		if typ == BlockData {
			capPayload = MaxDataChunk
		}
		if uint64(length) > uint64(capPayload) {
			addDiag(Diagnostic{Code: CodeBlockTooLarge, Severity: SeverityError,
				OffsetStart: blockStart, OffsetEnd: blockStart + BlockHeaderSize,
				Message: fmt.Sprintf("block type 0x%04x declares payload %d bytes, limit %d",
					typ, length, capPayload)})
			if cur != nil {
				finishTruncatedRecord(cur.rec.StartOffset, blockStart, cur.rec.Seq, cur.rec.PhotoID)
			}
			// Try to find the next plausible block rather than trusting the
			// absurd length.
			if opts.ResyncAfterLoss {
				cand, ok := resyncToBlock(rs, blockStart+BlockHeaderSize)
				if ok {
					addDiag(Diagnostic{Code: CodeResynced, Severity: SeverityInfo,
						OffsetStart: blockStart + BlockHeaderSize, OffsetEnd: cand,
						Message: "resynchronised after implausible block length"})
					if _, err := rs.Seek(cand, io.SeekStart); err == nil {
						pos = cand
						continue
					}
				}
			}
			break
		}

		if uint32(cap(pbuf)) < length {
			pbuf = make([]byte, length)
		}
		payload := pbuf[:length]
		pn, perr := read(payload)
		if perr != nil {
			addDiag(Diagnostic{Code: CodeTruncatedPayload, Severity: SeverityError,
				OffsetStart: blockStart, OffsetEnd: pos,
				Message: fmt.Sprintf("block type 0x%04x payload truncated: declared %d, got %d: %v",
					typ, length, pn, perr)})
			if cur != nil {
				finishTruncatedRecord(cur.rec.StartOffset, pos, cur.rec.Seq, cur.rec.PhotoID)
			}
			break
		}
		var crcBuf [CRCTrailerSize]byte
		_, cerr := read(crcBuf[:])
		if cerr != nil {
			addDiag(Diagnostic{Code: CodeTruncatedPayload, Severity: SeverityError,
				OffsetStart: blockStart, OffsetEnd: pos,
				Message: fmt.Sprintf("CRC trailer truncated: %v", cerr)})
			if cur != nil {
				finishTruncatedRecord(cur.rec.StartOffset, pos, cur.rec.Seq, cur.rec.PhotoID)
			}
			break
		}
		blockEnd := pos
		wantCRC := binary.LittleEndian.Uint32(crcBuf[:])
		gotCRC := crc32.ChecksumIEEE(append(append([]byte{}, hdr...), payload...))
		crcOK := wantCRC == gotCRC

		if !crcOK {
			d := Diagnostic{Code: CodeChecksumMismatch, Severity: SeverityError,
				OffsetStart: blockStart, OffsetEnd: blockEnd,
				Message: fmt.Sprintf("block type 0x%04x CRC mismatch: want %08x got %08x",
					typ, wantCRC, gotCRC)}
			if cur != nil {
				d.ShootID = shootIDOf(res)
				d.RecordSeq = cur.rec.Seq
				d.PhotoID = cur.rec.PhotoID
				// The block payload is untrusted; poison the in-flight record
				// so its RecordEnd is rejected, while later blocks/records keep
				// being parsed.
				cur.poisoned = true
			}
			addDiag(d)
			continue
		}

		dispatchBlock(res, typ, payload, blockStart, blockEnd, cur, &cur, opts, addDiag)
	}

	if cur != nil {
		finishTruncatedRecord(cur.rec.StartOffset, pos, cur.rec.Seq, cur.rec.PhotoID)
	}
	res.BytesRead = pos
	return res
}

func shootIDOf(res *ScanResult) string {
	if res.Header != nil {
		return res.Header.ShootID
	}
	return ""
}

// dispatchBlock applies one CRC-validated block to the scanner state.  cur is
// passed by value and reassigned through *curOut when a record closes.
func dispatchBlock(res *ScanResult, typ uint16, payload []byte, start, end int64,
	cur *pendingRecord, curOut **pendingRecord, opts ScanOptions, addDiag func(Diagnostic)) {

	shoot := shootIDOf(res)

	switch typ {
	case BlockShootHeader:
		h, err := decodeHeader(payload)
		if err != nil {
			addDiag(Diagnostic{Code: CodeInvalidMetadata, Severity: SeverityError,
				OffsetStart: start, OffsetEnd: end, Message: "shoot header: " + err.Error()})
			return
		}
		if res.Header != nil {
			addDiag(Diagnostic{Code: CodeDuplicateHeader, Severity: SeverityWarning,
				ShootID: h.ShootID, OffsetStart: start, OffsetEnd: end,
				Message: fmt.Sprintf("duplicate shoot header for %q ignored", h.ShootID)})
			return
		}
		res.Header = h

	case BlockRecordBegin:
		if cur != nil {
			// A new begin while the previous record never got an end: the
			// previous one is a half record.  Keep the new record.
			addDiag(Diagnostic{Code: CodeTruncatedRecord, Severity: SeverityError,
				ShootID: shoot, RecordSeq: cur.rec.Seq, PhotoID: cur.rec.PhotoID,
				OffsetStart: cur.rec.StartOffset, OffsetEnd: start,
				Message: "previous photo record has no RecordEnd; treating it as a half photo"})
		}
		fields, err := decodeTLV(payload)
		if err != nil {
			addDiag(Diagnostic{Code: CodeInvalidMetadata, Severity: SeverityError,
				OffsetStart: start, OffsetEnd: end, Message: "RecordBegin: " + err.Error()})
			*curOut = nil
			return
		}
		seq, _ := tlvUint64(fields, TagSeq)
		pid := tlvString(fields, TagPhotoID)
		ct := tlvString(fields, TagContentType)
		if seq == 0 {
			addDiag(Diagnostic{Code: CodeInvalidMetadata, Severity: SeverityError,
				ShootID: shoot, PhotoID: pid, OffsetStart: start, OffsetEnd: end,
				Message: "RecordBegin has sequence number 0"})
			*curOut = nil
			return
		}
		if pid == "" {
			pid = fmt.Sprintf("seq-%06d", seq)
		}
		c := &pendingRecord{
			rec:  Record{Seq: seq, PhotoID: pid, ContentType: ct, StartOffset: start},
			hash: sha256.New(),
		}
		*curOut = c

	case BlockAnnotations:
		if cur == nil {
			addDiag(Diagnostic{Code: CodeStrayBlock, Severity: SeverityWarning,
				OffsetStart: start, OffsetEnd: end, Message: "annotations block outside a record"})
			return
		}
		kvs, err := decodeKVs(payload)
		if err != nil {
			addDiag(Diagnostic{Code: CodeInvalidMetadata, Severity: SeverityError,
				ShootID: shoot, RecordSeq: cur.rec.Seq, PhotoID: cur.rec.PhotoID,
				OffsetStart: start, OffsetEnd: end, Message: "annotations: " + err.Error()})
			return
		}
		known, unknown := classifyAnnotations(kvs)
		cur.known = append(cur.known, known...)
		cur.unknown = append(cur.unknown, unknown...)
		for _, kv := range unknown {
			addDiag(Diagnostic{Code: CodeUnknownAnnotation, Severity: SeverityInfo,
				ShootID: shoot, RecordSeq: cur.rec.Seq, PhotoID: cur.rec.PhotoID,
				OffsetStart: start, OffsetEnd: end,
				Message: fmt.Sprintf("unknown annotation %q=%q preserved", kv.Key, kv.Value)})
		}

	case BlockData:
		if cur == nil {
			addDiag(Diagnostic{Code: CodeStrayBlock, Severity: SeverityWarning,
				OffsetStart: start, OffsetEnd: end, Message: "data block outside a record"})
			return
		}
		cur.size += int64(len(payload))
		cur.chunks++
		cur.hash.Write(payload)

	case BlockRecordEnd:
		if cur == nil {
			addDiag(Diagnostic{Code: CodeStrayBlock, Severity: SeverityWarning,
				OffsetStart: start, OffsetEnd: end, Message: "record end block outside a record"})
			return
		}
		fields, err := decodeTLV(payload)
		if err != nil {
			addDiag(Diagnostic{Code: CodeInvalidMetadata, Severity: SeverityError,
				ShootID: shoot, RecordSeq: cur.rec.Seq, PhotoID: cur.rec.PhotoID,
				OffsetStart: cur.rec.StartOffset, OffsetEnd: end, Message: "RecordEnd: " + err.Error()})
			*curOut = nil
			return
		}
		wantSize, _ := tlvUint64(fields, TagPayloadSize)
		wantChunks, _ := tlvUint32(fields, TagChunkCount)
		var wantSum []byte
		for _, f := range fields {
			if f.Tag == TagPayloadSHA256 && len(f.Value) == sha256.Size {
				wantSum = f.Value
			}
		}
		fullRange := Diagnostic{
			ShootID: shoot, RecordSeq: cur.rec.Seq, PhotoID: cur.rec.PhotoID,
			OffsetStart: cur.rec.StartOffset, OffsetEnd: end,
		}
		if cur.poisoned {
			d := fullRange
			d.Code = CodeRecordCorrupt
			d.Severity = SeverityError
			d.Message = "record contains a block with a bad CRC; record discarded"
			addDiag(d)
			*curOut = nil
			return
		}
		if wantSize != 0 && int64(wantSize) != cur.size {
			d := fullRange
			d.Code = CodeRecordSizeMismatch
			d.Severity = SeverityError
			d.Message = fmt.Sprintf("payload size mismatch: end declares %d, streamed %d", wantSize, cur.size)
			addDiag(d)
			*curOut = nil
			return
		}
		if wantChunks != 0 && wantChunks != cur.chunks {
			d := fullRange
			d.Code = CodeRecordSizeMismatch
			d.Severity = SeverityError
			d.Message = fmt.Sprintf("chunk count mismatch: end declares %d, saw %d", wantChunks, cur.chunks)
			addDiag(d)
			*curOut = nil
			return
		}
		sum := cur.hash.Sum(nil)
		if wantSum != nil && !equalBytes(wantSum, sum) {
			d := fullRange
			d.Code = CodeRecordHashMismatch
			d.Severity = SeverityError
			d.Message = fmt.Sprintf("payload SHA-256 mismatch: want %x got %x", wantSum, sum)
			addDiag(d)
			*curOut = nil
			return
		}
		rec := cur.rec
		rec.Size = cur.size
		rec.ChunkCount = cur.chunks
		rec.SHA256 = fmt.Sprintf("%x", sum)
		rec.Annotations = cur.known
		rec.UnknownAnnotations = cur.unknown
		rec.EndOffset = end
		for _, old := range res.Records {
			if old.Seq == rec.Seq || old.PhotoID == rec.PhotoID ||
				(rec.SHA256 != "" && old.SHA256 == rec.SHA256) {
				addDiag(Diagnostic{
					Code: CodeDuplicateRecord, Severity: SeverityWarning,
					ShootID: shoot, RecordSeq: rec.Seq, PhotoID: rec.PhotoID,
					OffsetStart: rec.StartOffset, OffsetEnd: rec.EndOffset,
					Message: fmt.Sprintf("resend/duplicate of committed record #%d at byte range [%d,%d); both are listed, ingestion dedupes on import",
						old.Seq, old.StartOffset, old.EndOffset),
				})
				break
			}
		}
		res.Records = append(res.Records, &rec)
		*curOut = nil

	default:
		// A forward-compatible block we do not know: its CRC already validated
		// and its payload was consumed, so skip it and say so.
		addDiag(Diagnostic{Code: CodeUnknownBlock, Severity: SeverityInfo,
			ShootID: shoot, OffsetStart: start, OffsetEnd: end,
			Message: fmt.Sprintf("unknown block type 0x%04x (%d bytes) skipped", typ, end-start-BlockHeaderSize-CRCTrailerSize)})
	}
}

func equalBytes(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func decodeHeader(p []byte) (*Header, error) {
	fields, err := decodeTLV(p)
	if err != nil {
		return nil, err
	}
	h := &Header{ShootID: tlvString(fields, TagShootID), Note: tlvString(fields, TagShootNote)}
	if h.ShootID == "" {
		return nil, fmt.Errorf("shoot id missing")
	}
	if nano, ok := tlvUint64(fields, TagCreatedAtNano); ok && nano != 0 {
		h.CreatedAt = time.Unix(0, int64(nano)).UTC()
	}
	if opt, ok := tlvUint32(fields, TagFormatOptions); ok {
		h.Options = opt
	}
	return h, nil
}

// resyncToBlock scans forward from from for a plausible valid block marker.
// It validates candidate blocks by header bounds and CRC before accepting.
func resyncToBlock(rs io.ReadSeeker, from int64) (int64, bool) {
	if _, err := rs.Seek(from, io.SeekStart); err != nil {
		return 0, false
	}
	const chunk = 1 << 20
	buf := make([]byte, chunk)
	var carry []byte // up to 3 trailing bytes from the previous chunk
	readPos := from
	for {
		n, err := io.ReadFull(rs, buf)
		if n > 0 {
			data := make([]byte, 0, len(carry)+n)
			data = append(data, carry...)
			data = append(data, buf[:n]...)
			dataStart := readPos - int64(len(carry))
			for i := 0; i+BlockHeaderSize <= len(data); i++ {
				if string(data[i:i+4]) != BlockMagic {
					continue
				}
				cand := dataStart + int64(i)
				if cand < from {
					continue
				}
				if validateCandidate(rs, cand) {
					return cand, true
				}
				// validateCandidate moved the seek position; restore the scan
				// position before continuing the byte search.
				if _, serr := rs.Seek(readPos, io.SeekStart); serr != nil {
					return 0, false
				}
			}
			carry = append([]byte(nil), data...)
			if len(data) >= 3 {
				carry = carry[len(carry)-3:]
			}
			readPos += int64(n)
		}
		if err != nil {
			return 0, false // EOF or read error after the final chunk
		}
	}
}

// validateCandidate seeks to cand and checks that the block header is sane
// and the block CRC verifies.  It leaves the seek position undefined; callers
// seek again.
func validateCandidate(rs io.ReadSeeker, cand int64) bool {
	if _, err := rs.Seek(cand, io.SeekStart); err != nil {
		return false
	}
	hdr := make([]byte, BlockHeaderSize)
	if _, err := io.ReadFull(rs, hdr); err != nil {
		return false
	}
	if string(hdr[0:4]) != BlockMagic {
		return false
	}
	typ := binary.LittleEndian.Uint16(hdr[4:6])
	length := binary.LittleEndian.Uint32(hdr[8:12])
	capPayload := uint32(MaxMetaPayload)
	if typ == BlockData {
		capPayload = MaxDataChunk
	}
	if uint64(length) > uint64(capPayload) {
		return false
	}
	payload := make([]byte, length)
	if _, err := io.ReadFull(rs, payload); err != nil {
		return false
	}
	var crcBuf [4]byte
	if _, err := io.ReadFull(rs, crcBuf[:]); err != nil {
		return false
	}
	want := binary.LittleEndian.Uint32(crcBuf[:])
	got := crc32.ChecksumIEEE(append(append([]byte{}, hdr...), payload...))
	return want == got
}

// ScanFile opens and scans a PSQ file.  A missing/unreadable file returns a
// Go error; malformed content is reported inside ScanResult.
func ScanFile(path string, opts ...ScanOptions) (*ScanResult, error) {
	o := DefaultScanOptions()
	if len(opts) > 0 {
		o = opts[0]
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	res := ScanSeeker(f, o)
	res.Path = path
	return res, nil
}

// ScanPaths scans the given files in order.  Processing continues past files
// that fail to open or contain invalid data.
func ScanPaths(paths []string, opts ...ScanOptions) *ScanReport {
	o := DefaultScanOptions()
	if len(opts) > 0 {
		o = opts[0]
	}
	report := &ScanReport{}
	for _, p := range paths {
		fs := FileScan{Path: p, Records: []briefRecord{}, Diagnostics: []Diagnostic{}}
		res, err := ScanFile(p, o)
		if err != nil {
			fs.ScanError = err.Error()
			report.Diagnostics = append(report.Diagnostics, Diagnostic{
				Code: CodeInputUnreadable, Severity: SeverityError, File: p,
				OffsetStart: 0, OffsetEnd: 0, Message: err.Error(),
			})
			report.DamagedFiles++
		} else {
			fs.ShootID = shootIDOf(res)
			for _, r := range res.Records {
				fs.Records = append(fs.Records, briefRecord{
					Seq: r.Seq, PhotoID: r.PhotoID, ContentType: r.ContentType,
					Size: r.Size, SHA256: r.SHA256,
				})
			}
			for i := range res.Diagnostics {
				if res.Diagnostics[i].File == "" {
					res.Diagnostics[i].File = p
				}
			}
			fs.Diagnostics = res.Diagnostics
			if fs.Diagnostics == nil {
				fs.Diagnostics = []Diagnostic{}
			}
			fs.BytesRead = res.BytesRead
			report.Diagnostics = append(report.Diagnostics, res.Diagnostics...)
			if res.HasErrors() {
				report.DamagedFiles++
			} else {
				report.HealthyFiles++
			}
			report.Records += len(res.Records)
		}
		report.Files = append(report.Files, fs)
	}
	return report
}

// ScanDirectory scans every *.psq file directly in dir (sorted by name).
// The same process keeps going to the next healthy file after a damaged one.
func ScanDirectory(dir string, opts ...ScanOptions) (*ScanReport, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var paths []string
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if strings.HasSuffix(strings.ToLower(name), ".psq") {
			paths = append(paths, filepath.Join(dir, name))
		}
	}
	sort.Strings(paths)
	return ScanPaths(paths, opts...), nil
}

// extractPayload streams the raw payload of one committed record from a
// section reader, verifying every block CRC and optionally the record hash.
// The supplied buffer must be at least MaxDataChunk.
func extractPayload(r io.Reader, rec *Record, dst io.Writer, buf []byte) error {
	if len(buf) < MaxDataChunk {
		buf = make([]byte, MaxDataChunk)
	}
	h := sha256.New()
	var total int64
	sawEnd := false
	for {
		var hdr [BlockHeaderSize]byte
		if _, err := io.ReadFull(r, hdr[:]); err != nil {
			if err == io.EOF {
				break
			}
			return fmt.Errorf("reading block header for record #%d: %w", rec.Seq, err)
		}
		if string(hdr[:4]) != BlockMagic {
			return fmt.Errorf("record #%d: lost block marker", rec.Seq)
		}
		typ := binary.LittleEndian.Uint16(hdr[4:6])
		length := binary.LittleEndian.Uint32(hdr[8:12])
		if typ == BlockData && length > MaxDataChunk {
			return fmt.Errorf("record #%d: data block too large: %d", rec.Seq, length)
		}
		if typ != BlockData && length > MaxMetaPayload {
			return fmt.Errorf("record #%d: block payload too large: %d", rec.Seq, length)
		}
		payload := buf[:length]
		if _, err := io.ReadFull(r, payload); err != nil {
			return fmt.Errorf("reading block payload for record #%d: %w", rec.Seq, err)
		}
		var crcBuf [CRCTrailerSize]byte
		if _, err := io.ReadFull(r, crcBuf[:]); err != nil {
			return fmt.Errorf("reading CRC for record #%d: %w", rec.Seq, err)
		}
		wantCRC := binary.LittleEndian.Uint32(crcBuf[:])
		gotCRC := crc32.ChecksumIEEE(append(append([]byte{}, hdr[:]...), payload...))
		if wantCRC != gotCRC {
			return fmt.Errorf("record #%d: block CRC mismatch", rec.Seq)
		}
		switch typ {
		case BlockData:
			h.Write(payload)
			n, err := dst.Write(payload)
			if err != nil {
				return err
			}
			total += int64(n)
		case BlockRecordEnd:
			sawEnd = true
			if total != rec.Size {
				return fmt.Errorf("record #%d: extracted size %d != index size %d", rec.Seq, total, rec.Size)
			}
			sum := fmt.Sprintf("%x", h.Sum(nil))
			if rec.SHA256 != "" && sum != rec.SHA256 {
				return fmt.Errorf("record #%d: hash mismatch: extracted %s index %s", rec.Seq, sum, rec.SHA256)
			}
			return nil
		}
	}
	if !sawEnd {
		return fmt.Errorf("record #%d: missing RecordEnd while extracting", rec.Seq)
	}
	return nil
}
