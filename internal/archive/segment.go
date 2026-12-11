package archive

import (
	"bufio"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sync"
)

const (
	segMagic    = "OHSEG001"
	segEndMagic = "OHSEND01"
	entryFixed  = 36 // order(8) id(8) ivc(8) group(4) nameLen(4) textLen(4)
	maxNameLen  = 64 << 10
	maxTextLen  = 8 << 20
	seekStride  = 128
)

// segFooter is the layout section appended to every segment file. It is
// advisory: the store normally trusts its checkpoint/WAL metadata, but a
// footer lets a damaged metadata file be diagnosed and lets orphan detection
// verify a file is complete.
type segFooter struct {
	Count       int64    `json:"count"`
	Groups      []string `json:"groups"`
	GroupCounts []int64  `json:"group_counts"`
	MinID       int64    `json:"min_id"`
	MaxID       int64    `json:"max_id"`
	MinOrder    int64    `json:"min_order"`
	MaxOrder    int64    `json:"max_order"`
	DataStart   int64    `json:"data_start"`
	DataEnd     int64    `json:"data_end"`
	IdxOff      int64    `json:"idx_off"`
	IdxCount    int64    `json:"idx_count"`
	IvcOff      int64    `json:"ivc_off"`
	IvcCount    int64    `json:"ivc_count"`
	SeekOff     int64    `json:"seek_off"`
	SeekCount   int64    `json:"seek_count"`
}

type keyOff struct{ key, off int64 }

type segWriter struct {
	dir      string
	segID    int64
	path     string
	f        *os.File
	bw       *bufio.Writer
	dataOff  int64
	ids      *extSorter
	ivcs     *extSorter
	seeks    []keyOff
	groups   []string
	gcounts  []int64
	gidx     map[string]int
	minID    int64
	maxID    int64
	minOrder int64
	maxOrder int64
	count    int64
	closed   bool
}

func newSegWriter(dir string, segID int64) (*segWriter, error) {
	path := segPath(dir, segID)
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	ids, err := newExtSorter(dir, fmt.Sprintf("seg-%04d.idx", segID))
	if err != nil {
		f.Close()
		os.Remove(path)
		return nil, err
	}
	ivcs, err := newExtSorter(dir, fmt.Sprintf("seg-%04d.ivc", segID))
	if err != nil {
		ids.discard()
		f.Close()
		os.Remove(path)
		return nil, err
	}
	w := &segWriter{
		dir: dir, segID: segID, path: path, f: f,
		bw:  bufio.NewWriterSize(f, 256<<10),
		ids: ids, ivcs: ivcs,
		gidx:  make(map[string]int),
		minID: 1<<63 - 1, maxID: -(1 << 63),
		minOrder: 1<<63 - 1, maxOrder: -(1 << 63),
	}
	if _, err := w.bw.Write([]byte(segMagic)); err != nil {
		w.abort()
		return nil, err
	}
	w.dataOff = 8
	if err := os.MkdirAll(dir, 0o755); err != nil {
		w.abort()
		return nil, err
	}
	return w, nil
}

func segPath(dir string, segID int64) string {
	return filepath.Join(dir, fmt.Sprintf("%04d.seg", segID))
}

func (w *segWriter) add(order int64, e *Excerpt) error {
	if e.ID <= 0 {
		return fmt.Errorf("%w: excerpt id must be positive", ErrBadRequest)
	}
	name := []byte(e.IntervieweeName)
	text := []byte(e.Text)
	if len(name) > maxNameLen || len(text) > maxTextLen {
		return fmt.Errorf("%w: excerpt %d field too large", ErrBadRequest, e.ID)
	}
	gi, ok := w.gidx[e.Group]
	if !ok {
		gi = len(w.groups)
		w.gidx[e.Group] = gi
		w.groups = append(w.groups, e.Group)
		w.gcounts = append(w.gcounts, 0)
	}
	w.gcounts[gi]++
	if w.count%seekStride == 0 {
		w.seeks = append(w.seeks, keyOff{key: order, off: w.dataOff})
	}
	off := w.dataOff
	var hdr [entryFixed]byte
	binary.LittleEndian.PutUint64(hdr[0:], uint64(order))
	binary.LittleEndian.PutUint64(hdr[8:], uint64(e.ID))
	binary.LittleEndian.PutUint64(hdr[16:], uint64(e.IntervieweeID))
	binary.LittleEndian.PutUint32(hdr[24:], uint32(gi))
	binary.LittleEndian.PutUint32(hdr[28:], uint32(len(name)))
	binary.LittleEndian.PutUint32(hdr[32:], uint32(len(text)))
	if _, err := w.bw.Write(hdr[:]); err != nil {
		return err
	}
	if _, err := w.bw.Write(name); err != nil {
		return err
	}
	if _, err := w.bw.Write(text); err != nil {
		return err
	}
	w.dataOff += int64(entryFixed + len(name) + len(text))
	if err := w.ids.add(e.ID, off); err != nil {
		return err
	}
	if err := w.ivcs.add(e.IntervieweeID, off); err != nil {
		return err
	}
	if e.ID < w.minID {
		w.minID = e.ID
	}
	if e.ID > w.maxID {
		w.maxID = e.ID
	}
	if order < w.minOrder {
		w.minOrder = order
	}
	if order > w.maxOrder {
		w.maxOrder = order
	}
	w.count++
	return nil
}

