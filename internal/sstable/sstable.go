// Package sstable implements immutable, index-structured disk tables.
//
// Layout: data blocks (CRC-protected), bloom block, index block, fixed 64-byte
// footer. Data blocks use prefix compression with restart points so in-block
// binary search stays O(log n) without touching every key.
package sstable

import (
	"bytes"
	"container/list"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/fnv"
	"os"
	"sync"

	"relib/internal/codes"
)

const (
	blockRestartInterval = 16
	blockTargetSize      = 4096
	footerLen            = 64
	crcLen               = 4
	bloomBitsPerKey      = 10
	bloomHashCount       = 7
)

var footerMagic = []byte("RELIBSST")

// ---------- block encoding ----------

type blockBuilder struct {
	buf      bytes.Buffer
	restarts []uint32
	counter  int
	lastKey  []byte
}

func (b *blockBuilder) add(key, value []byte) {
	if b.counter%blockRestartInterval == 0 {
		b.restarts = append(b.restarts, uint32(b.buf.Len()))
	}
	shared := 0
	if b.counter%blockRestartInterval != 0 {
		shared = sharedPrefix(b.lastKey, key)
	}
	var uvar [binary.MaxVarintLen64]byte
	n := binary.PutUvarint(uvar[:], uint64(shared))
	b.buf.Write(uvar[:n])
	n = binary.PutUvarint(uvar[:], uint64(len(key)-shared))
	b.buf.Write(uvar[:n])
	n = binary.PutUvarint(uvar[:], uint64(len(value)))
	b.buf.Write(uvar[:n])
	b.buf.Write(key[shared:])
	b.buf.Write(value)
	b.lastKey = append(b.lastKey[:0], key...)
	b.counter++
}

func (b *blockBuilder) finish() []byte {
	for _, r := range b.restarts {
		var tmp [4]byte
		binary.BigEndian.PutUint32(tmp[:], r)
		b.buf.Write(tmp[:])
	}
	var tmp [4]byte
	binary.BigEndian.PutUint32(tmp[:], uint32(len(b.restarts)))
	b.buf.Write(tmp[:])
	return b.buf.Bytes()
}

func sharedPrefix(a, b []byte) int {
	n := len(a)
	if len(b) < n {
		n = len(b)
	}
	i := 0
	for ; i < n; i++ {
		if a[i] != b[i] {
			break
		}
	}
	return i
}

type blockIter struct {
	data       []byte
	restarts   []uint32
	pos        int    // entry offset
	key, value []byte // current
	done       bool
}

func newBlockIter(data []byte) (*blockIter, error) {
	if len(data) < 4 {
		return nil, errors.New("sstable: block too short")
	}
	count := binary.BigEndian.Uint32(data[len(data)-4:])
	if int(count)*4+4 > len(data) {
		return nil, errors.New("sstable: bad restart table")
	}
	base := len(data) - 4 - int(count)*4
	restarts := make([]uint32, count)
	for i := range restarts {
		restarts[i] = binary.BigEndian.Uint32(data[base+i*4:])
	}
	return &blockIter{data: data, restarts: restarts, done: true}, nil
}

func (it *blockIter) seekFirst() bool {
	if len(it.restarts) == 0 {
		return false
	}
	it.pos = int(it.restarts[0])
	it.done = false
	return it.parse()
}

// seek moves to the first key >= target using restart-point binary search.
func (it *blockIter) seek(target []byte) bool {
	lo, hi := 0, len(it.restarts)-1
	for lo < hi {
		mid := (lo + hi + 1) / 2
		if bytes.Compare(it.keyAt(int(it.restarts[mid])), target) < 0 {
			lo = mid
		} else {
			hi = mid - 1
		}
	}
	it.pos = int(it.restarts[lo])
	it.done = false
	if !it.parse() {
		return false
	}
	for bytes.Compare(it.key, target) < 0 {
		if !it.next() {
			return false
		}
	}
	return true
}

func (it *blockIter) next() bool {
	if it.done {
		return false
	}
	return it.parse()
}

func (it *blockIter) keyAt(pos int) []byte {
	_, n1 := binary.Uvarint(it.data[pos:])
	p := pos + n1
	unshared, n2 := binary.Uvarint(it.data[p:])
	p += n2
	return it.data[p : p+int(unshared)]
}

