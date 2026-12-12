package batchdb

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"os"
	"sync"
	"sync/atomic"
)

// Table file layout:
//
//	[data block 0] ... [data block n-1] [index] [footer]
//
// A data block holds prefix-compressed entries followed by a restart array
// and a CRC-32C over the block:
//
//	[common u32][suffix u32][vlen u32][key suffix][value]...
//	[restart offset u32]... [num restarts u32] [crc u32]
//
// Entries are not split across blocks. The index holds one entry per block
// (last internal key + handle) and the footer records its position and the
// number of entries. A block checksum mismatch is ErrCorrupt.
const (
	tableMagic    = 0x47534254 // "GSBT"
	footerSize    = 36
	restartStride = 16
)

type blockHandle struct {
	offset uint64
	size   uint64
}

type table struct {
	file     *os.File
	path     string
	size     int64
	index    []blockHandle
	lastKeys [][]byte
	entries  uint64
	cache    *blockCache
	// minSeq/maxSeq are the extremes of sequences stored in the table.
	minSeq uint64
	maxSeq uint64
	// refs counts readers plus the current version. obsolete marks a table
	// that left the current version while a reader still pins it.
	refs     int32
	obsolete bool
}

func openTable(path string, cache *blockCache) (*table, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	fi, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	if fi.Size() < footerSize {
		f.Close()
		return nil, ErrCorrupt
	}
	var fb [footerSize]byte
	if _, err := f.ReadAt(fb[:], fi.Size()-footerSize); err != nil {
		f.Close()
		return nil, err
	}
	if binary.BigEndian.Uint32(fb[0:4]) != tableMagic ||
		crc32.Checksum(fb[:32], castagnoli) != binary.BigEndian.Uint32(fb[32:36]) {
		f.Close()
		return nil, ErrCorrupt
	}
	indexOff := int64(binary.BigEndian.Uint64(fb[4:12]))
	indexSize := int64(binary.BigEndian.Uint64(fb[12:20]))
	numData := binary.BigEndian.Uint32(fb[20:24])
	numEntries := binary.BigEndian.Uint64(fb[24:32])
	if indexOff < 0 || indexSize < 0 || indexOff+indexSize > fi.Size() {
		f.Close()
		return nil, ErrCorrupt
	}
	raw := make([]byte, indexSize)
	if _, err := f.ReadAt(raw, indexOff); err != nil {
		f.Close()
		return nil, err
	}
	t := &table{file: f, path: path, size: fi.Size(), entries: numEntries, cache: cache}
	if err := t.parseIndex(raw, numData); err != nil {
		f.Close()
		return nil, err
	}
	return t, nil
}

func (t *table) parseIndex(raw []byte, n uint32) error {
	t.index = make([]blockHandle, 0, n)
	t.lastKeys = make([][]byte, 0, n)
	for i := uint32(0); i < n; i++ {
		if len(raw) < 4 {
			return ErrCorrupt
		}
		klen := int(binary.BigEndian.Uint32(raw[0:4]))
		raw = raw[4:]
		if klen <= 0 || len(raw) < klen+16 {
			return ErrCorrupt
		}
		key := append([]byte(nil), raw[:klen]...)
		raw = raw[klen:]
		off := binary.BigEndian.Uint64(raw[0:8])
		size := binary.BigEndian.Uint64(raw[8:16])
		raw = raw[16:]
		t.lastKeys = append(t.lastKeys, key)
		t.index = append(t.index, blockHandle{offset: off, size: size})
	}
	return nil
}

// findBlock returns the index of the first block whose last key is >= target.
func (t *table) findBlock(target []byte) int {
	lo, hi := 0, len(t.lastKeys)-1
	for lo < hi {
		mid := (lo + hi) / 2
		if bytes.Compare(t.lastKeys[mid], target) < 0 {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if len(t.lastKeys) == 0 {
		return -1
	}
	return lo
}

func blockCacheKey(path string, off uint64) string {
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], off)
	return path + "#" + string(b[:])
}

// entriesOf returns the block's entry bytes, using the cache when possible.
func (t *table) entriesOf(i int) ([]byte, error) {
	h := t.index[i]
	key := blockCacheKey(t.path, h.offset)
	if b := t.cache.get(key); b != nil {
		return b, nil
	}
	raw := make([]byte, h.size)
	if _, err := t.file.ReadAt(raw, int64(h.offset)); err != nil {
		return nil, err
	}
	if len(raw) < 12 {
		return nil, ErrCorrupt
	}
	if crc32.Checksum(raw[:len(raw)-4], castagnoli) != binary.BigEndian.Uint32(raw[len(raw)-4:]) {
		return nil, ErrCorrupt
	}
	nRestarts := int(binary.BigEndian.Uint32(raw[len(raw)-8:]))
	start := len(raw) - 8 - nRestarts*4
	if start < 0 {
		return nil, ErrCorrupt
	}
	body := raw[:start]
	t.cache.put(key, body)
	return body, nil
}