func (w *segWriter) appendIndex(s *extSorter) (off, n int64, err error) {
	off = w.dataOff
	n, err = s.copyInto(w.bw, w.dir)
	if err != nil {
		return 0, 0, err
	}
	w.dataOff += n * 16
	return off, n, nil
}

func (w *segWriter) close(version uint64, bizID string) (*SegmentMeta, error) {
	if w.closed {
		return nil, fmt.Errorf("segment already closed")
	}
	if w.count == 0 {
		w.abort()
		return nil, fmt.Errorf("%w: publish contained no excerpts", ErrBadRequest)
	}
	idxOff, idxCount, err := w.appendIndex(w.ids)
	if err != nil {
		w.abort()
		return nil, err
	}
	ivcOff, ivcCount, err := w.appendIndex(w.ivcs)
	if err != nil {
		w.abort()
		return nil, err
	}
	seekOff := w.dataOff
	for _, s := range w.seeks {
		var b [16]byte
		binary.LittleEndian.PutUint64(b[0:], uint64(s.key))
		binary.LittleEndian.PutUint64(b[8:], uint64(s.off))
		if _, err := w.bw.Write(b[:]); err != nil {
			w.abort()
			return nil, err
		}
	}
	seekCount := int64(len(w.seeks))
	w.dataOff += seekCount * 16
	// dataEnd is the end of the record region (before the first index).
	dataEnd := idxOff

	foot := segFooter{
		Count: w.count, Groups: w.groups, GroupCounts: w.gcounts,
		MinID: w.minID, MaxID: w.maxID, MinOrder: w.minOrder, MaxOrder: w.maxOrder,
		DataStart: 8, DataEnd: dataEnd,
		IdxOff: idxOff, IdxCount: idxCount,
		IvcOff: ivcOff, IvcCount: ivcCount,
		SeekOff: seekOff, SeekCount: seekCount,
	}
	fb, err := jsonMarshal(foot)
	if err != nil {
		w.abort()
		return nil, err
	}
	var lb [8]byte
	binary.LittleEndian.PutUint64(lb[:], uint64(len(fb)))
	if _, err := w.bw.Write(fb); err != nil {
		w.abort()
		return nil, err
	}
	if _, err := w.bw.Write(lb[:]); err != nil {
		w.abort()
		return nil, err
	}
	if _, err := w.bw.Write([]byte(segEndMagic)); err != nil {
		w.abort()
		return nil, err
	}
	if err := w.bw.Flush(); err != nil {
		w.abort()
		return nil, err
	}
	fileSize := w.dataOff + int64(len(fb)) + 8 + 8
	if err := w.f.Sync(); err != nil {
		w.abort()
		return nil, err
	}
	if err := w.f.Close(); err != nil {
		w.abort()
		return nil, err
	}
	w.closed = true
	w.ids.discard()
	w.ivcs.discard()
	if err := syncDir(w.dir); err != nil {
		return nil, err
	}
	return &SegmentMeta{
		SegID: w.segID, Version: version, Count: w.count,
		Groups: w.groups, GroupCounts: w.gcounts,
		RetractedCounts: make([]int64, len(w.groups)),
		MinID:           w.minID, MaxID: w.maxID, MinOrder: w.minOrder, MaxOrder: w.maxOrder,
		DataStart: 8, DataEnd: dataEnd,
		IdxOff: idxOff, IdxCount: idxCount, IvcOff: ivcOff, IvcCount: ivcCount,
		SeekOff: seekOff, SeekCount: seekCount,
		FileSize: fileSize, CreatedUnix: nowUnix(), BizID: bizID,
	}, nil
}