func (it *blockIter) parse() bool {
	limit := len(it.data) - 4 - len(it.restarts)*4
	if it.pos >= limit {
		it.done = true
		return false
	}
	shared, n1 := binary.Uvarint(it.data[it.pos:])
	if n1 <= 0 {
		it.done = true
		return false
	}
	p := it.pos + n1
	unshared, n2 := binary.Uvarint(it.data[p:])
	if n2 <= 0 {
		it.done = true
		return false
	}
	p += n2
	vlen, n3 := binary.Uvarint(it.data[p:])
	if n3 <= 0 {
		it.done = true
		return false
	}
	p += n3
	key := make([]byte, 0, int(shared)+int(unshared))
	key = append(key, it.key[:shared]...)
	key = append(key, it.data[p:p+int(unshared)]...)
	p += int(unshared)
	it.key = key
	it.value = it.data[p : p+int(vlen)]
	it.pos = p + int(vlen)
	return true
}

// ---------- bloom filter ----------

type bloomFilter struct {
	bits []byte
	k    int
	m    uint64
}

func newBloom(keys [][]byte) *bloomFilter {
	if len(keys) == 0 {
		return &bloomFilter{k: bloomHashCount}
	}
	m := uint64(len(keys) * bloomBitsPerKey)
	if m < 64 {
		m = 64
	}
	bf := &bloomFilter{bits: make([]byte, (m+7)/8), k: bloomHashCount, m: m}
	for _, key := range keys {
		h1, h2 := bloomHashes(key)
		for i := 0; i < bf.k; i++ {
			bit := (h1 + uint64(i)*h2) % m
			bf.bits[bit/8] |= 1 << (bit % 8)
		}
	}
	return bf
}

func (bf *bloomFilter) mayContain(key []byte) bool {
	if bf.m == 0 {
		return false
	}
	h1, h2 := bloomHashes(key)
	for i := 0; i < bf.k; i++ {
		bit := (h1 + uint64(i)*h2) % bf.m
		if bf.bits[bit/8]&(1<<(bit%8)) == 0 {
			return false
		}
	}
	return true
}

func bloomHashes(b []byte) (uint64, uint64) {
	h := fnv.New64a()
	h.Write(b)
	h1 := h.Sum64()
	// Derive a second independent-ish hash via splitmix64.
	h2 := h1
	h2 ^= h2 >> 30
	h2 *= 0xbf58476d1ce4e5b9
	h2 ^= h2 >> 27
	h2 *= 0x94d049bb133111eb
	h2 ^= h2 >> 31
	if h2 == 0 {
		h2 = 0x9e3779b97f4a7c15
	}
	return h1, h2
}

func (bf *bloomFilter) encode() []byte {
	out := make([]byte, 0, len(bf.bits)+2)
	out = append(out, byte(bf.k))
	var l [4]byte
	binary.BigEndian.PutUint32(l[:], uint32(len(bf.bits)))
	out = append(out, l[:]...)
	return append(out, bf.bits...)
}

func decodeBloom(b []byte) (*bloomFilter, error) {
	if len(b) < 5 {
		return nil, errors.New("sstable: short bloom block")
	}
	k := int(b[0])
	blen := binary.BigEndian.Uint32(b[1:5])
	if int(5+blen) != len(b) {
		return nil, errors.New("sstable: bad bloom block")
	}
	bits := append([]byte(nil), b[5:]...)
	return &bloomFilter{bits: bits, k: k, m: uint64(len(bits)) * 8}, nil
}

// ---------- block cache ----------

// Cache is a byte-budgeted LRU cache of decoded block bytes.
type Cache struct {
	mu       sync.Mutex
	ll       *list.List
	items    map[string]*list.Element
	bytes    int64
	capBytes int64
	hits     int64
	misses   int64
}

type cacheEntry struct {
	key  string
	data []byte
}

// NewCache creates an LRU cache capped at capBytes.
func NewCache(capBytes int64) *Cache {
	return &Cache{ll: list.New(), items: make(map[string]*list.Element), capBytes: capBytes}
}

func (c *Cache) get(key string) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		c.ll.MoveToFront(el)
		c.hits++
		return el.Value.(*cacheEntry).data, true
	}
	c.misses++
	return nil, false
}

