package lsm

import (
	"encoding/json"
	"os"
	"sync"
)

const walName = "WAL.log"

// walOp is the on-disk representation of one operation. []byte fields are
// JSON base64 encoded.
type walOp struct {
	CF  string `json:"cf"`
	Key []byte `json:"k"`
	Val []byte `json:"v,omitempty"`
	Del bool   `json:"d,omitempty"`
}

// walRecord is one atomic batch: a single CRC-framed WAL record carrying the
// global sequence and every CF operation of the batch. Because the whole
// cross-CF batch lives in one frame, recovery can never apply half of it.
type walRecord struct {
	Seq uint64  `json:"seq"`
	Ops []walOp `json:"ops"`
}

func encodeWALRecord(seq uint64, b *Batch) ([]byte, error) {
	rec := walRecord{Seq: seq, Ops: make([]walOp, 0, b.Len())}
	for _, op := range b.ops {
		rec.Ops = append(rec.Ops, walOp{CF: op.CF, Key: op.Key, Val: op.Value, Del: op.Delete})
	}
	return json.Marshal(rec)
}

func decodeWALRecord(p []byte) (*walRecord, error) {
	var rec walRecord
	if err := json.Unmarshal(p, &rec); err != nil {
		return nil, err
	}
	return &rec, nil
}

// WAL is the append-only commit log. Each committed batch is exactly one
// frame; Append fsyncs before the batch is published to memtables.
type WAL struct {
	path string
	mu   sync.Mutex
	f    *os.File
}

func openWAL(path string) (*WAL, error) {
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &WAL{path: path, f: f}, nil
}

// reset truncates the log to zero length after recovery has checkpointed all
// replayed records into SSTables.
func (w *WAL) reset() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if err := w.f.Truncate(0); err != nil {
		return err
	}
	if _, err := w.f.Seek(0, 0); err != nil {
		return err
	}
	return w.f.Sync()
}

// appendFrame writes one framed record and optionally fsyncs it.
func (w *WAL) appendFrame(payload []byte, sync bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	frame := encodeFrame(payload)
	if _, err := w.f.Write(frame); err != nil {
		return err
	}
	if sync {
		if err := w.f.Sync(); err != nil {
			return err
		}
	}
	return nil
}

func (w *WAL) close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.f == nil {
		return nil
	}
	err := w.f.Close()
	w.f = nil
	return err
}

// scanWAL replays intact frames, invoking apply for each decoded record.
// It returns the scan result (valid/torn/corrupt offsets).
func scanWAL(path string, apply func(*walRecord) error) (*frameScanResult, uint64, error) {
	f, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return &frameScanResult{ValidEnd: 0, BadOffset: -1}, 0, nil
		}
		return nil, 0, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, 0, err
	}
	var maxSeq uint64
	res, err := scanFrames(f, st.Size(), func(p []byte) error {
		rec, derr := decodeWALRecord(p)
		if derr != nil {
			// CRC already matched; a decode failure means an incompatible or
			// damaged payload. Abort replay; the caller truncates at the valid
			// boundary after checkpointing what was replayed.
			return derr
		}
		if rec.Seq > maxSeq {
			maxSeq = rec.Seq
		}
		return apply(rec)
	})
	if err != nil {
		return res, maxSeq, err
	}
	return res, maxSeq, nil
}