func (w *segWriter) abort() {
	if w.closed {
		return
	}
	w.closed = true
	w.f.Close()
	w.ids.discard()
	w.ivcs.discard()
	os.Remove(w.path)
}

// --- segment reader (concurrent-safe, one shared *os.File) ---

type segReader struct {
	segID int64
	f     *os.File
	size  int64
	meta  *SegmentMeta
}

func openSegReader(dir string, segID int64, meta *SegmentMeta) (*segReader, error) {
	f, err := os.Open(segPath(dir, segID))
	if err != nil {
		return nil, err
	}
	return &segReader{segID: segID, f: f, size: meta.FileSize, meta: meta}, nil
}

func (r *segReader) close() error { return r.f.Close() }

func readSegFooter(f *os.File) (*SegmentMeta, error) {
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	size := st.Size()
	if size < 40 {
		return nil, fmt.Errorf("segment too short")
	}
	var magic [8]byte
	if _, err := f.ReadAt(magic[:], 0); err != nil {
		return nil, err
	}
	if string(magic[:]) != segMagic {
		return nil, fmt.Errorf("bad segment magic")
	}
	if _, err := f.ReadAt(magic[:], size-16); err != nil {
		return nil, err
	}
	if string(magic[:]) != segEndMagic {
		return nil, fmt.Errorf("bad segment end magic")
	}
	var lb [8]byte
	if _, err := f.ReadAt(lb[:], size-24); err != nil {
		return nil, err
	}
	footLen := int64(binary.LittleEndian.Uint64(lb[:]))
	if footLen <= 0 || footLen > size-32 {
		return nil, fmt.Errorf("bad segment footer length")
	}
	footOff := size - 24 - footLen
	fb := make([]byte, footLen)
	if _, err := f.ReadAt(fb, footOff); err != nil {
		return nil, err
	}
	var foot segFooter
	if err := jsonUnmarshal(fb, &foot); err != nil {
		return nil, err
	}
	if foot.DataEnd > footOff || foot.IdxOff+foot.IdxCount*16 > footOff ||
		foot.IvcOff+foot.IvcCount*16 > footOff || foot.SeekOff+foot.SeekCount*16 > footOff ||
		foot.DataStart != 8 || foot.DataEnd < 8 {
		return nil, fmt.Errorf("segment index outside data region")
	}
	return &SegmentMeta{
		Count: foot.Count, Groups: foot.Groups, GroupCounts: foot.GroupCounts,
		RetractedCounts: make([]int64, len(foot.Groups)),
		MinID:           foot.MinID, MaxID: foot.MaxID, MinOrder: foot.MinOrder, MaxOrder: foot.MaxOrder,
		DataStart: 8, DataEnd: foot.DataEnd,
		IdxOff: foot.IdxOff, IdxCount: foot.IdxCount, IvcOff: foot.IvcOff, IvcCount: foot.IvcCount,
		SeekOff: foot.SeekOff, SeekCount: foot.SeekCount, FileSize: size,
	}, nil
}

func (r *segReader) readRecordAt(off int64, e *Excerpt) (order int64, gi int, err error) {
	if off < r.meta.DataStart || off >= r.meta.DataEnd {
		return 0, 0, fmt.Errorf("%w: record offset out of range", ErrBadRequest)
	}
	var hdr [entryFixed]byte
	if _, err := r.f.ReadAt(hdr[:], off); err != nil {
		return 0, 0, err
	}
	order = int64(binary.LittleEndian.Uint64(hdr[0:]))
	e.ID = int64(binary.LittleEndian.Uint64(hdr[8:]))
	e.IntervieweeID = int64(binary.LittleEndian.Uint64(hdr[16:]))
	gi = int(binary.LittleEndian.Uint32(hdr[24:]))
	nl := int(binary.LittleEndian.Uint32(hdr[28:]))
	tl := int(binary.LittleEndian.Uint32(hdr[32:]))
	if nl < 0 || tl < 0 || nl > maxNameLen || tl > maxTextLen {
		return 0, 0, fmt.Errorf("%w: bad record header", ErrBadRequest)
	}
	name := make([]byte, nl)
	if _, err := r.f.ReadAt(name, off+entryFixed); err != nil {
		return 0, 0, err
	}
	text := make([]byte, tl)
	if _, err := r.f.ReadAt(text, off+entryFixed+int64(nl)); err != nil {
		return 0, 0, err
	}
	e.IntervieweeName = string(name)
	e.Group = groupName(r.meta, gi)
	e.Text = string(text)
	return order, gi, nil
}

