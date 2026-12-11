// Package sst implements immutable sorted string tables: a sequence of
// CRC-protected data blocks, a sparse index (one first-key/offset/length
// record per block) and a checksummed footer. Tables are write-once and are
// queried through ReadAt plus a bounded block cache, so opening a store only
// loads footers and sparse indexes instead of every record.
package sst

import (
	"container/list"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

const (
	magic      = "SST1"
	footerTail = 4 // footer length prefix at EOF
)

// Entry is one sorted key/value record with the commit sequence that wrote it.
type Entry struct {
	Key   []byte
	Value []byte
	Seq   uint64
}

// Meta describes a written or opened table.
type Meta struct {
	Path       string
	NumEntries uint64
	MinKey     []byte
	MaxKey     []byte
	IndexBytes int
}

type indexRec struct {
	firstKey []byte
	offset   int64
	length   uint32
}

// BlockCache is a bounded byte-block LRU shared by all tables of a store.
type BlockCache struct {
	mu       sync.Mutex
	maxBytes int64
	used     int64
	ll       *list.List
	items    map[string]*list.Element
}

type cacheItem struct {
	key  string
	data []byte
	size int64
}

// NewBlockCache creates a cache bounded by maxBytes (zero means no caching).
func NewBlockCache(maxBytes int) *BlockCache {
	return &BlockCache{
		maxBytes: int64(maxBytes),
		ll:       list.New(),
		items:    make(map[string]*list.Element),
	}
}

// Get returns a cached block.
func (c *BlockCache) Get(key string) ([]byte, bool) {
	if c == nil || c.maxBytes <= 0 {
		return nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		c.ll.MoveToFront(el)
		return el.Value.(*cacheItem).data, true
	}
	return nil, false
}

// Put inserts a block, evicting LRU blocks until the budget holds.
func (c *BlockCache) Put(key string, data []byte) {
	if c == nil || c.maxBytes <= 0 || len(data) == 0 {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		c.ll.MoveToFront(el)
		return
	}
	it := &cacheItem{key: key, data: data, size: int64(len(data))}
	el := c.ll.PushFront(it)
	c.items[key] = el
	c.used += it.size
	for c.used > c.maxBytes && c.ll.Back() != nil {
		old := c.ll.Back()
		ci := old.Value.(*cacheItem)
		c.ll.Remove(old)
		delete(c.items, ci.key)
		c.used -= ci.size
	}
}

// Len returns the number of cached blocks (tests/metrics).
func (c *BlockCache) Len() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ll.Len()
}

func encodeEntry(e Entry) []byte {
	buf := make([]byte, 0, 12+len(e.Key)+len(e.Value)+8+4)
	var lb [4]byte
	binary.BigEndian.PutUint32(lb[:], uint32(len(e.Key)))
	buf = append(buf, lb[:]...)
	buf = append(buf, e.Key...)
	binary.BigEndian.PutUint32(lb[:], uint32(len(e.Value)))
	buf = append(buf, lb[:]...)
	buf = append(buf, e.Value...)
	var sb [8]byte
	binary.BigEndian.PutUint64(sb[:], e.Seq)
	buf = append(buf, sb[:]...)
	var cb [4]byte
	binary.BigEndian.PutUint32(cb[:], crc32.ChecksumIEEE(buf))
	buf = append(buf, cb[:]...)
	return buf
}

// DecodeEntry parses one encoded entry from b, returning the entry and the
// number of bytes consumed. The returned slices alias b.
func DecodeEntry(b []byte) (Entry, int, error) {
	if len(b) < 8+8+4 {
		return Entry{}, 0, errors.New("sst: entry too short")
	}
	kl := int(binary.BigEndian.Uint32(b[0:4]))
	if kl < 0 || 4+kl+4 > len(b) {
		return Entry{}, 0, errors.New("sst: bad key length")
	}
	key := b[4 : 4+kl]
	off := 4 + kl
	vl := int(binary.BigEndian.Uint32(b[off : off+4]))
	if vl < 0 || off+4+vl+8+4 > len(b) {
		return Entry{}, 0, errors.New("sst: bad value length")
	}
	value := b[off+4 : off+4+vl]
	seqOff := off + 4 + vl
	seq := binary.BigEndian.Uint64(b[seqOff : seqOff+8])
	crcWant := binary.BigEndian.Uint32(b[seqOff+8 : seqOff+12])
	crcGot := crc32.ChecksumIEEE(b[:seqOff+8])
	if crcWant != crcGot {
		return Entry{}, 0, errors.New("sst: entry crc mismatch")
	}
	return Entry{Key: key, Value: value, Seq: seq}, seqOff + 12, nil
}

