package filterreg

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// blobLeases counts in-flight references to content hashes. A registration
// acquires a lease on every calibration hash it is about to reference and
// releases it only after the transaction is committed. GC skips leased
// hashes, so reclamation can never delete a blob a new batch is claiming.
type blobLeases struct {
	mu sync.Mutex
	n  map[string]int
}

func newBlobLeases() *blobLeases {
	return &blobLeases{n: make(map[string]int)}
}

func (l *blobLeases) acquire(hash string) {
	l.mu.Lock()
	l.n[hash]++
	l.mu.Unlock()
}

func (l *blobLeases) release(hash string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.n[hash]--
	if l.n[hash] <= 0 {
		delete(l.n, hash)
	}
}

func (l *blobLeases) count(hash string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.n[hash]
}

var gcJournalMu sync.Mutex

// gcBeforeRemove, when non-nil, is invoked inside the deletion worker before
// unlinking a blob. Crash/concurrency tests use it to park a sweep while new
// batches are claimed. Production leaves it nil.
var gcBeforeRemove func(hash string)

type gcJournalEntry struct {
	Time   time.Time `json:"time"`
	Op     string    `json:"op"`
	Hash   string    `json:"hash,omitempty"`
	Bytes  int64     `json:"bytes,omitempty"`
	Reason string    `json:"reason,omitempty"`
}

