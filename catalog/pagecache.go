package catalog

import (
	"container/list"
	"errors"
	"fmt"
	"io"
	"os"
	"sync"
)

// pageSource abstracts where page bytes come from: a durable file in
// production, an in-memory byte slice in tests.
type pageSource interface {
	ReadAt(p []byte, off int64) (int, error)
}

// pageCache is a byte-bounded LRU over raw page images. Pages are immutable
// once published, so caching a page id is always safe even while new versions
// are being written concurrently.
//
// The budget counts raw page bytes only. Entries are decoded on demand and
// never cached in expanded form, which is what keeps resident memory flat
// while paging across millions of records.
type pageCache struct {
	mu      sync.Mutex
	budget  int64
	used    int64
	entries map[uint64]*list.Element
	lru     *list.List
}

type cacheEntry struct {
	ck  uint64
	raw []byte
}

func newPageCache(budget int64) *pageCache {
	if budget <= 0 {
		budget = 8 << 20
	}
	return &pageCache{
		budget:  budget,
		entries: make(map[uint64]*list.Element),
		lru:     list.New(),
	}
}

func (c *pageCache) get(gen, id uint64, src pageSource) ([]byte, error) {
	ck := cacheKey(gen, id)
	c.mu.Lock()
	if el, ok := c.entries[ck]; ok {
		c.lru.MoveToBack(el)
		raw := el.Value.(*cacheEntry).raw
		c.mu.Unlock()
		return raw, nil
	}
	c.mu.Unlock()

	raw := make([]byte, PageSize)
	if _, err := src.ReadAt(raw, int64(id)*PageSize); err != nil {
		if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
			return nil, fmt.Errorf("%w: page %d lies beyond the file", ErrCorruptPage, id)
		}
		return nil, err
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.entries[ck]; ok {
		c.lru.MoveToBack(el)
		return el.Value.(*cacheEntry).raw, nil
	}
	el := c.lru.PushBack(&cacheEntry{ck: ck, raw: raw})
	c.entries[ck] = el
	c.used += PageSize
	c.shrinkLocked()
	return raw, nil
}

// put installs freshly written page bytes so a follow-up read need not hit the
// disk again.
func (c *pageCache) shrinkLocked() {
	for c.used > c.budget {
		front := c.lru.Front()
		if front == nil {
			return
		}
		old := front.Value.(*cacheEntry)
		c.lru.Remove(front)
		delete(c.entries, old.ck)
		c.used -= PageSize
	}
}

func (c *pageCache) residentBytes() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.used
}

// pageCache is keyed by (file generation, page id) so a compacted file can
// never serve a stale image for a reused id.
// cacheKey packs generation and page id. Page ids are bounded well below 2^40
// (a million records need a few thousand pages), so the split is collision
// free for realistic stores and remains injective for any id below 2^40.
func cacheKey(gen, id uint64) uint64 { return gen<<40 | (id & ((1 << 40) - 1)) }

func fileSize(f *os.File) (int64, error) {
	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	return st.Size(), nil
}

// dropGeneration releases every cached page of a generation file that has just
// been deleted, so memory does not track the number of retired generations.
func (c *pageCache) dropGeneration(gen uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	lo := gen << 40
	hi := (gen + 1) << 40
	for ck, el := range c.entries {
		if ck >= lo && ck < hi {
			c.lru.Remove(el)
			delete(c.entries, ck)
			c.used -= PageSize
		}
	}
}