const scanBuffer = 128 << 10

// scanFrom streams records from a data offset through the end of the record
// region using one bounded buffer. Records with order <= afterOrder are
// skipped. Returning false from visit stops the scan.
func (r *segReader) scanFrom(off, afterOrder int64, visit func(order int64, e *Excerpt, gi int, off int64) bool) error {
	m := r.meta
	dataOff := off
	if dataOff < m.DataStart {
		dataOff = m.DataStart
	}
	if dataOff >= m.DataEnd {
		return nil
	}
	sr := io.NewSectionReader(r.f, dataOff, m.DataEnd-dataOff)
	br := bufio.NewReaderSize(sr, scanBuffer)
	pos := dataOff
	var hdr [entryFixed]byte
	var nameBuf, textBuf []byte
	for pos < m.DataEnd {
		if _, err := io.ReadFull(br, hdr[:]); err != nil {
			return fmt.Errorf("truncated segment record: %w", err)
		}
		order := int64(binary.LittleEndian.Uint64(hdr[0:]))
		id := int64(binary.LittleEndian.Uint64(hdr[8:]))
		ivc := int64(binary.LittleEndian.Uint64(hdr[16:]))
		gi := int(binary.LittleEndian.Uint32(hdr[24:]))
		nl := int(binary.LittleEndian.Uint32(hdr[28:]))
		tl := int(binary.LittleEndian.Uint32(hdr[32:]))
		if nl < 0 || tl < 0 || nl > maxNameLen || tl > maxTextLen || gi < 0 || gi >= len(m.Groups) {
			return fmt.Errorf("%w: bad segment record header at %d", ErrBadRequest, pos)
		}
		if cap(nameBuf) < nl {
			nameBuf = make([]byte, nl)
		}
		nameBuf = nameBuf[:nl]
		if _, err := io.ReadFull(br, nameBuf); err != nil {
			return err
		}
		if cap(textBuf) < tl {
			textBuf = make([]byte, tl)
		}
		textBuf = textBuf[:tl]
		if _, err := io.ReadFull(br, textBuf); err != nil {
			return err
		}
		if order > afterOrder {
			e := Excerpt{
				ID: id, IntervieweeID: ivc,
				IntervieweeName: string(nameBuf),
				Group:           groupName(m, gi),
				Text:            string(textBuf),
			}
			if !visit(order, &e, gi, pos) {
				return nil
			}
		}
		pos += int64(entryFixed + nl + tl)
	}
	return nil
}

func groupName(m *SegmentMeta, gi int) string {
	if gi >= 0 && gi < len(m.Groups) {
		return m.Groups[gi]
	}
	return ""
}

