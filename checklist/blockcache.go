package checklist

import (
	"container/list"
	"sync"
)

// blockCache is a bounded LRU cache of decoded segment block payloads. The
// cache owns the only long-lived in-memory copy of hot blocks; its byte budget
// is the main bound on library resident memory.
type blockCache struct {
	mu     sync.Mutex
	budget int64
	used   int64
	ll     *list.List // front = most recently used
	items  map[cacheKey]*list.Element
}

type cacheKey struct {
	seg uint64
	off int64
}

type cacheEntry struct {
	key     cacheKey
	payload []byte
	bytes   int64
}

func newBlockCache(budget int64) *blockCache {
	if budget <= 0 {
		budget = 48 << 20
	}
	return &blockCache{
		budget: budget,
		ll:     list.New(),
		items:  make(map[cacheKey]*list.Element),
	}
}

// get returns a cached block payload or loads it via load. The returned slice
// must be treated as read-only.
func (c *blockCache) get(key cacheKey, load func() ([]byte, error)) ([]byte, error) {
	c.mu.Lock()
	if el, ok := c.items[key]; ok {
		c.ll.MoveToFront(el)
		e := el.Value.(*cacheEntry)
		c.mu.Unlock()
		return e.payload, nil
	}
	c.mu.Unlock()

	payload, err := load()
	if err != nil {
		return nil, err
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if el, ok := c.items[key]; ok { // raced with another loader
		c.ll.MoveToFront(el)
		return el.Value.(*cacheEntry).payload, nil
	}
	e := &cacheEntry{key: key, payload: payload, bytes: int64(len(payload))}
	el := c.ll.PushFront(e)
	c.items[key] = el
	c.used += e.bytes
	for c.used > c.budget && c.ll.Back() != nil {
		victim := c.ll.Back().Value.(*cacheEntry)
		c.ll.Remove(c.ll.Back())
		delete(c.items, victim.key)
		c.used -= victim.bytes
	}
	return payload, nil
}

func (c *blockCache) residentBytes() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.used
}

func (c *blockCache) dropGeneration(segID uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, el := range c.items {
		if k.seg == segID {
			c.ll.Remove(el)
			c.used -= el.Value.(*cacheEntry).bytes
			delete(c.items, k)
		}
	}
}

func (c *blockCache) clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.ll.Init()
	c.items = make(map[cacheKey]*list.Element)
	c.used = 0
}
