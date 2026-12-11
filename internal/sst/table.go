// Package sst 实现不可变的有序字符串表（SSTable）。
//
// 一个表保存若干按 (key, rev) 排序的条目，同一 key 在不同 rev 上可以
// 有多个条目——清理压缩后，保留版本区间内的中间版本仍可被读到。
//
// 文件布局：
//
//	文件头   magic "TSTB"(4) + blockSize uint32
//	数据块   每块：count uint32 + 条目序列 + crc32 uint32
//	索引     若干 (keyLen uint16 + key + rev uint64 + offset uint32)
//	文件尾   indexOffset uint32 + indexLen uint32 + entryCount uint64
//	         + minRev uint64 + maxRev uint64 + magic "TSTF"(4)
//
// 条目编码：keyLen uint16 + key + rev uint64 + op uint8 + valueLen uint32
// + value（墓碑 op=1，valueLen=0xFFFFFFFF）。
package sst

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"sync"
)

const (
	headerMagic = "TSTB"
	footerMagic = "TSTF"
	opPut       = 0
	opTombstone = 1
	noValue     = ^uint32(0)
)

// DefaultBlockSize 是数据块的默认目标大小（32KiB）。
const DefaultBlockSize = 32 * 1024

var crcTable = crc32.MakeTable(crc32.IEEE)

// ErrCorrupt 表示表文件结构性损坏。
var ErrCorrupt = errors.New("sst: corrupt table")

// Entry 是表中的一条记录。
type Entry struct {
	Key       string
	Rev       uint64
	Tombstone bool
	Value     []byte
}

func encodeEntry(dst []byte, e Entry) []byte {
	if len(e.Key) > 0xFFFF {
		panic("sst: key too long")
	}
	var l [2]byte
	binary.BigEndian.PutUint16(l[:], uint16(len(e.Key)))
	dst = append(dst, l[:]...)
	dst = append(dst, e.Key...)
	var r [8]byte
	binary.BigEndian.PutUint64(r[:], e.Rev)
	dst = append(dst, r[:]...)
	if e.Tombstone {
		dst = append(dst, opTombstone)
		var v [4]byte
		binary.BigEndian.PutUint32(v[:], noValue)
		dst = append(dst, v[:]...)
	} else {
		dst = append(dst, opPut)
		var v [4]byte
		binary.BigEndian.PutUint32(v[:], uint32(len(e.Value)))
		dst = append(dst, v[:]...)
		dst = append(dst, e.Value...)
	}
	return dst
}

func decodeEntry(buf []byte) (Entry, int, error) {
	if len(buf) < 2 {
		return Entry{}, 0, ErrCorrupt
	}
	kl := int(binary.BigEndian.Uint16(buf[:2]))
	pos := 2
	if len(buf) < pos+kl+8+1+4 {
		return Entry{}, 0, ErrCorrupt
	}
	e := Entry{Key: string(buf[pos : pos+kl])}
	pos += kl
	e.Rev = binary.BigEndian.Uint64(buf[pos : pos+8])
	pos += 8
	op := buf[pos]
	pos++
	vl := binary.BigEndian.Uint32(buf[pos : pos+4])
	pos += 4
	switch op {
	case opPut:
		if len(buf) < pos+int(vl) {
			return Entry{}, 0, ErrCorrupt
		}
		e.Value = append([]byte(nil), buf[pos:pos+int(vl)]...)
		pos += int(vl)
	case opTombstone:
		if vl != noValue {
			return Entry{}, 0, ErrCorrupt
		}
		e.Tombstone = true
	default:
		return Entry{}, 0, fmt.Errorf("%w: unknown entry op %d", ErrCorrupt, op)
	}
	return e, pos, nil
}

// Builder 顺序构建一张表。写入的条目必须按 (key, rev) 有序。
type Builder struct {
	f         *os.File
	blockSize int

	cur       bytes.Buffer
	curCount  uint32
	curFirstK string
	curFirstR uint64

	index   []byte
	entries uint64
	minRev  uint64
	maxRev  uint64
	pos     uint32
	started bool
	lastKey string
	lastRev uint64
}

// NewBuilder 在 path 上创建临时表文件（完成后需调用 Close 并由调用方改名）。
func NewBuilder(path string, blockSize int) (*Builder, error) {
	if blockSize <= 0 {
		blockSize = DefaultBlockSize
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return nil, err
	}
	hdr := make([]byte, 8)
	copy(hdr[:4], headerMagic)
	binary.BigEndian.PutUint32(hdr[4:], uint32(blockSize))
	if _, err := f.Write(hdr); err != nil {
		_ = f.Close()
		return nil, err
	}
	return &Builder{f: f, blockSize: blockSize, pos: 8, minRev: ^uint64(0)}, nil
}