// tableIter is a two-level iterator over one table file.
type tableIter struct {
	t     *table
	bi    int
	block []byte
	pos   int
	key   []byte
	value []byte
	ok    bool
	err   error
}

func (t *table) newIter() *tableIter { return &tableIter{t: t} }

func (it *tableIter) First() {
	if len(it.t.index) == 0 {
		it.ok = false
		return
	}
	it.load(0)
	it.pos = 0
	it.key = nil
	it.decode()
}

func (it *tableIter) SeekGE(target []byte) {
	bi := it.t.findBlock(target)
	if bi < 0 {
		it.ok = false
		return
	}
	it.load(bi)
	it.pos = 0
	it.key = nil
	for {
		it.decode()
		if !it.ok {
			break
		}
		if bytes.Compare(it.key, target) >= 0 {
			return
		}
	}
	it.ok = false
}

func (it *tableIter) load(bi int) {
	b, err := it.t.entriesOf(bi)
	if err != nil {
		it.err = err
		it.ok = false
		return
	}
	it.bi = bi
	it.block = b
}

func (it *tableIter) Valid() bool { return it.ok }

func (it *tableIter) Next() {
	if !it.ok {
		return
	}
	if it.pos < len(it.block) {
		it.decode()
		return
	}
	if it.bi+1 >= len(it.t.index) {
		it.ok = false
		return
	}
	it.load(it.bi + 1)
	it.pos = 0
	it.key = nil
	it.decode()
}

func (it *tableIter) Key() []byte   { return it.key }
func (it *tableIter) Value() []byte { return it.value }
func (it *tableIter) Err() error    { return it.err }

func (it *tableIter) decode() {
	it.ok = false
	if it.err != nil || it.pos >= len(it.block) {
		return
	}
	e := it.block[it.pos:]
	if len(e) < 12 {
		it.err = ErrCorrupt
		return
	}
	common := int(binary.BigEndian.Uint32(e[0:4]))
	rest := int(binary.BigEndian.Uint32(e[4:8]))
	vlen := int(binary.BigEndian.Uint32(e[8:12]))
	e = e[12:]
	if common > len(it.key) || len(e) < rest+vlen {
		it.err = ErrCorrupt
		return
	}
	nk := make([]byte, common+rest)
	copy(nk, it.key[:common])
	copy(nk[common:], e[:rest])
	it.key = nk
	it.value = e[rest : rest+vlen]
	it.pos += 12 + rest + vlen
	it.ok = true
}

// tableWriter builds a table file. Keys must be added in ascending order.
type tableWriter struct {
	f          *os.File
	buf        *bufio.Writer
	offset     uint64
	block      []byte
	restart    []uint32
	prevKey    []byte
	lastKey    []byte
	index      []byte
	indexN     uint32
	entries    uint64
	blockBytes int
}

func newTableWriter(f *os.File, blockBytes int) *tableWriter {
	return &tableWriter{f: f, buf: bufio.NewWriterSize(f, 128<<10), blockBytes: blockBytes}
}

func (w *tableWriter) add(key, value []byte) error {
	if len(w.block) > 0 && len(w.block) >= w.blockBytes {
		if err := w.flushBlock(); err != nil {
			return err
		}
	}
	if len(w.block) == 0 || len(w.restart)%restartStride == 0 {
		w.restart = append(w.restart, uint32(len(w.block)))
	}
	var tmp [4]byte
	common := 0
	for common < len(key) && common < len(w.prevKey) && key[common] == w.prevKey[common] {
		common++
	}
	binary.BigEndian.PutUint32(tmp[:], uint32(common))
	w.block = append(w.block, tmp[:]...)
	binary.BigEndian.PutUint32(tmp[:], uint32(len(key)-common))
	w.block = append(w.block, tmp[:]...)
	binary.BigEndian.PutUint32(tmp[:], uint32(len(value)))
	w.block = append(w.block, tmp[:]...)
	w.block = append(w.block, key[common:]...)
	w.block = append(w.block, value...)
	w.prevKey = append(w.prevKey[:0], key...)
	w.lastKey = append(w.lastKey[:0], key...)
	w.entries++
	return nil
}

