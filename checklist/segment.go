package checklist

import (
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"

	"hash/crc32"
)

const (
	segmentMagic     = "ASTSEG01" // 8 bytes
	blockTargetBytes = 32 << 10
	segmentExt       = ".dat"
	segmentTmpSuffix = ".tmp"
	// trailer after the index blob: minSeq u64, maxSeq u64, records u64,
	// indexLen u32, magic 8.
	segmentTrailerLen = 24 + 4 + len(segmentMagic)
)

// blockIndex describes one block inside a segment file. Offset points at the
// block header ([u32 payloadLen][u32 crc][payload]).
type blockIndex struct {
	firstKey   string
	offset     int64
	payloadLen uint32
	count      uint32
}

func segmentFileName(id uint64) string { return fmt.Sprintf("seg-%06d%s", id, segmentExt) }

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

type segmentWriter struct {
	dir     string
	id      uint64
	tmpPath string
	final   string
	f       *os.File
	offset  int64

	block      []byte
	blockFirst string
	blockCount int

	index    []blockIndex
	recCount uint64
	minSeq   uint64
	maxSeq   uint64
}

func createSegmentWriter(dir string, id uint64) (*segmentWriter, error) {
	final := filepath.Join(dir, segmentFileName(id))
	tmp := final + segmentTmpSuffix
	f, err := os.OpenFile(tmp, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return nil, err
	}
	return &segmentWriter{dir: dir, id: id, tmpPath: tmp, final: final, f: f}, nil
}

// add appends one cell. Cells must arrive sorted by (Key, Seq).
func (w *segmentWriter) add(c Cell) error {
	if w.blockCount == 0 {
		w.blockFirst = c.Key
	}
	cb := encodeCell(c)
	var lenBuf [4]byte
	binary.LittleEndian.PutUint32(lenBuf[:], uint32(len(cb)))
	w.block = append(w.block, lenBuf[:]...)
	w.block = append(w.block, cb...)
	w.blockCount++
	w.recCount++
	if w.minSeq == 0 || c.Seq < w.minSeq {
		w.minSeq = c.Seq
	}
	if c.Seq > w.maxSeq {
		w.maxSeq = c.Seq
	}
	if len(w.block) >= blockTargetBytes {
		return w.flushBlock()
	}
	return nil
}

func (w *segmentWriter) flushBlock() error {
	if len(w.block) == 0 {
		return nil
	}
	payload := w.block
	crc := crc32.ChecksumIEEE(payload)
	var hdr [8]byte
	binary.LittleEndian.PutUint32(hdr[0:4], uint32(len(payload)))
	binary.LittleEndian.PutUint32(hdr[4:8], crc)
	if _, err := w.f.WriteAt(hdr[:], w.offset); err != nil {
		return err
	}
	if _, err := w.f.WriteAt(payload, w.offset+8); err != nil {
		return err
	}
	w.index = append(w.index, blockIndex{
		firstKey:   w.blockFirst,
		offset:     w.offset,
		payloadLen: uint32(len(payload)),
		count:      uint32(w.blockCount),
	})
	w.offset += 8 + int64(len(payload))
	w.block = nil
	w.blockFirst = ""
	w.blockCount = 0
	return nil
}

// bytesWritten is the current file size including the open block.
func (w *segmentWriter) bytesWritten() int64 { return w.offset + int64(len(w.block)) }