// Add 追加一条目，条目必须按 (key, rev) 严格递增。
func (b *Builder) Add(e Entry) error {
	if b.started {
		if e.Key < b.lastKey || (e.Key == b.lastKey && e.Rev <= b.lastRev) {
			return errors.New("sst: builder requires strictly increasing (key, rev)")
		}
	} else {
		b.minRev = e.Rev
		b.started = true
	}
	b.lastKey, b.lastRev = e.Key, e.Rev
	if e.Rev < b.minRev {
		b.minRev = e.Rev
	}
	if e.Rev > b.maxRev {
		b.maxRev = e.Rev
	}
	b.entries++

	if b.curCount == 0 {
		b.curFirstK = e.Key
		b.curFirstR = e.Rev
		// 块体前 4 字节为条目数占位，flushBlock 时回填。
		b.cur.Write([]byte{0, 0, 0, 0})
	}
	b.cur.Write(encodeEntry(nil, e))
	b.curCount++

	if b.cur.Len() >= b.blockSize {
		if err := b.flushBlock(); err != nil {
			return err
		}
	}
	return nil
}

func (b *Builder) flushBlock() error {
	if b.curCount == 0 {
		return nil
	}
	block := b.cur.Bytes()
	binary.BigEndian.PutUint32(block[:4], b.curCount)
	crc := crc32.Checksum(block, crcTable)
	var tail [4]byte
	binary.BigEndian.PutUint32(tail[:], crc)

	offset := b.pos
	if _, err := b.f.Write(block); err != nil {
		return err
	}
	if _, err := b.f.Write(tail[:]); err != nil {
		return err
	}
	b.pos += uint32(len(block) + 4)

	var l [2]byte
	binary.BigEndian.PutUint16(l[:], uint16(len(b.curFirstK)))
	b.index = append(b.index, l[:]...)
	b.index = append(b.index, b.curFirstK...)
	var r [8]byte
	binary.BigEndian.PutUint64(r[:], b.curFirstR)
	b.index = append(b.index, r[:]...)
	var o [4]byte
	binary.BigEndian.PutUint32(o[:], offset)
	b.index = append(b.index, o[:]...)

	b.cur.Reset()
	b.curCount = 0
	return nil
}

// Stats 是表的元信息。
type Stats struct {
	EntryCount uint64
	MinRev     uint64
	MaxRev     uint64
}

// Close 落盘尾部并关闭文件，返回表元信息。
func (b *Builder) Close() (Stats, error) {
	if err := b.flushBlock(); err != nil {
		_ = b.f.Close()
		return Stats{}, err
	}
	indexOffset := b.pos
	if _, err := b.f.Write(b.index); err != nil {
		_ = b.f.Close()
		return Stats{}, err
	}
	footer := make([]byte, 8*4+4)
	binary.BigEndian.PutUint32(footer[0:4], indexOffset)
	binary.BigEndian.PutUint32(footer[4:8], uint32(len(b.index)))
	binary.BigEndian.PutUint64(footer[8:16], b.entries)
	binary.BigEndian.PutUint64(footer[16:24], b.minRev)
	binary.BigEndian.PutUint64(footer[24:32], b.maxRev)
	copy(footer[32:36], footerMagic)
	if _, err := b.f.Write(footer); err != nil {
		_ = b.f.Close()
		return Stats{}, err
	}
	if err := b.f.Sync(); err != nil {
		_ = b.f.Close()
		return Stats{}, err
	}
	if err := b.f.Close(); err != nil {
		return Stats{}, err
	}
	return Stats{EntryCount: b.entries, MinRev: b.minRev, MaxRev: b.maxRev}, nil
}

// blockCache 是按字节容量受限的 LRU 缓存。
type blockCache struct {
	mu       sync.Mutex
	ll       *listNode
	table    map[cacheKey]*listNode
	bytes    int
	capBytes int
}

type cacheKey struct {
	fileID uint64
	offset uint32
}

type listNode struct {
	key        cacheKey
	block      []Entry
	prev, next *listNode
}

func newBlockCache(capBytes int) *blockCache {
	if capBytes <= 0 {
		capBytes = 32 * 1024 * 1024
	}
	return &blockCache{capBytes: capBytes, table: make(map[cacheKey]*listNode)}
}

func (c *blockCache) get(k cacheKey) ([]Entry, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	n, ok := c.table[k]
	if !ok {
		return nil, false
	}
	c.moveFront(n)
	return n.block, true
}