// WriteFile writes entries (sorted by Key) to path via a temp file and atomic
// rename. blockTarget is the approximate uncompressed block size in bytes.
func WriteFile(path string, entries []Entry, blockTarget int) (Meta, error) {
	if blockTarget < 1024 {
		blockTarget = 4096
	}
	sorted := make([]Entry, len(entries))
	copy(sorted, entries)
	sort.Slice(sorted, func(i, j int) bool { return string(sorted[i].Key) < string(sorted[j].Key) })
	for i := 1; i < len(sorted); i++ {
		if string(sorted[i-1].Key) == string(sorted[i].Key) {
			return Meta{}, fmt.Errorf("sst: duplicate key %q", sorted[i].Key)
		}
	}

	dir := filepath.Dir(path)
	tmp, err := os.CreateTemp(dir, ".sst-tmp-*")
	if err != nil {
		return Meta{}, err
	}
	tmpName := tmp.Name()
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(tmpName)
		}
	}()

	var blocks []indexRec
	var offset int64
	var blockBuf []byte
	var firstKey []byte
	numEntries := uint64(0)
	var minKey, maxKey []byte

	flushBlock := func() error {
		if len(blockBuf) == 0 {
			return nil
		}
		if _, err := tmp.Write(blockBuf); err != nil {
			return err
		}
		blocks = append(blocks, indexRec{firstKey: append([]byte(nil), firstKey...), offset: offset, length: uint32(len(blockBuf))})
		offset += int64(len(blockBuf))
		blockBuf = nil
		firstKey = nil
		return nil
	}

	for _, e := range sorted {
		enc := encodeEntry(e)
		if len(blockBuf) == 0 {
			firstKey = e.Key
		}
		blockBuf = append(blockBuf, enc...)
		numEntries++
		if minKey == nil {
			minKey = append([]byte(nil), e.Key...)
		}
		maxKey = e.Key
		if len(blockBuf) >= blockTarget {
			if err := flushBlock(); err != nil {
				_ = tmp.Close()
				return Meta{}, err
			}
		}
	}
	if err := flushBlock(); err != nil {
		_ = tmp.Close()
		return Meta{}, err
	}

	indexOffset := offset
	var idxBuf []byte
	for _, rec := range blocks {
		var lb [4]byte
		binary.BigEndian.PutUint32(lb[:], uint32(len(rec.firstKey)))
		idxBuf = append(idxBuf, lb[:]...)
		idxBuf = append(idxBuf, rec.firstKey...)
		var ob [8]byte
		binary.BigEndian.PutUint64(ob[:], uint64(rec.offset))
		idxBuf = append(idxBuf, ob[:]...)
		var ll [4]byte
		binary.BigEndian.PutUint32(ll[:], rec.length)
		idxBuf = append(idxBuf, ll[:]...)
	}
	if _, err := tmp.Write(idxBuf); err != nil {
		_ = tmp.Close()
		return Meta{}, err
	}

	footerBody := buildFooter(indexOffset, uint32(len(idxBuf)), numEntries, minKey, maxKey)
	if _, err := tmp.Write(footerBody); err != nil {
		_ = tmp.Close()
		return Meta{}, err
	}
	var crcBuf [4]byte
	binary.BigEndian.PutUint32(crcBuf[:], crc32.ChecksumIEEE(footerBody))
	if _, err := tmp.Write(crcBuf[:]); err != nil {
		_ = tmp.Close()
		return Meta{}, err
	}
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(footerBody)+crcLen))
	if _, err := tmp.Write(lenBuf[:]); err != nil {
		_ = tmp.Close()
		return Meta{}, err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return Meta{}, err
	}
	if err := tmp.Close(); err != nil {
		return Meta{}, err
	}
	if err := os.Rename(tmpName, path); err != nil {
		return Meta{}, err
	}
	if d, err := os.Open(dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	committed = true
	return Meta{
		Path:       path,
		NumEntries: numEntries,
		MinKey:     minKey,
		MaxKey:     append([]byte(nil), maxKey...),
		IndexBytes: len(idxBuf),
	}, nil
}