// close flushes the last block and the block-index footer, syncs, renames the
// temp file into place and syncs the directory.
func (w *segmentWriter) close() (segMeta, error) {
	if err := w.flushBlock(); err != nil {
		_ = w.f.Close()
		return segMeta{}, err
	}
	idxBlob := encodeBlockIndex(w.index)
	var trailer [segmentTrailerLen]byte
	binary.LittleEndian.PutUint64(trailer[0:8], w.minSeq)
	binary.LittleEndian.PutUint64(trailer[8:16], w.maxSeq)
	binary.LittleEndian.PutUint64(trailer[16:24], w.recCount)
	binary.LittleEndian.PutUint32(trailer[24:28], uint32(len(idxBlob)))
	copy(trailer[28:36], segmentMagic)
	if _, err := w.f.WriteAt(idxBlob, w.offset); err != nil {
		_ = w.f.Close()
		return segMeta{}, err
	}
	w.offset += int64(len(idxBlob))
	if _, err := w.f.WriteAt(trailer[:], w.offset); err != nil {
		_ = w.f.Close()
		return segMeta{}, err
	}
	w.offset += int64(len(trailer))
	if err := w.f.Sync(); err != nil {
		_ = w.f.Close()
		return segMeta{}, err
	}
	if err := w.f.Close(); err != nil {
		return segMeta{}, err
	}
	if err := os.Rename(w.tmpPath, w.final); err != nil {
		return segMeta{}, err
	}
	syncDir(w.dir)
	st, err := os.Stat(w.final)
	if err != nil {
		return segMeta{}, err
	}
	return segMeta{
		ID:      w.id,
		File:    segmentFileName(w.id),
		MinSeq:  w.minSeq,
		MaxSeq:  w.maxSeq,
		Records: w.recCount,
		Bytes:   st.Size(),
	}, nil
}

// abort removes the temp file after a failed write.
func (w *segmentWriter) abort() {
	_ = w.f.Close()
	_ = os.Remove(w.tmpPath)
}

func encodeBlockIndex(idx []blockIndex) []byte {
	var b []byte
	for _, bi := range idx {
		b = appendStr16(b, bi.firstKey)
		b = appendU64(b, uint64(bi.offset))
		b = appendU32(b, bi.payloadLen)
		b = appendU32(b, bi.count)
	}
	return b
}

func decodeBlockIndex(blob []byte) ([]blockIndex, error) {
	r := cellReader{b: blob}
	var out []blockIndex
	for r.pos < len(r.b) {
		var bi blockIndex
		var err error
		if bi.firstKey, err = r.str16(); err != nil {
			return nil, err
		}
		off, err := r.u64()
		if err != nil {
			return nil, err
		}
		bi.offset = int64(off)
		if bi.payloadLen, err = r.u32(); err != nil {
			return nil, err
		}
		if bi.count, err = r.u32(); err != nil {
			return nil, err
		}
		out = append(out, bi)
	}
	return out, nil
}

// ---------------------------------------------------------------------------
// Reader
// ---------------------------------------------------------------------------

type segment struct {
	meta  segMeta
	path  string
	f     *os.File
	index []blockIndex
	size  int64
	cache *blockCache
}

func openSegment(dir string, m segMeta, cache *blockCache) (*segment, error) {
	path := filepath.Join(dir, m.File)
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	size := st.Size()
	if size < int64(segmentTrailerLen) {
		_ = f.Close()
		return nil, fmt.Errorf("%w: segment %s too small", ErrCorrupt, m.File)
	}
	trailer := make([]byte, segmentTrailerLen)
	if _, err := f.ReadAt(trailer, size-int64(segmentTrailerLen)); err != nil {
		_ = f.Close()
		return nil, err
	}
	minSeq := binary.LittleEndian.Uint64(trailer[0:8])
	maxSeq := binary.LittleEndian.Uint64(trailer[8:16])
	recCount := binary.LittleEndian.Uint64(trailer[16:24])
	idxLen := int64(binary.LittleEndian.Uint32(trailer[24:28]))
	if string(trailer[28:]) != segmentMagic {
		_ = f.Close()
		return nil, fmt.Errorf("%w: bad segment footer magic in %s", ErrCorrupt, m.File)
	}
	if idxLen > size-int64(segmentTrailerLen) {
		_ = f.Close()
		return nil, fmt.Errorf("%w: segment %s index length %d out of range", ErrCorrupt, m.File, idxLen)
	}
	idxBlob := make([]byte, idxLen)
	if _, err := f.ReadAt(idxBlob, size-int64(segmentTrailerLen)-idxLen); err != nil {
		_ = f.Close()
		return nil, err
	}
	index, err := decodeBlockIndex(idxBlob)
	if err != nil {
		_ = f.Close()
		return nil, fmt.Errorf("segment %s index: %w", m.File, err)
	}
	m.MinSeq = minSeq
	m.MaxSeq = maxSeq
	m.Records = recCount
	m.Bytes = size
	return &segment{meta: m, path: path, f: f, index: index, size: size, cache: cache}, nil
}

