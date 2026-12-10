package streamyaml

import (
	"strings"
	"sync"
)

// Update is one completed key/value extraction with its full path.
type Update struct {
	// Path is the full logical path of the value.
	Path Path
	// PathStrings is the human-readable path, e.g. ["services", "api", "[0]"].
	PathStrings []string
	// Key is the final mapping key (empty for sequence index values).
	Key string
	// Value is the complete decoded scalar value (block scalars are
	// assembled here).
	Value string
	// Style is the scalar style.
	Style Style
	// Line is the start line of the value.
	Line int
}

// PathStrings renders a path as a string slice, keeping sequence indices as
// "[i]" elements.
func PathStrings(p Path) []string {
	out := make([]string, 0, len(p))
	for _, s := range p {
		if s.IsIndex {
			out = append(out, "["+itoa(s.Index)+"]")
		} else {
			out = append(out, s.Key)
		}
	}
	return out
}

// KVStore is a Handler that maintains the latest value for every full path
// and optionally invokes OnUpdate as each value completes. It is safe for
// concurrent use.
//
// Block scalars are assembled in full by the store; consumers that need
// bounded memory for very large blocks should implement Handler directly
// and consume BlockChunk events.
type KVStore struct {
	mu       sync.Mutex
	onUpdate func(Update)
	values   map[string]string
	updates  []Update
	blocks   map[string]*blockAcc
}

type blockAcc struct {
	path  Path
	style Style
	line  int
	buf   strings.Builder
}

// NewKVStore creates a KVStore. If onUpdate is non-nil it is called once per
// completed scalar value (including block scalars at BlockEnd).
func NewKVStore(onUpdate func(Update)) *KVStore {
	return &KVStore{
		onUpdate: onUpdate,
		values:   make(map[string]string),
		blocks:   make(map[string]*blockAcc),
	}
}

// Handle implements Handler.
func (k *KVStore) Handle(e Event) {
	var fire *Update

	k.mu.Lock()
	switch e.Kind {
	case Value:
		u := k.buildUpdate(e.Path, e.Value, e.Style, e.Line)
		key := e.Path.Encode()
		k.values[key] = u.Value
		k.updates = append(k.updates, u)
		fire = &u
	case BlockStart:
		k.blocks[e.Path.Encode()] = &blockAcc{path: e.Path.Clone(), style: e.Style, line: e.Line}
	case BlockChunk:
		if b := k.blocks[e.Path.Encode()]; b != nil {
			b.buf.WriteString(e.Value)
		}
	case BlockEnd:
		key := e.Path.Encode()
		if b := k.blocks[key]; b != nil {
			val := b.buf.String()
			u := k.buildUpdate(b.path, val, b.style, b.line)
			k.values[key] = val
			k.updates = append(k.updates, u)
			delete(k.blocks, key)
			fire = &u
		}
	}
	cb := k.onUpdate
	k.mu.Unlock()

	if fire != nil && cb != nil {
		cb(*fire)
	}
}

func (k *KVStore) buildUpdate(p Path, value string, style Style, line int) Update {
	u := Update{
		Path:        p.Clone(),
		PathStrings: PathStrings(p),
		Value:       value,
		Style:       style,
		Line:        line,
	}
	if n := len(p); n > 0 && !p[n-1].IsIndex {
		u.Key = p[n-1].Key
	}
	return u
}

// Get returns the latest value stored for a path made of mapping keys.
// Sequence-indexed paths should use GetPath.
func (k *KVStore) Get(keys ...string) (string, bool) {
	p := make(Path, len(keys))
	for i, key := range keys {
		p[i] = KeySeg(key)
	}
	return k.GetPath(p)
}

// GetPath returns the latest value for an arbitrary Path.
func (k *KVStore) GetPath(p Path) (string, bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	v, ok := k.values[p.Encode()]
	return v, ok
}

// Snapshot returns a copy of the path-encode -> value map.
func (k *KVStore) Snapshot() map[string]string {
	k.mu.Lock()
	defer k.mu.Unlock()
	out := make(map[string]string, len(k.values))
	for k2, v := range k.values {
		out[k2] = v
	}
	return out
}

// Updates returns a copy of all completed updates in emission order.
func (k *KVStore) Updates() []Update {
	k.mu.Lock()
	defer k.mu.Unlock()
	out := make([]Update, len(k.updates))
	copy(out, k.updates)
	return out
}
