package filterreg

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"

	"filterreg/internal/frame"
)

// kvOp is one key/value operation inside a transaction.
type kvOp struct {
	Key   []byte
	Value []byte
}

// walFile is the append-only write-ahead log private to one DB handle. Each
// committed transaction is a run of TypeOp frames followed by a TypeCommit
// frame carrying the canonical digest. The log is checkpointed (truncated)
// once every transaction's indexed segment is durable; small logs are kept so
// that forensic replay and fault injection work.
type walFile struct {
	mu   sync.Mutex
	path string
	f    *os.File
	bw   *bufio.Writer
	size int64
}

func newWAL(dir string) (*walFile, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	var randBytes [8]byte
	if _, err := rand.Read(randBytes[:]); err != nil {
		return nil, err
	}
	name := "w-" + strconv.Itoa(os.Getpid()) + "-" + hex.EncodeToString(randBytes[:]) + ".log"
	path := filepath.Join(dir, name)
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	fi, err := f.Stat()
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	return &walFile{
		path: path,
		f:    f,
		bw:   bufio.NewWriterSize(f, 1<<20),
		size: fi.Size(),
	}, nil
}

func newTxID(seq uint64) string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return strconv.FormatUint(seq, 10) + "-" + hex.EncodeToString(b[:])
}

// appendTxn writes all operation frames and the commit frame, then flushes and
// fsyncs. The returned digest is the canonical hash of the ordered ops.
func (w *walFile) appendTxn(seq uint64, txID string, ops []kvOp) ([32]byte, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	digest := txnDigestBytes(ops)
	for i, op := range ops {
		payload := frame.EncodeOpPayload(op.Key, op.Value)
		raw, err := frame.Encode(frame.Frame{
			Type:    frame.TypeOp,
			Seq:     seq,
			TxID:    txID,
			OpIndex: uint32(i),
			Payload: payload,
		})
		if err != nil {
			return [32]byte{}, err
		}
		if _, err := w.bw.Write(raw); err != nil {
			return [32]byte{}, err
		}
		w.size += int64(len(raw))
	}
	commitPayload, err := frame.EncodeCommit(uint32(len(ops)), digest[:])
	if err != nil {
		return [32]byte{}, err
	}
	cf, err := frame.Encode(frame.Frame{
		Type:    frame.TypeCommit,
		Seq:     seq,
		TxID:    txID,
		OpIndex: ^uint32(0),
		Payload: commitPayload,
	})
	if err != nil {
		return [32]byte{}, err
	}
	if _, err := w.bw.Write(cf); err != nil {
		return [32]byte{}, err
	}
	w.size += int64(len(cf))
	if err := w.bw.Flush(); err != nil {
		return [32]byte{}, err
	}
	if err := w.f.Sync(); err != nil {
		return [32]byte{}, err
	}
	return digest, nil
}

// maybeCheckpoint truncates the private log once it grows past maxBytes. It is
// only called after every transaction in the log has a durable segment.
func (w *walFile) maybeCheckpoint(maxBytes int64) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.size < maxBytes || maxBytes <= 0 {
		return nil
	}
	if err := w.bw.Flush(); err != nil {
		return err
	}
	if err := w.f.Truncate(0); err != nil {
		return err
	}
	if err := w.f.Sync(); err != nil {
		return err
	}
	w.size = 0
	return nil
}

func (w *walFile) close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.bw != nil {
		_ = w.bw.Flush()
	}
	if w.f != nil {
		err := w.f.Close()
		w.f = nil
		return err
	}
	return nil
}

// remove deletes the log file (used on clean close).
func (w *walFile) remove() {
	_ = w.close()
	if w.path != "" {
		_ = os.Remove(w.path)
	}
}

// closeWithoutRemove simulates a sudden process exit: buffered data is already
// flushed per transaction; we only close the descriptor.
func (w *walFile) closeWithoutRemove() error { return w.close() }

// recoveredTxn is a transaction reassembled from a log scan.
type recoveredTxn struct {
	Seq      uint64
	TxID     string
	Ops      []kvOp
	Complete bool
}