func (s *segment) close() error { return s.f.Close() }

func (s *segment) removeFile() error {
	_ = s.f.Close()
	return os.Remove(s.path)
}

func (s *segment) blockPayload(bi int) ([]byte, error) {
	idx := s.index[bi]
	key := cacheKey{seg: s.meta.ID, off: idx.offset}
	return s.cache.get(key, func() ([]byte, error) {
		hdr := make([]byte, 8)
		if _, err := s.f.ReadAt(hdr, idx.offset); err != nil {
			return nil, err
		}
		plen := binary.LittleEndian.Uint32(hdr[0:4])
		wantCRC := binary.LittleEndian.Uint32(hdr[4:8])
		if plen != idx.payloadLen {
			return nil, fmt.Errorf("%w: block length mismatch in %s", ErrCorrupt, s.meta.File)
		}
		payload := make([]byte, plen)
		if _, err := io.ReadFull(io.NewSectionReader(s.f, idx.offset+8, int64(plen)), payload); err != nil {
			return nil, err
		}
		if got := crc32.ChecksumIEEE(payload); got != wantCRC {
			return nil, fmt.Errorf("%w: block checksum mismatch in %s@%d", ErrCorrupt, s.meta.File, idx.offset)
		}
		return payload, nil
	})
}

// segSource is a forward-only sorted cell source over one segment.
type segSource struct {
	seg     *segment
	bi      int
	payload []byte
	pos     int
}

func (s *segment) source() *segSource {
	return &segSource{seg: s, bi: -1}
}

func (it *segSource) loadBlock() error {
	if it.bi < 0 || it.bi >= len(it.seg.index) {
		it.payload = nil
		return nil
	}
	p, err := it.seg.blockPayload(it.bi)
	if err != nil {
		return err
	}
	it.payload = p
	it.pos = 0
	return nil
}

// seekGE positions at the first cell with Key >= key.
func (it *segSource) seekGE(key string) error {
	if len(it.seg.index) == 0 {
		it.bi = len(it.seg.index)
		it.payload = nil
		return nil
	}
	i := sort.Search(len(it.seg.index), func(i int) bool {
		return it.seg.index[i].firstKey > key
	}) - 1
	if i < 0 {
		i = 0
	}
	it.bi = i
	if err := it.loadBlock(); err != nil {
		return err
	}
	for {
		if it.pos >= len(it.payload) {
			it.bi++
			if it.bi >= len(it.seg.index) {
				it.payload = nil
				return nil
			}
			if err := it.loadBlock(); err != nil {
				return err
			}
			continue
		}
		c, end, err := decodeEntryAt(it.payload, it.pos)
		if err != nil {
			return err
		}
		if c.Key >= key {
			return nil // it.pos points at this entry; next() decodes it
		}
		it.pos = end
	}
}

func (it *segSource) next() (Cell, bool, error) {
	for {
		if it.payload == nil || it.pos >= len(it.payload) {
			it.bi++
			if it.bi >= len(it.seg.index) {
				return Cell{}, false, nil
			}
			if err := it.loadBlock(); err != nil {
				return Cell{}, false, err
			}
			continue
		}
		c, end, err := decodeEntryAt(it.payload, it.pos)
		if err != nil {
			return Cell{}, false, err
		}
		it.pos = end
		return c, true, nil
	}
}

func decodeEntryAt(p []byte, pos int) (Cell, int, error) {
	if pos+4 > len(p) {
		return Cell{}, pos, io.ErrUnexpectedEOF
	}
	n := int(binary.LittleEndian.Uint32(p[pos : pos+4]))
	start := pos + 4
	if n < 0 || start+n > len(p) {
		return Cell{}, pos, fmt.Errorf("%w: bad cell entry length %d", ErrCorrupt, n)
	}
	c, err := decodeCell(p[start : start+n])
	if err != nil {
		return Cell{}, pos, err
	}
	return c, start + n, nil
}