func (c *Cache) put(key string, data []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok {
		c.ll.MoveToFront(el)
		return
	}
	el := c.ll.PushFront(&cacheEntry{key: key, data: data})
	c.items[key] = el
	c.bytes += int64(len(data))
	for c.bytes > c.capBytes && c.ll.Len() > 1 {
		old := c.ll.Back()
		ent := old.Value.(*cacheEntry)
		delete(c.items, ent.key)
		c.bytes -= int64(len(ent.data))
		c.ll.Remove(old)
	}
}

// Stats returns cache hit/miss counters and resident bytes.
func (c *Cache) Stats() (hits, misses, residentBytes int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.hits, c.misses, c.bytes
}

// ---------- writer ----------

// Handle locates a block inside a file.
type Handle struct {
	Offset uint64
	Size   uint64
}

func encodeHandle(h Handle) []byte {
	var buf [binary.MaxVarintLen64 * 2]byte
	n := binary.PutUvarint(buf[:], h.Offset)
	n += binary.PutUvarint(buf[n:], h.Size)
	return append([]byte(nil), buf[:n]...)
}

func decodeHandle(b []byte) (Handle, error) {
	off, n1 := binary.Uvarint(b)
	if n1 <= 0 {
		return Handle{}, errors.New("sstable: bad handle")
	}
	size, n2 := binary.Uvarint(b[n1:])
	if n2 <= 0 {
		return Handle{}, errors.New("sstable: bad handle")
	}
	return Handle{Offset: off, Size: size}, nil
}

// Writer builds one SSTable.
type Writer struct {
	f          *os.File
	id         uint64
	data       blockBuilder
	index      blockBuilder
	bloomKeys  [][]byte
	blockStart int64
	minSeq     uint64
	maxSeq     uint64
	entries    int64
}

// NewWriter creates a table file at path.
func NewWriter(path string, id uint64) (*Writer, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_TRUNC, 0o644)
	if err != nil {
		return nil, err
	}
	return &Writer{f: f, id: id, minSeq: ^uint64(0)}, nil
}

// Add appends one internal key/value pair (must be globally sorted).
func (w *Writer) Add(internalKey, value []byte) error {
	if w.data.buf.Len() >= blockTargetSize {
		if err := w.flushDataBlock(); err != nil {
			return err
		}
	}
	uk, seq, err := codes.DecodeInternalKey(internalKey)
	if err != nil {
		return err
	}
	if seq < w.minSeq {
		w.minSeq = seq
	}
	if seq > w.maxSeq {
		w.maxSeq = seq
	}
	w.data.add(internalKey, value)
	w.bloomKeys = append(w.bloomKeys, codes.EncodeUserKey(uk, nil))
	w.entries++
	return nil
}

func (w *Writer) flushDataBlock() error {
	if w.data.counter == 0 {
		return nil
	}
	raw := w.data.finish()
	h := Handle{Offset: uint64(w.blockStart), Size: uint64(len(raw))}
	if err := w.writeCrcBlock(raw); err != nil {
		return err
	}
	// Index key is the last key of the block.
	w.index.add(append([]byte(nil), w.data.lastKey...), encodeHandle(h))
	w.blockStart += int64(len(raw) + crcLen)
	w.data = blockBuilder{}
	return nil
}

func (w *Writer) writeCrcBlock(raw []byte) error {
	if _, err := w.f.Write(raw); err != nil {
		return err
	}
	crc := crc32Block(raw)
	if _, err := w.f.Write(crc); err != nil {
		return err
	}
	return nil
}

// Close finalizes bloom, index and footer, then fsyncs.
func (w *Writer) Close() error {
	if err := w.flushDataBlock(); err != nil {
		return err
	}
	bf := newBloom(w.bloomKeys)
	bloomRaw := bf.encode()
	bloomHandle := Handle{Offset: uint64(w.blockStart), Size: uint64(len(bloomRaw))}
	if err := w.writeCrcBlock(bloomRaw); err != nil {
		return err
	}
	indexRaw := w.index.finish()
	indexHandle := Handle{Offset: bloomHandle.Offset + bloomHandle.Size + crcLen, Size: uint64(len(indexRaw))}
	if err := w.writeCrcBlock(indexRaw); err != nil {
		return err
	}
	if w.minSeq == ^uint64(0) {
		w.minSeq = 0
	}
	var footer [footerLen]byte
	copy(footer[0:8], footerMagic)
	binary.BigEndian.PutUint64(footer[8:16], bloomHandle.Offset)
	binary.BigEndian.PutUint64(footer[16:24], bloomHandle.Size)
	binary.BigEndian.PutUint64(footer[24:32], indexHandle.Offset)
	binary.BigEndian.PutUint64(footer[32:40], indexHandle.Size)
	binary.BigEndian.PutUint64(footer[40:48], w.minSeq)
	binary.BigEndian.PutUint64(footer[48:56], w.maxSeq)
	copy(footer[56:64], footerMagic)
	if _, err := w.f.Write(footer[:]); err != nil {
		return err
	}
	if err := w.f.Sync(); err != nil {
		return err
	}
	return w.f.Close()
}