const crcLen = 4

func buildFooter(indexOffset int64, indexLen uint32, numEntries uint64, minKey, maxKey []byte) []byte {
	size := 4 + 8 + 4 + 8 + 4 + len(minKey) + 4 + len(maxKey)
	buf := make([]byte, 0, size)
	buf = append(buf, magic...)
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], uint64(indexOffset))
	buf = append(buf, b[:]...)
	var l4 [4]byte
	binary.BigEndian.PutUint32(l4[:], indexLen)
	buf = append(buf, l4[:]...)
	binary.BigEndian.PutUint64(b[:], numEntries)
	buf = append(buf, b[:]...)
	binary.BigEndian.PutUint32(l4[:], uint32(len(minKey)))
	buf = append(buf, l4[:]...)
	buf = append(buf, minKey...)
	binary.BigEndian.PutUint32(l4[:], uint32(len(maxKey)))
	buf = append(buf, l4[:]...)
	buf = append(buf, maxKey...)
	return buf
}

// Table is an opened immutable table.
type Table struct {
	path  string
	f     *os.File
	cache *BlockCache
	meta  Meta
	index []indexRec
}

// Open reads and validates the footer and sparse index of path.
func Open(path string, cache *BlockCache) (*Table, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	fi, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	size := fi.Size()
	if size < footerTail+4 {
		_ = f.Close()
		return nil, fmt.Errorf("sst: %s too small", path)
	}
	var tail [4]byte
	if _, err := f.ReadAt(tail[:], size-footerTail); err != nil {
		_ = f.Close()
		return nil, err
	}
	footerLen := int(binary.BigEndian.Uint32(tail[:]))
	if footerLen <= 4 || int64(footerLen)+footerTail > size {
		_ = f.Close()
		return nil, fmt.Errorf("sst: %s bad footer length", path)
	}
	footerAll := make([]byte, footerLen)
	if _, err := f.ReadAt(footerAll, size-footerTail-int64(footerLen)); err != nil {
		_ = f.Close()
		return nil, err
	}
	body := footerAll[:len(footerAll)-4]
	wantCRC := binary.BigEndian.Uint32(footerAll[len(footerAll)-4:])
	if crc32.ChecksumIEEE(body) != wantCRC {
		_ = f.Close()
		return nil, fmt.Errorf("sst: %s footer crc mismatch", path)
	}
	pos := 0
	if string(body[pos:pos+4]) != magic {
		_ = f.Close()
		return nil, fmt.Errorf("sst: %s bad magic", path)
	}
	pos += 4
	indexOffset := int64(binary.BigEndian.Uint64(body[pos : pos+8]))
	pos += 8
	indexLen := int(binary.BigEndian.Uint32(body[pos : pos+4]))
	pos += 4
	numEntries := binary.BigEndian.Uint64(body[pos : pos+8])
	pos += 8
	minLen := int(binary.BigEndian.Uint32(body[pos : pos+4]))
	pos += 4
	minKey := append([]byte(nil), body[pos:pos+minLen]...)
	pos += minLen
	maxLen := int(binary.BigEndian.Uint32(body[pos : pos+4]))
	pos += 4
	maxKey := append([]byte(nil), body[pos:pos+maxLen]...)
	pos += maxLen
	if pos != len(body) {
		_ = f.Close()
		return nil, fmt.Errorf("sst: %s trailing footer bytes", path)
	}

	idx := make([]byte, indexLen)
	if _, err := f.ReadAt(idx, indexOffset); err != nil {
		_ = f.Close()
		return nil, err
	}
	var recs []indexRec
	for p := 0; p < len(idx); {
		if p+4 > len(idx) {
			_ = f.Close()
			return nil, errors.New("sst: truncated sparse index")
		}
		kl := int(binary.BigEndian.Uint32(idx[p : p+4]))
		p += 4
		if p+kl+8+4 > len(idx) {
			_ = f.Close()
			return nil, errors.New("sst: bad sparse index record")
		}
		key := append([]byte(nil), idx[p:p+kl]...)
		p += kl
		off := int64(binary.BigEndian.Uint64(idx[p : p+8]))
		p += 8
		blen := binary.BigEndian.Uint32(idx[p : p+4])
		p += 4
		recs = append(recs, indexRec{firstKey: key, offset: off, length: blen})
	}
	if len(recs) == 0 && numEntries > 0 {
		_ = f.Close()
		return nil, fmt.Errorf("sst: %s empty sparse index", path)
	}
	return &Table{
		path:  path,
		f:     f,
		cache: cache,
		index: recs,
		meta:  Meta{Path: path, NumEntries: numEntries, MinKey: minKey, MaxKey: maxKey, IndexBytes: indexLen},
	}, nil
}