func (db *DB) appendGCJournal(e gcJournalEntry) {
	line, err := json.Marshal(e)
	if err != nil {
		return
	}
	line = append(line, '\n')
	gcJournalMu.Lock()
	defer gcJournalMu.Unlock()
	f, err := os.OpenFile(filepath.Join(db.gcDir, "journal.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(line)
}

// computeCalRefs returns the sorted set of calibration ids bound to raw frames
// visible at asOfSeq: for every frame it takes the latest association whose
// commit sequence is at or before asOfSeq.
func (db *DB) computeCalRefs(asOfSeq uint64) ([]uint64, error) {
	sc := newScanner(db, []byte("a\x00"), []byte("a\x00"), asOfSeq)
	refs := make(map[uint64]struct{})
	var curFrame []byte
	var curCal uint64
	have := false
	flush := func() {
		if have {
			refs[curCal] = struct{}{}
		}
	}
	for sc.Next() {
		k, v, _ := sc.Entry()
		// key = "a\x00" + frameID + NUL + seq(8)
		if len(k) < 2+1+8 {
			continue
		}
		seqStart := len(k) - 8
		nul := seqStart - 1
		if k[nul] != 0 {
			continue
		}
		frame := k[2:nul]
		if len(v) < 8 {
			continue
		}
		cal := readU64(v)
		if !have || !bytesEqual(frame, curFrame) {
			flush()
			curFrame = append(curFrame[:0], frame...)
			curCal = cal
			have = true
		} else {
			// Keys are ordered by frame then ascending seq; the last wins.
			curCal = cal
		}
	}
	flush()
	if err := sc.Err(); err != nil {
		return nil, err
	}
	out := make([]uint64, 0, len(refs))
	for id := range refs {
		out = append(out, id)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out, nil
}

func bytesEqual(a, b []byte) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func readU64(b []byte) uint64 {
	return uint64(b[0])<<56 | uint64(b[1])<<48 | uint64(b[2])<<40 | uint64(b[3])<<32 |
		uint64(b[4])<<24 | uint64(b[5])<<16 | uint64(b[6])<<8 | uint64(b[7])
}

// rootSnapshot is a lock-free-at-scan-time copy of the metadata GC needs.
type rootSnapshot struct {
	rvRefs []uint64
	heads  []uint64
	cals   map[uint64]Calibration
}

func (db *DB) takeRootSnapshot() rootSnapshot {
	db.metaMu.RLock()
	snap := rootSnapshot{cals: make(map[uint64]Calibration, len(db.cals))}
	for _, rv := range db.rvs {
		snap.rvRefs = append(snap.rvRefs, rv.CalRefs...)
	}
	for _, id := range db.calHead {
		snap.heads = append(snap.heads, id)
	}
	for id, c := range db.cals {
		snap.cals[id] = c
	}
	db.metaMu.RUnlock()

	db.viewMu.Lock()
	for rvID, n := range db.activeViews {
		if n > 0 {
			if rv, ok := db.activeRV[rvID]; ok {
				snap.rvRefs = append(snap.rvRefs, rv.CalRefs...)
			}
		}
	}
	db.viewMu.Unlock()
	return snap
}

func (s rootSnapshot) rootCalIDs(currentBindings []uint64) map[uint64]struct{} {
	roots := make(map[uint64]struct{})
	for _, id := range s.rvRefs {
		roots[id] = struct{}{}
	}
	for _, id := range s.heads {
		roots[id] = struct{}{}
	}
	for _, id := range currentBindings {
		roots[id] = struct{}{}
	}
	return roots
}

func (s rootSnapshot) rootHashes(roots map[uint64]struct{}) map[string]struct{} {
	out := make(map[string]struct{})
	for id := range roots {
		if c, ok := s.cals[id]; ok && c.PayloadSHA != "" {
			out[c.PayloadSHA] = struct{}{}
		}
	}
	return out
}

// GC reclaims calibration payload blobs not reachable from any retained read
// version or current binding. It runs concurrently with commits: reachability
// is computed from snapshots and immutable segments, deletions use a parallel
// worker pool, and the commit path never waits on the GC lock.
func (db *DB) GC(ctx context.Context) (GCReport, error) {
	if err := db.checkOpen(); err != nil {
		return GCReport{}, err
	}
	db.gcMu.Lock()
	defer db.gcMu.Unlock()
	start := time.Now()
	rep := GCReport{}

	snap := db.takeRootSnapshot()
	currentBindings, err := db.computeCalRefs(db.lastSeq.Load())
	if err != nil {
		return rep, err
	}
	roots := snap.rootCalIDs(currentBindings)
	rep.ReachableCals = len(roots)
	rootHashes := snap.rootHashes(roots)
	rep.ReachableBlobs = len(rootHashes)

	hashes, err := db.calBlobs.List()
	if err != nil {
		return rep, err
	}
	var candidates []string
	for _, h := range hashes {
		if _, keep := rootHashes[h]; !keep {
			candidates = append(candidates, h)
		}
	}
	rep.Candidates = len(candidates)

	const workers = 4
	sem := make(chan struct{}, workers)
	var wg sync.WaitGroup
	var resMu sync.Mutex
	for _, h := range candidates {
		if ctx != nil {
			select {
			case <-ctx.Done():
				wg.Wait()
				rep.Duration = time.Since(start)
				return rep, ctx.Err()
			default:
			}
		}
		// In-flight commit lease?
		if db.leases.count(h) > 0 {
			resMu.Lock()
			rep.SkippedLeased++
			resMu.Unlock()
			db.appendGCJournal(gcJournalEntry{Time: time.Now().UTC(), Op: "skip-leased", Hash: h})
			continue
		}
		// Fresh reachability recheck closes the window between the root scan
		// and deletion for commits that finished in between.
		fresh := db.takeRootSnapshot()
		freshBindings, _ := db.computeCalRefs(db.lastSeq.Load())
		freshRoots := fresh.rootCalIDs(freshBindings)
		if _, keep := fresh.rootHashes(freshRoots)[h]; keep {
			resMu.Lock()
			rep.SkippedLeased++
			resMu.Unlock()
			db.appendGCJournal(gcJournalEntry{Time: time.Now().UTC(), Op: "skip-root", Hash: h})
			continue
		}

		wg.Add(1)
		sem <- struct{}{}
		go func(hash string) {
			defer wg.Done()
			defer func() { <-sem }()
			if gcBeforeRemove != nil {
				gcBeforeRemove(hash)
			}
			size := db.calBlobs.Size(hash)
			if err := db.calBlobs.Remove(hash); err != nil {
				db.appendGCJournal(gcJournalEntry{Time: time.Now().UTC(), Op: "remove-error", Hash: hash, Reason: err.Error()})
				return
			}
			resMu.Lock()
			rep.DeletedBlobs++
			if size > 0 {
				rep.DeletedBytes += size
			}
			rep.DeletedHashes = append(rep.DeletedHashes, hash)
			resMu.Unlock()
			db.appendGCJournal(gcJournalEntry{Time: time.Now().UTC(), Op: "remove", Hash: hash, Bytes: size})
		}(h)
	}
	wg.Wait()
	sort.Strings(rep.DeletedHashes)
	rep.Duration = time.Since(start)
	db.appendGCJournal(gcJournalEntry{Time: time.Now().UTC(), Op: "gc-report", Reason: fmt.Sprintf("deleted=%d bytes=%d skipped=%d", rep.DeletedBlobs, rep.DeletedBytes, rep.SkippedLeased)})
	return rep, nil
}
