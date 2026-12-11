package lamp

import "sync"

// Provenance records every observation of a business item. The scanner calls
// Observe for each syntactically identifiable row, including rows that were
// rejected or cut off; observers therefore make a truncated upload and a
// complete retransmission both discoverable.
//
// Observe returns the decision the importer must apply: a complete
// observation confirms an item only if the key has never been confirmed
// before. Whether the observation itself is stored is up to the
// implementation, but a correct one stores it.
type Provenance interface {
	Observe(key string, obs Observation) Decision
	Lookup(key string) []Observation
}

// Decision is the outcome of Observe.
type Decision struct {
	// Confirmed is true when this observation is the one that establishes the
	// business item. It is never true for an incomplete observation, and never
	// true twice for the same key.
	Confirmed bool
	// Duplicate is true when a confirmation for the key already existed.
	Duplicate bool
	// Prior is the number of observations already stored for the key before
	// this one, including rejected ones.
	Prior int
}

// MemoryStore is the default in-memory provenance index. It is safe for
// concurrent use by several batches, which is what an import window with
// uploads from several sources needs.
//
// MemoryStore is caller-retained result data: its size grows with the number
// of distinct business keys, not with input size. An importer that must stay
// inside a fixed memory budget while holding millions of unique keys can
// supply a disk-backed Provenance instead.
type MemoryStore struct {
	mu   sync.Mutex
	byID map[string][]Observation
}

// NewMemoryStore returns an empty in-memory index.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{byID: make(map[string][]Observation)}
}

// Observe implements Provenance.
func (s *MemoryStore) Observe(key string, obs Observation) Decision {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.byID == nil {
		s.byID = make(map[string][]Observation)
	}
	prior := s.byID[key]
	d := Decision{Prior: len(prior)}
	confirmed := false
	for _, o := range prior {
		if o.Confirmed {
			confirmed = true
			break
		}
	}
	if obs.Complete && !confirmed {
		obs.Confirmed = true
		d.Confirmed = true
	} else if obs.Complete {
		d.Duplicate = true
	}
	s.byID[key] = append(prior, obs)
	return d
}

// Lookup returns every observation of key in arrival order. The returned
// slice is a copy; mutating it does not affect the store.
func (s *MemoryStore) Lookup(key string) []Observation {
	s.mu.Lock()
	defer s.mu.Unlock()
	obs := s.byID[key]
	if len(obs) == 0 {
		return nil
	}
	out := make([]Observation, len(obs))
	copy(out, obs)
	return out
}

// Keys returns every business key in the store.
func (s *MemoryStore) Keys() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]string, 0, len(s.byID))
	for k := range s.byID {
		out = append(out, k)
	}
	return out
}

// Len returns the number of distinct business keys.
func (s *MemoryStore) Len() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.byID)
}
