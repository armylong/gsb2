package rigging

import (
	"fmt"
	"sort"
	"sync"
)

// Snapshot is a consistent read view of the store as of one commit
// sequence — the "上一班的查阅版本". Everything read through it reflects
// exactly the commits with seq <= the snapshot's seq, no matter what the
// current shift has booked, cancelled or cleaned up since. A snapshot stays
// readable until Close; version GC in Cleanup preserves everything an open
// snapshot can still resolve.
type Snapshot struct {
	store *Store
	seq   uint64
	once  sync.Once
}

// Snapshot captures the store's current commit sequence and returns a
// stable read view of it.
func (s *Store) Snapshot() *Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	sn := &Snapshot{store: s, seq: s.seq}
	s.snaps[sn] = struct{}{}
	if s.seq < s.minSnap {
		s.minSnap = s.seq
	}
	if s.seq > s.maxSnap {
		s.maxSnap = s.seq
	}
	return sn
}

// Seq returns the commit sequence this snapshot reads at.
func (sn *Snapshot) Seq() uint64 { return sn.seq }

// Close releases the snapshot. It is idempotent.
func (sn *Snapshot) Close() {
	sn.once.Do(func() {
		s := sn.store
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.snaps, sn)
		s.minSnap = ^uint64(0)
		s.maxSnap = 0
		for other := range s.snaps {
			if other.seq < s.minSnap {
				s.minSnap = other.seq
			}
			if other.seq > s.maxSnap {
				s.maxSnap = other.seq
			}
		}
	})
}

// Query returns the receipt for reqID as of the snapshot's sequence: a
// request cancelled after the snapshot was taken still shows its confirmed
// receipt here. Returns nil if the request did not exist yet at seq.
func (sn *Snapshot) Query(reqID string) (*Receipt, error) {
	s := sn.store
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.closed {
		return nil, ErrClosed
	}
	return s.lookupReceiptLocked(reqID, sn.seq)
}

// ListBookings returns up to limit live bookings in zone (all zones if
// zone == ""), ordered by (zone, point, start), starting strictly after
// cursor ("" begins from the first). The returned next cursor is empty when
// the page is the last one. Pages are computed entirely from the snapshot's
// version, so paging to the very last page never mixes in bookings from a
// later shift.
func (sn *Snapshot) ListBookings(zone string, cursor string, limit int) (bookings []Booking, next string, err error) {
	if limit <= 0 {
		limit = 64
	}
	s := sn.store
	s.mu.RLock()
	defer s.mu.RUnlock()
	if s.closed {
		return nil, "", ErrClosed
	}
	var all []Booking
	for key, vers := range s.live {
		z, point := splitKey(key)
		if zone != "" && z != zone {
			continue
		}
		for _, b := range vers {
			if b.addedSeq > sn.seq {
				continue
			}
			if b.removedSeq != 0 && b.removedSeq <= sn.seq {
				continue
			}
			all = append(all, Booking{
				Zone:  z,
				Point: point,
				Start: b.start,
				End:   b.end,
				ReqID: b.reqID,
				Seq:   b.addedSeq,
			})
		}
	}
	sort.Slice(all, func(i, j int) bool {
		return bookingSortKey(all[i]) < bookingSortKey(all[j])
	})
	for _, b := range all {
		k := bookingSortKey(b)
		if cursor != "" && k <= cursor {
			continue
		}
		if len(bookings) == limit {
			// More entries remain: the next page resumes after the last
			// booking of this page.
			next = bookingSortKey(bookings[len(bookings)-1])
			break
		}
		bookings = append(bookings, b)
	}
	return bookings, next, nil
}

func bookingSortKey(b Booking) string {
	// Fixed-width start keeps lexicographic order == chronological order
	// (times are unix seconds, always non-negative).
	return b.Zone + "\x00" + b.Point + "\x00" + fmt.Sprintf("%020d", b.Start)
}

func splitKey(key string) (zone, point string) {
	for i := 0; i < len(key); i++ {
		if key[i] == 0 {
			return key[:i], key[i+1:]
		}
	}
	return key, ""
}
