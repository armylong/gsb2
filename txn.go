package relib

import (
	"encoding/json"
	"fmt"

	"relib/internal/codes"
	"relib/internal/wal"
)

// putPayload is the WAL payload of a Put frame: fixed-width user key followed
// by the encoded value.
func encodePutPayload(uk codes.UserKey, val []byte) []byte {
	out := codes.EncodeUserKey(uk, make([]byte, 0, codes.UserKeyLen+len(val)))
	return append(out, val...)
}

func decodePutPayload(b []byte) (codes.UserKey, []byte, error) {
	uk, err := codes.DecodeUserKey(b)
	if err != nil {
		return codes.UserKey{}, nil, err
	}
	return uk, append([]byte(nil), b[codes.UserKeyLen:]...), nil
}

type stagedPut struct {
	uk  codes.UserKey
	val []byte
}

func decodeJSON(b []byte, v any) error { return json.Unmarshal(b, v) }

func encodeJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

// Commit serializes the transaction, performs first-committer-wins overlap
// conflict detection against revisions committed since Begin, and publishes
// every staged change under one commit sequence.
func (s *Store) Commit(txnID uint64) (commitSeq uint64, err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return 0, ErrClosed
	}
	t, ok := s.txns[txnID]
	if !ok {
		return 0, ErrNoSuchTxn
	}
	// First-committer-wins: a location touched by a transaction that committed
	// after this one began forces an explainable, attributed abort.
	for _, uk := range t.keys {
		latest, _, found, gerr := s.latestSeqLocked(uk)
		if gerr != nil {
			return 0, gerr
		}
		if found && latest > t.beginSeq {
			_ = s.appendAbortLocked(txnID, conflictAbortReason(latest))
			return 0, fmt.Errorf("%w: location book=%d vol=%d page=%d slot=%d kind=%d lost to seq %d",
				ErrConflict, uk.BookID, uk.VolumeID, uk.Page, uk.Slot, uk.Kind, latest)
		}
	}

	seq := s.man.NextSeq
	s.man.NextSeq++

	// Publish authoritative, sequenced Put frames, then the commit marker.
	for _, sp := range t.puts {
		if err := s.wal.Append(wal.Frame{
			Type:    wal.TypePut,
			TxnID:   txnID,
			Seq:     seq,
			Payload: encodePutPayload(sp.uk, sp.val),
		}); err != nil {
			return 0, err
		}
	}
	if err := s.wal.Append(wal.Frame{Type: wal.TypeCommit, TxnID: txnID, Seq: seq}); err != nil {
		return 0, err
	}
	if s.opts.SyncCommit {
		if err := s.wal.Sync(); err != nil {
			return 0, err
		}
	}

	// Apply to the memtable only after the commit frame is durable.
	for _, sp := range t.puts {
		ik := codes.EncodeInternalKey(sp.uk, seq, nil)
		s.mem.Put(ik, sp.val, seq)
	}
	delete(s.txns, txnID)

	if s.mem.Bytes() >= s.opts.MemtableFlushBytes {
		go s.FlushAsync()
	}
	return seq, nil
}

func (s *Store) appendAbortLocked(txnID uint64, reason string) error {
	if _, ok := s.txns[txnID]; !ok {
		return ErrNoSuchTxn
	}
	delete(s.txns, txnID)
	payload := []byte(reason)
	if err := s.wal.Append(wal.Frame{Type: wal.TypeAbort, TxnID: txnID, Payload: payload}); err != nil {
		return err
	}
	if s.opts.SyncCommit {
		return s.wal.Sync()
	}
	return nil
}
