package lsm

import (
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
)

const (
	sstMagic       = "LSMCFSS1" // exactly 8 bytes
	sstBlockTarget = 32 << 10
	sstFooterLen   = 20 // u64 indexOffset + u32 indexLen + 8 magic
)

// FileMeta is the manifest record for one SSTable. MinKey/MaxKey are user
// keys and drive overlap-based compaction selection.
type FileMeta struct {
	ID     uint64 `json:"id"`
	CFID   uint64 `json:"cf"`
	Level  int    `json:"lv"`
	Size   int64  `json:"sz"`
	MinSeq uint64 `json:"minSeq"`
	MaxSeq uint64 `json:"maxSeq"`
	MinKey []byte `json:"minK"`
	MaxKey []byte `json:"maxK"`
}

func sstFileName(id uint64) string { return fmt.Sprintf("%d.sst", id) }

func sstPath(root string, cfID, fileID uint64) string {
	return filepath.Join(root, "cf", fmt.Sprintf("%d", cfID), sstFileName(fileID))
}

// --- writer ----------------------------------------------------------------

type sstIndexEntry struct {
	lastKey    []byte
	offset     int64
	payloadLen uint32
}

type sstWriter struct {
	f       *os.File
	offset  int64
	block   []byte
	idx     []sstIndexEntry
	lastIK  []byte
	minKey  []byte
	maxKey  []byte
	minSeq  uint64
	maxSeq  uint64
	haveSeq bool
}

func newSSTWriter(path string) (*sstWriter, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return nil, err
	}
	return &sstWriter{f: f}, nil
}

// add appends one internal record. Keys must arrive in compareInternal order.
func (w *sstWriter) add(ik, val []byte) error {
	if len(ik) < trailerLen {
		return fmt.Errorf("lsm: bad internal key")
	}
	uk := userKeyOf(ik)
	seq := seqOf(ik)
	if len(w.block) == 0 {
		w.minKey = append([]byte(nil), uk...)
	}
	w.maxKey = append(w.maxKey[:0], uk...)
	w.lastIK = append(w.lastIK[:0], ik...)
	if !w.haveSeq {
		w.minSeq, w.maxSeq, w.haveSeq = seq, seq, true
	} else {
		if seq < w.minSeq {
			w.minSeq = seq
		}
		if seq > w.maxSeq {
			w.maxSeq = seq
		}
	}

	rec := make([]byte, 8+len(ik)+len(val))
	binary.BigEndian.PutUint32(rec[0:4], uint32(len(ik)))
	binary.BigEndian.PutUint32(rec[4:8], uint32(len(val)))
	copy(rec[8:], ik)
	copy(rec[8+len(ik):], val)
	w.block = append(w.block, rec...)
	if len(w.block) >= sstBlockTarget {
		return w.flushBlock()
	}
	return nil
}

func (w *sstWriter) flushBlock() error {
	if len(w.block) == 0 {
		return nil
	}
	payload := w.block
	crc := crc32.ChecksumIEEE(payload)
	hdr := make([]byte, 8)
	binary.BigEndian.PutUint32(hdr[0:4], uint32(len(payload)))
	binary.BigEndian.PutUint32(hdr[4:8], crc)
	if _, err := w.f.Write(hdr); err != nil {
		return err
	}
	if _, err := w.f.Write(payload); err != nil {
		return err
	}
	tail := make([]byte, 4)
	binary.BigEndian.PutUint32(tail, crc)
	if _, err := w.f.Write(tail); err != nil {
		return err
	}
	// Last internal key in this block is the block's greatest key in
	// iteration order and is what index seeks compare against.
	lastKey := append([]byte(nil), w.lastIK...)
	w.idx = append(w.idx, sstIndexEntry{
		lastKey:    lastKey,
		offset:     w.offset,
		payloadLen: uint32(len(payload)),
	})
	w.offset += int64(8 + len(payload) + 4)
	w.block = w.block[:0]
	return nil
}