// Meta returns table metadata.
func (t *Table) Meta() Meta { return t.meta }

// Path returns the file path.
func (t *Table) Path() string { return t.path }

// Close releases the underlying file.
func (t *Table) Close() error {
	if t == nil || t.f == nil {
		return nil
	}
	err := t.f.Close()
	t.f = nil
	return err
}

func (t *Table) readBlock(bi int) ([]byte, error) {
	rec := t.index[bi]
	key := fmt.Sprintf("%s#%d", t.path, rec.offset)
	if data, ok := t.cache.Get(key); ok {
		return data, nil
	}
	data := make([]byte, rec.length)
	if _, err := t.f.ReadAt(data, rec.offset); err != nil {
		return nil, err
	}
	t.cache.Put(key, data)
	return data, nil
}

// parseBlock decodes every entry in a block. The returned entries alias data.
func parseBlock(data []byte) ([]Entry, error) {
	var out []Entry
	for p := 0; p < len(data); {
		e, n, err := DecodeEntry(data[p:])
		if err != nil {
			return nil, err
		}
		out = append(out, e)
		p += n
	}
	return out, nil
}

// blockForSeek returns the block index that may contain key: the last block
// whose first key is <= key.
func (t *Table) blockForSeek(key []byte) int {
	n := len(t.index)
	if n == 0 {
		return -1
	}
	// first index record with firstKey > key
	i := sort.Search(n, func(i int) bool { return string(t.index[i].firstKey) > string(key) })
	return i - 1
}

// Get returns the exact entry for key.
func (t *Table) Get(key []byte) (Entry, bool, error) {
	if len(t.index) == 0 {
		return Entry{}, false, nil
	}
	bi := t.blockForSeek(key)
	if bi < 0 {
		// key before the first block's first key: could still equal first key
		// only if blockForSeek returned -1 when key < firstKey; no exact match.
		return Entry{}, false, nil
	}
	data, err := t.readBlock(bi)
	if err != nil {
		return Entry{}, false, err
	}
	entries, err := parseBlock(data)
	if err != nil {
		return Entry{}, false, fmt.Errorf("sst: %s block %d: %w", t.path, bi, err)
	}
	pos := sort.Search(len(entries), func(i int) bool { return string(entries[i].Key) >= string(key) })
	if pos < len(entries) && string(entries[pos].Key) == string(key) {
		return entries[pos], true, nil
	}
	return Entry{}, false, nil
}

// Iterator is a forward/positioned iterator over one table.
type Iterator struct {
	t       *Table
	bi      int
	raw     []byte
	entries []Entry
	pos     int
	valid   bool
	err     error
}