// Entries returns the number of keys written.
func (w *Writer) Entries() int64 { return w.entries }

// ---------- reader ----------

// Reader is a memory-mapped-light table: only footer, index and bloom reside
// in memory; data blocks are paged through the shared cache.
type Reader struct {
	file      *os.File
	path      string
	id        uint64
	bloom     *bloomFilter
	indexKeys [][]byte
	indexVals []Handle
	minSeq    uint64
	maxSeq    uint64
	cache     *Cache
}

// Open validates footer and loads index + bloom.
func Open(path string, id uint64, cache *Cache) (*Reader, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	r := &Reader{file: f, path: path, id: id, cache: cache}
	var footer [footerLen]byte
	info, _ := f.Stat()
	if info.Size() < footerLen {
		f.Close()
		return nil, fmt.Errorf("sstable: %s shorter than footer", path)
	}
	if _, err := f.ReadAt(footer[:], info.Size()-footerLen); err != nil {
		f.Close()
		return nil, err
	}
	if !bytes.Equal(footer[0:8], footerMagic) || !bytes.Equal(footer[56:64], footerMagic) {
		f.Close()
		return nil, fmt.Errorf("sstable: %s bad footer magic", path)
	}
	bloomHandle := Handle{Offset: be64(footer[8:16]), Size: be64(footer[16:24])}
	indexHandle := Handle{Offset: be64(footer[24:32]), Size: be64(footer[32:40])}
	r.minSeq, r.maxSeq = be64(footer[40:48]), be64(footer[48:56])

	bloomRaw, err := r.readHandle(bloomHandle)
	if err != nil {
		f.Close()
		return nil, err
	}
	if r.bloom, err = decodeBloom(bloomRaw); err != nil {
		f.Close()
		return nil, err
	}
	indexRaw, err := r.readHandle(indexHandle)
	if err != nil {
		f.Close()
		return nil, err
	}
	if err := r.parseIndex(indexRaw); err != nil {
		f.Close()
		return nil, err
	}
	return r, nil
}

func (r *Reader) parseIndex(raw []byte) error {
	it, err := newBlockIter(raw)
	if err != nil {
		return err
	}
	if !it.seekFirst() {
		return nil
	}
	for {
		h, err := decodeHandle(it.value)
		if err != nil {
			return err
		}
		r.indexKeys = append(r.indexKeys, append([]byte(nil), it.key...))
		r.indexVals = append(r.indexVals, h)
		if !it.next() {
			break
		}
	}
	return nil
}

// ID returns the table id.
func (r *Reader) ID() uint64 { return r.id }

// SeqBounds returns the min/max versions stored.
func (r *Reader) SeqBounds() (min, max uint64) { return r.minSeq, r.maxSeq }

// Close releases the file handle.
func (r *Reader) Close() error { return r.file.Close() }

func (r *Reader) readHandle(h Handle) ([]byte, error) {
	buf := make([]byte, h.Size)
	if _, err := r.file.ReadAt(buf, int64(h.Offset)); err != nil {
		return nil, err
	}
	// Verify CRC trailer.
	var crcb [crcLen]byte
	if _, err := r.file.ReadAt(crcb[:], int64(h.Offset+h.Size)); err != nil {
		return nil, err
	}
	if binary.BigEndian.Uint32(crcb[:]) != binary.BigEndian.Uint32(crc32Block(buf)) {
		return nil, fmt.Errorf("sstable: %s CRC mismatch at offset %d", r.path, h.Offset)
	}
	return buf, nil
}