// finish writes index + footer, fsyncs and closes. The caller renames the
// temp file into place and fsyncs the directory.
func (w *sstWriter) finish(id, cfID uint64, level int) (FileMeta, error) {
	if err := w.flushBlock(); err != nil {
		return FileMeta{}, err
	}
	indexOffset := w.offset
	var indexBuf []byte
	for _, e := range w.idx {
		entry := make([]byte, 4+len(e.lastKey)+8+4)
		binary.BigEndian.PutUint32(entry[0:4], uint32(len(e.lastKey)))
		copy(entry[4:], e.lastKey)
		binary.BigEndian.PutUint64(entry[4+len(e.lastKey):], uint64(e.offset))
		binary.BigEndian.PutUint32(entry[4+len(e.lastKey)+8:], e.payloadLen)
		indexBuf = append(indexBuf, entry...)
	}
	if _, err := w.f.Write(indexBuf); err != nil {
		return FileMeta{}, err
	}
	w.offset += int64(len(indexBuf))
	footer := make([]byte, sstFooterLen)
	binary.BigEndian.PutUint64(footer[0:8], uint64(indexOffset))
	binary.BigEndian.PutUint32(footer[8:12], uint32(len(indexBuf)))
	copy(footer[12:20], sstMagic)
	if _, err := w.f.Write(footer); err != nil {
		return FileMeta{}, err
	}
	w.offset += sstFooterLen
	if err := w.f.Sync(); err != nil {
		return FileMeta{}, err
	}
	if err := w.f.Close(); err != nil {
		return FileMeta{}, err
	}
	return FileMeta{
		ID: id, CFID: cfID, Level: level, Size: w.offset,
		MinSeq: w.minSeq, MaxSeq: w.maxSeq,
		MinKey: append([]byte(nil), w.minKey...),
		MaxKey: append([]byte(nil), w.maxKey...),
	}, nil
}

// --- reader ----------------------------------------------------------------

type sstRec struct {
	ik    []byte
	value []byte
}

type sstReader struct {
	path string
	f    *os.File
	meta FileMeta
	idx  []sstIndexEntry
}

func openSSTReader(meta FileMeta, path string) (*sstReader, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	size := st.Size()
	if size < sstFooterLen {
		f.Close()
		return nil, fmt.Errorf("lsm: sst %s too small", path)
	}
	footer := make([]byte, sstFooterLen)
	if _, err := f.ReadAt(footer, size-sstFooterLen); err != nil {
		f.Close()
		return nil, err
	}
	if string(footer[12:20]) != sstMagic {
		f.Close()
		return nil, fmt.Errorf("lsm: bad sst magic in %s", path)
	}
	indexOff := int64(binary.BigEndian.Uint64(footer[0:8]))
	indexLen := int(binary.BigEndian.Uint32(footer[8:12]))
	if indexOff+int64(indexLen) > size-sstFooterLen {
		f.Close()
		return nil, fmt.Errorf("lsm: bad sst index in %s", path)
	}
	indexBuf := make([]byte, indexLen)
	if _, err := f.ReadAt(indexBuf, indexOff); err != nil {
		f.Close()
		return nil, err
	}
	r := &sstReader{path: path, f: f, meta: meta}
	pos := 0
	for pos < len(indexBuf) {
		if pos+4 > len(indexBuf) {
			return nil, fmt.Errorf("lsm: truncated index entry")
		}
		kl := int(binary.BigEndian.Uint32(indexBuf[pos : pos+4]))
		pos += 4
		if pos+kl+12 > len(indexBuf) {
			return nil, fmt.Errorf("lsm: truncated index key")
		}
		key := append([]byte(nil), indexBuf[pos:pos+kl]...)
		pos += kl
		off := int64(binary.BigEndian.Uint64(indexBuf[pos : pos+8]))
		plen := binary.BigEndian.Uint32(indexBuf[pos+8 : pos+12])
		pos += 12
		r.idx = append(r.idx, sstIndexEntry{lastKey: key, offset: off, payloadLen: plen})
	}
	return r, nil
}

func (r *sstReader) close() error { return r.f.Close() }