// seekOffset returns the data offset to start scanning from so that all
// records with order > afterOrder are visited, using the sparse order index.
func (r *segReader) seekOffset(afterOrder int64) int64 {
	m := r.meta
	if afterOrder < m.MinOrder {
		return m.DataStart
	}
	n := m.SeekCount
	if n == 0 {
		return m.DataStart
	}
	// Find the last seek entry with order <= afterOrder.
	lo, hi := int64(0), n
	for lo < hi {
		mid := (lo + hi) / 2
		key, _ := r.seekEntry(mid)
		if key <= afterOrder {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if lo == 0 {
		return m.DataStart
	}
	_, off := r.seekEntry(lo - 1)
	if off < m.DataStart {
		return m.DataStart
	}
	return off
}

func (r *segReader) seekEntry(i int64) (key, off int64) {
	var b [16]byte
	if _, err := r.f.ReadAt(b[:], r.meta.SeekOff+i*16); err != nil {
		return 0, 0
	}
	return int64(binary.LittleEndian.Uint64(b[0:])), int64(binary.LittleEndian.Uint64(b[8:]))
}

// lookupByID searches the sorted id index; nil when the id is absent.
func (r *segReader) lookupByID(id int64) (*Excerpt, error) {
	m := r.meta
	if id < m.MinID || id > m.MaxID {
		return nil, nil
	}
	lo, hi := int64(0), m.IdxCount
	for lo < hi {
		mid := (lo + hi) / 2
		key, _, err := r.indexEntry(m.IdxOff+mid*16, m.IdxOff+m.IdxCount*16)
		if err != nil {
			return nil, err
		}
		if key < id {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if lo >= m.IdxCount {
		return nil, nil
	}
	key, off, err := r.indexEntry(m.IdxOff+lo*16, m.IdxOff+m.IdxCount*16)
	if err != nil {
		return nil, err
	}
	if key != id {
		return nil, nil
	}
	var e Excerpt
	if _, _, err := r.readRecordAt(off, &e); err != nil {
		return nil, err
	}
	return &e, nil
}

// forEachInterviewee calls visit for every record whose interviewee key equals
// ivc, using the sorted interviewee index. visit receives the record offset,
// order and group index, avoiding reading text/name.
func (r *segReader) forEachInterviewee(ivc int64, visit func(off, order int64, gi int) bool) error {
	m := r.meta
	if m.IvcCount == 0 {
		return nil
	}
	lo, hi := int64(0), m.IvcCount
	for lo < hi {
		mid := (lo + hi) / 2
		key, _, err := r.indexEntry(m.IvcOff+mid*16, m.IvcOff+m.IvcCount*16)
		if err != nil {
			return err
		}
		if key < ivc {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	var hdr [entryFixed]byte
	for i := lo; i < m.IvcCount; i++ {
		key, off, err := r.indexEntry(m.IvcOff+i*16, m.IvcOff+m.IvcCount*16)
		if err != nil {
			return err
		}
		if key != ivc {
			break
		}
		if _, err := r.f.ReadAt(hdr[:], off); err != nil {
			return err
		}
		order := int64(binary.LittleEndian.Uint64(hdr[0:]))
		gi := int(binary.LittleEndian.Uint32(hdr[24:]))
		if gi < 0 || gi >= len(m.Groups) {
			return fmt.Errorf("%w: bad group index", ErrBadRequest)
		}
		if !visit(off, order, gi) {
			break
		}
	}
	return nil
}

func (r *segReader) indexEntry(off, limit int64) (key, dataOff int64, err error) {
	if off < 0 || off+16 > limit {
		return 0, 0, fmt.Errorf("%w: index read out of range", ErrBadRequest)
	}
	var b [16]byte
	if _, err := r.f.ReadAt(b[:], off); err != nil {
		return 0, 0, err
	}
	return int64(binary.LittleEndian.Uint64(b[0:])), int64(binary.LittleEndian.Uint64(b[8:])), nil
}

// --- handle pool ---

type segPool struct {
	mu    sync.Mutex
	max   int
	dir   string
	bySeg map[int64]*poolEntry
}

type poolEntry struct {
	rd   *segReader
	used int64
}

func newSegPool(dir string, max int) *segPool {
	return &segPool{dir: dir, max: max, bySeg: make(map[int64]*poolEntry)}
}

var poolClock int64

func (p *segPool) acquire(meta *SegmentMeta) (*segReader, func(), error) {
	p.mu.Lock()
	poolClock++
	if e, ok := p.bySeg[meta.SegID]; ok && e.rd.size == meta.FileSize {
		e.used = poolClock
		rd := e.rd
		p.mu.Unlock()
		return rd, func() {}, nil
	}
	p.mu.Unlock()
	rd, err := openSegReader(p.dir, meta.SegID, meta)
	if err != nil {
		return nil, nil, err
	}
	p.mu.Lock()
	poolClock++
	if existing, ok := p.bySeg[meta.SegID]; ok {
		// Another goroutine opened it first; keep theirs and close ours.
		existing.used = poolClock
		rd2 := existing.rd
		p.mu.Unlock()
		rd.close()
		return rd2, func() {}, nil
	}
	p.bySeg[meta.SegID] = &poolEntry{rd: rd, used: poolClock}
	for len(p.bySeg) > p.max {
		oldID, oldUsed := int64(0), int64(1<<62)
		for id, e := range p.bySeg {
			if e.used < oldUsed {
				oldID, oldUsed = id, e.used
			}
		}
		if oldID == meta.SegID {
			break
		}
		p.bySeg[oldID].rd.close()
		delete(p.bySeg, oldID)
	}
	p.mu.Unlock()
	return rd, func() {}, nil
}

func (p *segPool) closeAll() {
	p.mu.Lock()
	for id, e := range p.bySeg {
		e.rd.close()
		delete(p.bySeg, id)
	}
	p.mu.Unlock()
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