func (c *blockCache) put(k cacheKey, block []Entry) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if n, ok := c.table[k]; ok {
		c.bytes -= entrySliceSize(n.block)
		n.block = block
		c.bytes += entrySliceSize(block)
		c.moveFront(n)
	} else {
		n := &listNode{key: k, block: block}
		c.table[k] = n
		c.pushFront(n)
		c.bytes += entrySliceSize(block)
	}
	for c.bytes > c.capBytes && c.ll != nil && c.ll.prev != nil {
		c.evictOldest()
	}
}

func entrySliceSize(b []Entry) int {
	n := 0
	for _, e := range b {
		n += len(e.Key) + len(e.Value) + 40
	}
	return n
}

func (c *blockCache) pushFront(n *listNode) {
	if c.ll == nil {
		n.prev = n
		n.next = n
		c.ll = n
		return
	}
	head := c.ll
	tail := head.prev
	n.next = head
	n.prev = tail
	head.prev = n
	tail.next = n
	c.ll = n
}

func (c *blockCache) moveFront(n *listNode) {
	if c.ll == n {
		return
	}
	n.prev.next = n.next
	n.next.prev = n.prev
	c.pushFront(n)
}

func (c *blockCache) evictOldest() {
	tail := c.ll.prev
	if tail == c.ll {
		c.ll = nil
	} else {
		tail.prev.next = c.ll
		c.ll.prev = tail.prev
	}
	delete(c.table, tail.key)
	c.bytes -= entrySliceSize(tail.block)
}

// Cache 暴露块缓存给同库上层使用。
type Cache = blockCache

// NewCache 创建受限块缓存（capBytes<=0 时使用默认 32MiB）。
func NewCache(capBytes int) *Cache { return newBlockCache(capBytes) }

// Reader 只读打开一张表，块通过共享 Cache 按需加载。
type Reader struct {
	FileID      uint64
	indexOffset uint32
	indexLen    uint32
	index       []indexEntry
	entryCount  uint64
	minRev      uint64
	maxRev      uint64
	cache       *blockCache
	f           *os.File
}

type indexEntry struct {
	key      string
	rev      uint64
	offset   uint32
	endBlock uint32 // 下一块起点（末块为索引起点），即本块数据的结束偏移
}

// OpenReader 打开表并读取页脚与稀疏索引（索引通常很小，常驻内存）。
func OpenReader(fileID uint64, path string, cache *blockCache) (*Reader, error) {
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
	if size < 8+36 {
		_ = f.Close()
		return nil, fmt.Errorf("%w: file too short", ErrCorrupt)
	}
	footer := make([]byte, 36)
	if _, err := f.ReadAt(footer, size-36); err != nil {
		_ = f.Close()
		return nil, err
	}
	if string(footer[32:36]) != footerMagic {
		_ = f.Close()
		return nil, fmt.Errorf("%w: bad footer magic", ErrCorrupt)
	}
	r := &Reader{
		FileID:      fileID,
		f:           f,
		cache:       cache,
		indexOffset: binary.BigEndian.Uint32(footer[0:4]),
		indexLen:    binary.BigEndian.Uint32(footer[4:8]),
		entryCount:  binary.BigEndian.Uint64(footer[8:16]),
		minRev:      binary.BigEndian.Uint64(footer[16:24]),
		maxRev:      binary.BigEndian.Uint64(footer[24:32]),
	}
	hdr := make([]byte, 8)
	if _, err := f.ReadAt(hdr, 0); err != nil {
		_ = f.Close()
		return nil, err
	}
	if string(hdr[:4]) != headerMagic {
		_ = f.Close()
		return nil, fmt.Errorf("%w: bad header magic", ErrCorrupt)
	}

	idxBuf := make([]byte, r.indexLen)
	if _, err := f.ReadAt(idxBuf, int64(r.indexOffset)); err != nil {
		_ = f.Close()
		return nil, err
	}
	pos := 0
	for pos < len(idxBuf) {
		if len(idxBuf)-pos < 2 {
			_ = f.Close()
			return nil, fmt.Errorf("%w: short index", ErrCorrupt)
		}
		kl := int(binary.BigEndian.Uint16(idxBuf[pos : pos+2]))
		pos += 2
		if len(idxBuf)-pos < kl+8+4 {
			_ = f.Close()
			return nil, fmt.Errorf("%w: short index entry", ErrCorrupt)
		}
		ie := indexEntry{key: string(idxBuf[pos : pos+kl])}
		pos += kl
		ie.rev = binary.BigEndian.Uint64(idxBuf[pos : pos+8])
		pos += 8
		ie.offset = binary.BigEndian.Uint32(idxBuf[pos : pos+4])
		pos += 4
		r.index = append(r.index, ie)
	}
	// 每块的结束偏移即下一块起点；最后一块到索引起点为止。
	for i := range r.index {
		if i+1 < len(r.index) {
			r.index[i].endBlock = r.index[i+1].offset
		} else {
			r.index[i].endBlock = r.indexOffset
		}
	}
	return r, nil
}