func (r *Reader) cachedBlock(h Handle) (*blockIter, error) {
	key := fmt.Sprintf("%d:%d", r.id, h.Offset)
	if data, ok := r.cache.get(key); ok {
		return newBlockIter(data)
	}
	data, err := r.readHandle(h)
	if err != nil {
		return nil, err
	}
	r.cache.put(key, data)
	return newBlockIter(data)
}

// Get returns the newest version of userKey visible at maxSeq in this table.
func (r *Reader) Get(uk codes.UserKey, maxSeq uint64) (value []byte, seq uint64, ok bool, err error) {
	userPrefix := codes.EncodeUserKey(uk, nil)
	if !r.bloom.mayContain(userPrefix) {
		return nil, 0, false, nil
	}
	// Probe with the smallest internal key of this user key (zero suffix);
	// the first match is its newest stored version, then seq filters by view.
	probe := append(codes.EncodeUserKey(uk, nil), make([]byte, codes.SeqLen)...)
	idx := sortBlockIndex(r.indexKeys, probe)
	if idx >= len(r.indexVals) {
		return nil, 0, false, nil
	}
	it, err := r.cachedBlock(r.indexVals[idx])
	if err != nil {
		return nil, 0, false, err
	}
	if !it.seek(probe) {
		return nil, 0, false, nil
	}
	// Walk the version chain (newest first) to the first version visible at
	// maxSeq, staying inside this entry's user-key prefix.
	for bytes.HasPrefix(it.key, userPrefix) {
		_, seq, err = codes.DecodeInternalKey(it.key)
		if err != nil {
			return nil, 0, false, err
		}
		if seq <= maxSeq {
			return append([]byte(nil), it.value...), seq, true, nil
		}
		if !it.next() {
			break
		}
	}
	return nil, 0, false, nil
}

// Iterator returns an ascending iterator over the whole table.
func (r *Reader) Iterator() (*TableIterator, error) {
	return r.RangeIterator(nil, nil)
}

// RangeIterator iterates keys in [lo, hi]; nil means unbounded.
func (r *Reader) RangeIterator(lo, hi []byte) (*TableIterator, error) {
	ti := &TableIterator{r: r, hi: hi}
	if len(r.indexVals) == 0 {
		ti.done = true
		return ti, nil
	}
	idx := 0
	if lo != nil {
		idx = sortBlockIndex(r.indexKeys, lo)
		if idx >= len(r.indexVals) {
			ti.done = true
			return ti, nil
		}
	}
	var err error
	ti.block, err = r.cachedBlock(r.indexVals[idx])
	if err != nil {
		return nil, err
	}
	ti.blockIdx = idx
	if lo != nil {
		if !ti.block.seek(lo) {
			if !ti.advanceBlock() {
				ti.done = true
			}
		}
	} else if !ti.block.seekFirst() {
		ti.done = true
	}
	return ti, nil
}

func (r *Reader) blockHandle(i int) Handle { return r.indexVals[i] }

// TableIterator lazily pages through blocks.
type TableIterator struct {
	r        *Reader
	block    *blockIter
	blockIdx int
	hi       []byte
	done     bool
}

// Next returns the current key/value and advances.
func (t *TableIterator) Next() (key, value []byte, ok bool, err error) {
	if t.done {
		return nil, nil, false, nil
	}
	key, value = append([]byte(nil), t.block.key...), append([]byte(nil), t.block.value...)
	if t.hi != nil && bytes.Compare(key, t.hi) > 0 {
		t.done = true
		return nil, nil, false, nil
	}
	if !t.block.next() {
		if !t.advanceBlock() {
			t.done = true
		}
	}
	return key, value, true, nil
}

func (t *TableIterator) advanceBlock() bool {
	t.blockIdx++
	if t.blockIdx >= len(t.r.indexVals) {
		return false
	}
	it, err := t.r.cachedBlock(t.r.blockHandle(t.blockIdx))
	if err != nil {
		t.done = true
		return false
	}
	t.block = it
	return it.seekFirst()
}

// sortBlockIndex returns the first index whose boundary key >= target.
func sortBlockIndex(boundaries [][]byte, target []byte) int {
	lo, hi := 0, len(boundaries)
	for lo < hi {
		mid := (lo + hi) / 2
		if bytes.Compare(boundaries[mid], target) < 0 {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	return lo
}

func be64(b []byte) uint64 { return binary.BigEndian.Uint64(b) }