func (w *tableWriter) flushBlock() error {
	if len(w.block) == 0 {
		return nil
	}
	var tmp [4]byte
	for _, r := range w.restart {
		binary.BigEndian.PutUint32(tmp[:], r)
		w.block = append(w.block, tmp[:]...)
	}
	binary.BigEndian.PutUint32(tmp[:], uint32(len(w.restart)))
	w.block = append(w.block, tmp[:]...)
	crc := crc32.Checksum(w.block, castagnoli)
	binary.BigEndian.PutUint32(tmp[:], crc)
	w.block = append(w.block, tmp[:]...)

	h := blockHandle{offset: w.offset, size: uint64(len(w.block))}
	if _, err := w.buf.Write(w.block); err != nil {
		return err
	}
	w.offset += uint64(len(w.block))

	binary.BigEndian.PutUint32(tmp[:], uint32(len(w.lastKey)))
	w.index = append(w.index, tmp[:]...)
	w.index = append(w.index, w.lastKey...)
	var b8 [8]byte
	binary.BigEndian.PutUint64(b8[:], h.offset)
	w.index = append(w.index, b8[:]...)
	binary.BigEndian.PutUint64(b8[:], h.size)
	w.index = append(w.index, b8[:]...)
	w.indexN++

	w.block = w.block[:0]
	w.restart = w.restart[:0]
	w.prevKey = w.prevKey[:0]
	return nil
}

// finish writes the index and footer, fsyncs and closes the file, returning
// the final size and entry count.
func (w *tableWriter) finish() (size int64, entries uint64, err error) {
	if err := w.flushBlock(); err != nil {
		return 0, 0, err
	}
	indexOff := w.offset
	if _, err := w.buf.Write(w.index); err != nil {
		return 0, 0, err
	}
	var fb [footerSize]byte
	binary.BigEndian.PutUint32(fb[0:4], tableMagic)
	binary.BigEndian.PutUint64(fb[4:12], indexOff)
	binary.BigEndian.PutUint64(fb[12:20], uint64(len(w.index)))
	binary.BigEndian.PutUint32(fb[20:24], w.indexN)
	binary.BigEndian.PutUint64(fb[24:32], w.entries)
	binary.BigEndian.PutUint32(fb[32:36], crc32.Checksum(fb[:32], castagnoli))
	if _, err := w.buf.Write(fb[:]); err != nil {
		return 0, 0, err
	}
	if err := w.buf.Flush(); err != nil {
		return 0, 0, err
	}
	if err := w.f.Sync(); err != nil {
		return 0, 0, err
	}
	fi, err := w.f.Stat()
	if err != nil {
		return 0, 0, err
	}
	if err := w.f.Close(); err != nil {
		return 0, 0, err
	}
	return fi.Size(), w.entries, nil
}

// blockCache is a bounded LRU of uncompressed data blocks.
type blockCache struct {
	mu     sync.Mutex
	max    int64
	cur    int64
	ll     *lruList
	items  map[string]*lruElem
	hits   atomic.Uint64
	misses atomic.Uint64
}

func newBlockCache(max int64) *blockCache {
	return &blockCache{max: max, ll: newLRUList(), items: make(map[string]*lruElem)}
}

func (c *blockCache) get(k string) []byte {
	c.mu.Lock()
	e, ok := c.items[k]
	if ok {
		c.ll.moveToFront(e)
		c.hits.Add(1)
		c.mu.Unlock()
		return e.val
	}
	c.mu.Unlock()
	c.misses.Add(1)
	return nil
}

func (c *blockCache) put(k string, v []byte) {
	if int64(len(v)) > c.max/8 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.items[k]; ok {
		e.val = v
		c.ll.moveToFront(e)
		return
	}
	e := &lruElem{key: k, val: v}
	c.items[k] = e
	c.ll.pushFront(e)
	c.cur += int64(len(v))
	for c.cur > c.max {
		back := c.ll.back()
		if back == nil {
			break
		}
		c.ll.remove(back)
		delete(c.items, back.key)
		c.cur -= int64(len(back.val))
	}
}

func (c *blockCache) stats() (hits, misses, bytes uint64) {
	c.mu.Lock()
	n := uint64(c.cur)
	c.mu.Unlock()
	return c.hits.Load(), c.misses.Load(), n
}

type lruElem struct {
	key        string
	val        []byte
	prev, next *lruElem
}

type lruList struct{ root lruElem }

func newLRUList() *lruList {
	l := &lruList{}
	l.root.next = &l.root
	l.root.prev = &l.root
	return l
}

func (l *lruList) pushFront(e *lruElem) {
	e.prev = &l.root
	e.next = l.root.next
	l.root.next.prev = e
	l.root.next = e
}

func (l *lruList) remove(e *lruElem) {
	e.prev.next = e.next
	e.next.prev = e.prev
}

func (l *lruList) moveToFront(e *lruElem) {
	if l.root.next == e {
		return
	}
	l.remove(e)
	l.pushFront(e)
}

func (l *lruList) back() *lruElem {
	if l.root.prev == &l.root {
		return nil
	}
	return l.root.prev
}