// loadBlock parses one block's records. The returned records reference the
// returned payload buffer; callers must keep it alive while using them.
func (r *sstReader) loadBlock(bi int) ([]sstRec, []byte, error) {
	e := r.idx[bi]
	hdr := make([]byte, 8)
	if _, err := r.f.ReadAt(hdr, e.offset); err != nil {
		return nil, nil, err
	}
	plen := int(binary.BigEndian.Uint32(hdr[0:4]))
	crcGot := binary.BigEndian.Uint32(hdr[4:8])
	if uint32(plen) != e.payloadLen {
		return nil, nil, fmt.Errorf("lsm: block length mismatch in %s", r.path)
	}
	payload := make([]byte, plen+4)
	if _, err := r.f.ReadAt(payload, e.offset+8); err != nil {
		return nil, nil, err
	}
	blockCRC := binary.BigEndian.Uint32(payload[plen : plen+4])
	if crc32.ChecksumIEEE(payload[:plen]) != crcGot || blockCRC != crcGot {
		return nil, nil, fmt.Errorf("lsm: block crc mismatch in %s", r.path)
	}
	body := payload[:plen]
	var recs []sstRec
	for pos := 0; pos < len(body); {
		if pos+8 > len(body) {
			return nil, nil, fmt.Errorf("lsm: truncated record")
		}
		ikl := int(binary.BigEndian.Uint32(body[pos : pos+4]))
		vl := int(binary.BigEndian.Uint32(body[pos+4 : pos+8]))
		pos += 8
		if pos+ikl+vl > len(body) {
			return nil, nil, fmt.Errorf("lsm: truncated record value")
		}
		ik := body[pos : pos+ikl]
		val := body[pos+ikl : pos+ikl+vl]
		pos += ikl + vl
		recs = append(recs, sstRec{ik: ik, value: val})
	}
	return recs, body, nil
}

type sstIter struct {
	r     *sstReader
	bi    int
	recs  []sstRec
	block []byte
	ri    int
	errV  error
}

func newSSTIter(r *sstReader) *sstIter {
	return &sstIter{r: r, ri: -1}
}

func (it *sstIter) load(bi int) bool {
	recs, block, err := it.r.loadBlock(bi)
	if err != nil {
		it.errV = err
		it.recs = nil
		return false
	}
	it.bi = bi
	it.recs = recs
	it.block = block
	it.ri = 0
	return true
}

func (it *sstIter) seekFirst() {
	if len(it.r.idx) == 0 {
		it.i_reset()
		return
	}
	it.load(0)
}

func (it *sstIter) i_reset() { it.bi = 0; it.recs = nil; it.ri = -1 }

func (it *sstIter) seekIK(target []byte) {
	if len(it.r.idx) == 0 {
		it.i_reset()
		return
	}
	bi := 0
	for bi < len(it.r.idx) {
		if compareInternal(it.r.idx[bi].lastKey, target) >= 0 {
			break
		}
		bi++
	}
	if bi == len(it.r.idx) {
		it.bi = len(it.r.idx)
		it.recs = nil
		it.ri = -1
		return
	}
	if !it.load(bi) {
		return
	}
	it.ri = 0
	idx := -1
	for i := range it.recs {
		if compareInternal(it.recs[i].ik, target) >= 0 {
			idx = i
			break
		}
	}
	if idx < 0 {
		// Target lies after every record in this block; advance logic in next().
		it.ri = len(it.recs)
		return
	}
	it.ri = idx
}

func (it *sstIter) next() {
	if it.errV != nil {
		return
	}
	it.ri++
	if it.ri < len(it.recs) {
		return
	}
	if it.bi+1 < len(it.r.idx) {
		it.load(it.bi + 1)
		return
	}
	it.recs = nil
	it.ri = -1
}

func (it *sstIter) valid() bool {
	return it.errV == nil && it.recs != nil && it.ri >= 0 && it.ri < len(it.recs)
}
func (it *sstIter) key() []byte   { return it.recs[it.ri].ik }
func (it *sstIter) value() []byte { return it.recs[it.ri].value }
func (it *sstIter) err() error    { return it.errV }

// --- ref-counted file handle ----------------------------------------------

type sstFile struct {
	meta FileMeta
	path string
	r    *sstReader
	refs atomic.Int32
	once sync.Once
}

func newSSTFile(root string, meta FileMeta) (*sstFile, error) {
	path := sstPath(root, meta.CFID, meta.ID)
	r, err := openSSTReader(meta, path)
	if err != nil {
		return nil, err
	}
	return &sstFile{meta: meta, path: path, r: r}, nil
}

func (f *sstFile) retain() { f.refs.Add(1) }

// release drops one pin. At zero references the reader is closed and the
// on-disk file removed; versions and snapshots each hold exactly one pin.
func (f *sstFile) release() {
	if f.refs.Add(-1) != 0 {
		return
	}
	f.once.Do(func() {
		_ = f.r.close()
		_ = os.Remove(f.path)
	})
}