// Stats 返回表统计。
func (r *Reader) Stats() Stats {
	return Stats{EntryCount: r.entryCount, MinRev: r.minRev, MaxRev: r.maxRev}
}

// MinRev / MaxRev 暴露表覆盖的修订区间。
func (r *Reader) MinRev() uint64 { return r.minRev }
func (r *Reader) MaxRev() uint64 { return r.maxRev }

// Close 关闭底层文件。
func (r *Reader) Close() error { return r.f.Close() }

// loadBlock 读取并校验第 ix 个数据块（带缓存）。
func (r *Reader) loadBlockAt(ix int) ([]Entry, error) {
	ie := r.index[ix]
	k := cacheKey{fileID: r.FileID, offset: ie.offset}
	if blk, ok := r.cache.get(k); ok {
		return blk, nil
	}
	// 块长度由索引中的下一块起点权威确定，末尾块到索引起点。
	raw := make([]byte, ie.endBlock-ie.offset)
	if _, err := r.f.ReadAt(raw, int64(ie.offset)); err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	if len(raw) < 8 {
		return nil, fmt.Errorf("%w: short block", ErrCorrupt)
	}
	wantCRC := binary.BigEndian.Uint32(raw[len(raw)-4:])
	body := raw[:len(raw)-4]
	if crc32.Checksum(body, crcTable) != wantCRC {
		return nil, fmt.Errorf("%w: block crc mismatch", ErrCorrupt)
	}
	count := binary.BigEndian.Uint32(body[:4])
	entries := make([]Entry, 0, count)
	pos := 4
	for i := uint32(0); i < count; i++ {
		e, n, err := decodeEntry(body[pos:])
		if err != nil {
			return nil, err
		}
		entries = append(entries, e)
		pos += n
	}
	if pos != len(body) {
		return nil, fmt.Errorf("%w: block length mismatch", ErrCorrupt)
	}
	r.cache.put(k, entries)
	return entries, nil
}

// findBlockIx 返回查找 (key, rev) 时应首先检查的块下标
// （最后一个首键 ≤ 目标）；空表返回 -1。
func (r *Reader) findBlockIx(key string, rev uint64) int {
	lo, hi := 0, len(r.index)
	for lo < hi {
		mid := (lo + hi) / 2
		ie := r.index[mid]
		if ie.key < key || (ie.key == key && ie.rev <= rev) {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if lo == 0 {
		return 0
	}
	return lo - 1
}

// Lookup 返回表中 key 在不晚于 atRev 的最新条目；不存在返回 nil。
func (r *Reader) Lookup(key string, atRev uint64) (*Entry, error) {
	if r.minRev > atRev {
		return nil, nil
	}
	ix := r.findBlockIx(key, atRev)
	if ix < 0 {
		return nil, nil
	}
	block, err := r.loadBlockAt(ix)
	if err != nil {
		return nil, err
	}
	var hit *Entry
	for i := range block {
		e := &block[i]
		if e.Key > key {
			break
		}
		if e.Key == key && e.Rev <= atRev {
			hit = &block[i]
		}
	}
	if hit == nil {
		return nil, nil
	}
	cp := *hit
	return &cp, nil
}

// Iterator 按 (key, rev) 顺序遍历整张表。遍历过程只缓存当前块。
type Iterator struct {
	r       *Reader
	blockIx int
	within  int
	block   []Entry
	err     error
	primed  bool
	done    bool
}

// NewIterator 创建全表迭代器。
func (r *Reader) NewIterator() (*Iterator, error) {
	it := &Iterator{r: r}
	if len(r.index) == 0 {
		it.done = true
		return it, nil
	}
	blk, err := r.loadBlockAt(0)
	if err != nil {
		return nil, err
	}
	it.block = blk
	return it, nil
}

// Next 推进到下一条目，返回 false 表示结束。
func (it *Iterator) Next() bool {
	if it.err != nil || it.done {
		return false
	}
	if !it.primed {
		// 首次调用定位到第一个条目（块在 NewIterator 时已加载）。
		it.primed = true
		if len(it.block) > 0 {
			return true
		}
	}
	it.within++
	if it.within < len(it.block) {
		return true
	}
	it.blockIx++
	it.within = 0
	if it.blockIx >= len(it.r.index) {
		it.done = true
		return false
	}
	blk, err := it.r.loadBlockAt(it.blockIx)
	if err != nil {
		it.err = err
		return false
	}
	it.block = blk
	return len(blk) > 0
}

// Entry 返回当前条目（拷贝）。
func (it *Iterator) Entry() Entry {
	e := it.block[it.within]
	return e
}

// Err 返回遍历中遇到的错误。
func (it *Iterator) Err() error { return it.err }