// SeekGE positions at the first entry with key >= target.
func (t *Table) SeekGE(target []byte) (*Iterator, error) {
	it := &Iterator{t: t, bi: -1, pos: 0}
	if len(t.index) == 0 {
		return it, nil
	}
	bi := t.blockForSeek(target)
	if bi < 0 {
		bi = 0
	}
	it.bi = bi
	if err := it.loadBlock(); err != nil {
		it.err = err
		return it, err
	}
	it.pos = sort.Search(len(it.entries), func(i int) bool { return string(it.entries[i].Key) >= string(target) })
	if it.pos >= len(it.entries) {
		// Move to the first entry of the next block.
		if it.bi+1 < len(t.index) {
			it.bi++
			it.pos = 0
			if err := it.loadBlock(); err != nil {
				it.err = err
				return it, err
			}
		} else {
			it.valid = false
			return it, nil
		}
	}
	it.valid = true
	return it, nil
}

// SeekForPrev positions at the last entry with key <= limit.
func (t *Table) SeekForPrev(limit []byte) (*Iterator, error) {
	it := &Iterator{t: t, bi: -1}
	if len(t.index) == 0 {
		return it, nil
	}
	bi := t.blockForSeek(limit)
	if bi < 0 {
		return it, nil // everything is greater than limit
	}
	it.bi = bi
	if err := it.loadBlock(); err != nil {
		it.err = err
		return it, err
	}
	pos := sort.Search(len(it.entries), func(i int) bool { return string(it.entries[i].Key) > string(limit) }) - 1
	if pos < 0 {
		// The chosen block starts above limit; try the previous block.
		if bi > 0 {
			it.bi = bi - 1
			if err := it.loadBlock(); err != nil {
				it.err = err
				return it, err
			}
			pos = len(it.entries) - 1
		} else {
			return it, nil
		}
	}
	it.pos = pos
	it.valid = true
	return it, nil
}

func (it *Iterator) loadBlock() error {
	data, err := it.t.readBlock(it.bi)
	if err != nil {
		return err
	}
	entries, err := parseBlock(data)
	if err != nil {
		return fmt.Errorf("sst: %s block %d: %w", it.t.path, it.bi, err)
	}
	it.raw = data
	it.entries = entries
	return nil
}

// Valid reports whether the iterator points at an entry.
func (it *Iterator) Valid() bool { return it != nil && it.valid && it.err == nil }

// Err returns any iteration/IO error.
func (it *Iterator) Err() error { return it.err }

// Key returns the current key (aliases block memory).
func (it *Iterator) Key() []byte { return it.entries[it.pos].Key }

// Value returns the current value (aliases block memory).
func (it *Iterator) Value() []byte { return it.entries[it.pos].Value }

// Seq returns the current entry commit sequence.
func (it *Iterator) Seq() uint64 { return it.entries[it.pos].Seq }

// Next advances to the next entry.
func (it *Iterator) Next() bool {
	if it.err != nil || !it.valid {
		return false
	}
	it.pos++
	if it.pos < len(it.entries) {
		return true
	}
	for {
		it.bi++
		if it.bi >= len(it.t.index) {
			it.valid = false
			return false
		}
		if err := it.loadBlock(); err != nil {
			it.err = err
			it.valid = false
			return false
		}
		it.pos = 0
		if len(it.entries) > 0 {
			return true
		}
	}
}

// Verify scans every block and checks every entry CRC. It returns the number
// of entries checked.
func (t *Table) Verify() (uint64, error) {
	var n uint64
	for bi := range t.index {
		data, err := t.readBlock(bi)
		if err != nil {
			return n, err
		}
		entries, err := parseBlock(data)
		if err != nil {
			return n, fmt.Errorf("block %d: %w", bi, err)
		}
		n += uint64(len(entries))
	}
	if n != t.meta.NumEntries {
		return n, fmt.Errorf("sst: %s entry count mismatch index=%d footer=%d", t.path, n, t.meta.NumEntries)
	}
	return n, nil
}