type txnGroup struct {
	seq       uint64
	ops       map[uint32]kvOp
	count     uint32
	digest    [32]byte
	hasCommit bool
}

// recoverWAL scans one log file, tolerates a torn tail, reorders physically
// shuffled frames by in-transaction index and logical sequence, and returns
// the complete, digest-verified transactions in commit-sequence order.
func recoverWAL(path string) (txns []recoveredTxn, tailOffset int64, err error) {
	raw, tail, err := frame.ScanFile(path)
	if err != nil {
		return nil, tail, fmt.Errorf("%w: %s: %v", ErrCorrupt, path, err)
	}
	groups := make(map[string]*txnGroup)
	for _, rf := range raw {
		g := groups[rf.TxID]
		if g == nil {
			g = &txnGroup{ops: make(map[uint32]kvOp)}
			groups[rf.TxID] = g
		}
		g.seq = rf.Seq
		switch rf.Type {
		case frame.TypeOp:
			key, val, derr := frame.DecodeOpPayload(rf.Payload)
			if derr != nil {
				return nil, tail, fmt.Errorf("%w: op payload in %s", ErrCorrupt, path)
			}
			// Copy because frame buffers may be reused by the scanner.
			k := append([]byte(nil), key...)
			v := append([]byte(nil), val...)
			g.ops[rf.OpIndex] = kvOp{Key: k, Value: v}
		case frame.TypeCommit:
			n, digest, derr := frame.DecodeCommit(rf.Payload)
			if derr != nil {
				return nil, tail, fmt.Errorf("%w: commit payload in %s", ErrCorrupt, path)
			}
			g.count = n
			g.digest = digest
			g.hasCommit = true
		}
	}
	for txID, g := range groups {
		if !g.hasCommit {
			// Partial transaction (crash before commit frame): never apply.
			continue
		}
		if uint32(len(g.ops)) != g.count {
			// Missing operation frames (e.g. torn/removed middle): incomplete.
			continue
		}
		idxs := make([]uint32, 0, g.count)
		for i := uint32(0); i < g.count; i++ {
			if _, ok := g.ops[i]; !ok {
				continue
			}
			idxs = append(idxs, i)
		}
		if len(idxs) != int(g.count) {
			continue
		}
		ops := make([]kvOp, 0, g.count)
		for _, i := range idxs {
			ops = append(ops, g.ops[i])
		}
		if txnDigestBytes(ops) != g.digest {
			// A half-written or physically mixed transaction fails its digest;
			// it must not leave any reference behind.
			continue
		}
		_ = txID
		txns = append(txns, recoveredTxn{Seq: g.seq, TxID: txID, Ops: ops, Complete: true})
	}
	sort.Slice(txns, func(i, j int) bool { return txns[i].Seq < txns[j].Seq })
	return txns, tail, nil
}

// truncateFileTail truncates path to offset (removing a torn tail).
func truncateFileTail(path string, offset int64) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return err
	}
	if offset < 0 || offset > fi.Size() {
		return fmt.Errorf("wal: invalid truncate offset %d (size %d)", offset, fi.Size())
	}
	if err := f.Truncate(offset); err != nil {
		return err
	}
	return f.Sync()
}

func listWALFiles(walDir string) ([]string, error) {
	entries, err := os.ReadDir(walDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, err
	}
	var out []string
	for _, e := range entries {
		if !e.IsDir() && filepath.Ext(e.Name()) == ".log" && len(e.Name()) > 2 && e.Name()[:2] == "w-" {
			out = append(out, filepath.Join(walDir, e.Name()))
		}
	}
	sort.Strings(out)
	return out, nil
}

func txnDigestBytes(ops []kvOp) [32]byte {
	h := sha256.New()
	var lb [4]byte
	for _, op := range ops {
		binary.BigEndian.PutUint32(lb[:], uint32(len(op.Key)))
		h.Write(lb[:])
		h.Write(op.Key)
		binary.BigEndian.PutUint32(lb[:], uint32(len(op.Value)))
		h.Write(lb[:])
		h.Write(op.Value)
	}
	var out [32]byte
	copy(out[:], h.Sum(nil))
	return out
}
