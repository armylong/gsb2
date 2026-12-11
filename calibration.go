package filterreg

import (
	"fmt"
	"sort"
	"time"

	"filterreg/internal/calstore"
)

// ReplaceCalibration commits a new calibration result for one batch/camera
// chain. Concurrent callers (including independent processes) are serialized:
// each commit links to the actual durable head, so the versions form one
// ordered chain and the last serialized commit is the queryable head.
//
// When ExpectParent is non-zero the call is an optimistic compare-and-swap: it
// fails with ErrConflict unless the current head equals ExpectParent.
func (db *DB) ReplaceCalibration(sw CalSwap) (*Receipt, error) {
	if err := validateID(string(sw.Batch), "batch id"); err != nil {
		return nil, err
	}
	if err := validateID(string(sw.Camera), "camera id"); err != nil {
		return nil, err
	}
	if sw.Committer == "" {
		sw.Committer = "cal-operator"
	}

	sha := ""
	if len(sw.Cal.Payload) > 0 {
		sha = calstore.Hash(sw.Cal.Payload)
		db.leases.acquire(sha)
		defer db.leases.release(sha)
	}
	now := time.Now().UTC()

	return db.runTxn("cal-swap", sw.Batch, sw.Committer, func(seq uint64) ([]kvOp, *Receipt, error) {
		chainKey := calChainKey(sw.Batch, sw.Camera)
		parent := db.calHead[chainKey]
		if sw.ExpectParent != 0 && sw.ExpectParent != parent {
			return nil, nil, fmt.Errorf("%w: batch=%s camera=%s expected=%d head=%d",
				ErrConflict, sw.Batch, sw.Camera, sw.ExpectParent, parent)
		}

		calID := makeCalID(seq, 0)
		payloadSHA := sha
		payloadSize := int64(len(sw.Cal.Payload))
		if len(sw.Cal.Payload) > 0 {
			if err := db.calBlobs.Put(payloadSHA, sw.Cal.Payload); err != nil {
				return nil, nil, err
			}
		} else {
			payloadSHA = calstore.Hash(nil) // hash of empty bundle
		}

		cal := Calibration{
			ID:          calID,
			Batch:       sw.Batch,
			Camera:      sw.Camera,
			Parent:      parent,
			Committer:   sw.Committer,
			Note:        sw.Note,
			CreatedAt:   now,
			Seq:         seq,
			PayloadSHA:  payloadSHA,
			PayloadSize: payloadSize,
			Params:      cloneParams(sw.Cal.Params),
		}

		var ops []kvOp
		r := &Receipt{CalIDs: []uint64{calID}, CalID: calID, Parent: parent, Head: true}

		// New calibration plates.
		seen := make(map[FrameID]bool)
		for i, cf := range sw.Cal.Frames {
			f, err := buildFrame(cf, sw.Batch, sw.Camera, FrameCal, calID, seen, i)
			if err != nil {
				return nil, nil, err
			}
			cal.CalFrames = append(cal.CalFrames, f.ID)
			ops = append(ops, frameKVs(f, seq)...)
		}
		ops = append(ops, kvOp{Key: keyCal(calID), Value: encodeCalibration(cal)})

		// Versioned rebinding of selected raw frames to the new calibration.
		for _, fid := range sw.Rebind {
			e, ok, err := db.lookupExact(keyFrameByID(fid))
			if err != nil {
				return nil, nil, err
			}
			if !ok {
				return nil, nil, fmt.Errorf("%w: rebind frame %s", ErrNotFound, fid)
			}
			f, err := decodeFrame(e.Value)
			if err != nil {
				return nil, nil, err
			}
			if f.Kind != FrameRaw || f.Batch != sw.Batch || f.Camera != sw.Camera {
				return nil, nil, fmt.Errorf("%w: frame %s does not belong to %s/%s raw sequence",
					ErrValidation, fid, sw.Batch, sw.Camera)
			}
			ops = append(ops, kvOp{Key: keyAssoc(fid, seq), Value: u64Bytes(calID)})
		}
		return ops, r, nil
	})
}

// GetCalibration returns one immutable calibration version's metadata.
func (db *DB) GetCalibration(id uint64) (*Calibration, error) {
	c, ok := db.getCalibrationRecord(id)
	if !ok {
		return nil, fmt.Errorf("%w: calibration %d", ErrNotFound, id)
	}
	cp := c
	return &cp, nil
}

// HeadCalibration returns the current queryable head of a batch/camera chain.
func (db *DB) HeadCalibration(batch BatchID, camera CameraID) (*Calibration, error) {
	db.metaMu.RLock()
	id, ok := db.calHead[calChainKey(batch, camera)]
	db.metaMu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("%w: calibration head for %s/%s", ErrNotFound, batch, camera)
	}
	return db.GetCalibration(id)
}

// CalHistory returns all versions of a batch/camera chain in commit order
// (oldest first), including versions superseded by later swaps.
func (db *DB) CalHistory(batch BatchID, camera CameraID) []Calibration {
	_, cals, _, _, _ := db.metaSnapshot()
	var out []Calibration
	for _, c := range cals {
		if c.Batch == batch && c.Camera == camera {
			out = append(out, c)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out
}

// CalibrationPayload returns the stored calibration bundle bytes. A reclaimed
// blob returns ErrCalibrationReclaimed; callers should only request payloads
// for calibrations reachable from a retained read version or the head.
func (db *DB) CalibrationPayload(id uint64) ([]byte, error) {
	c, err := db.GetCalibration(id)
	if err != nil {
		return nil, err
	}
	if !db.calBlobs.Exists(c.PayloadSHA) {
		return nil, fmt.Errorf("%w: calibration %d (%s)", ErrCalibrationReclaimed, id, c.PayloadSHA)
	}
	return db.calBlobs.Get(c.PayloadSHA)
}

// VerifyCalibrationPayload checks the stored blob checksum.
func (db *DB) VerifyCalibrationPayload(id uint64) error {
	c, err := db.GetCalibration(id)
	if err != nil {
		return err
	}
	if !db.calBlobs.Exists(c.PayloadSHA) {
		return fmt.Errorf("%w: calibration %d blob absent", ErrCalibrationReclaimed, id)
	}
	return db.calBlobs.Verify(c.PayloadSHA)
}

// ListBatches returns all registered batches ordered by commit sequence.
func (db *DB) ListBatches() []BatchInfo {
	batches, _, _, _, _ := db.metaSnapshot()
	out := make([]BatchInfo, 0, len(batches))
	for _, b := range batches {
		out = append(out, b)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out
}

// Batch returns one batch record.
func (db *DB) Batch(id BatchID) (*BatchInfo, error) {
	db.metaMu.RLock()
	b, ok := db.batches[id]
	db.metaMu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("%w: batch %s", ErrNotFound, id)
	}
	cp := b
	return &cp, nil
}

// ReadingSetStatus describes a prior reading set and whether a batch invalidated it.
type ReadingSetStatus struct {
	Set           readingSetRecord
	InvalidatedBy BatchID
	InvalidatedAt time.Time
	InvalidSeq    uint64
	Invalid       bool
}

// ReadingSet returns the registered prior reading set and its invalidation state.
func (db *DB) ReadingSet(id ReadingSetID) (*ReadingSetStatus, error) {
	db.metaMu.RLock()
	rs, ok := db.sets[id]
	inv, invOK := db.invalidations[id]
	db.metaMu.RUnlock()
	if !ok && !invOK {
		return nil, fmt.Errorf("%w: reading set %s", ErrNotFound, id)
	}
	st := &ReadingSetStatus{Set: rs}
	if invOK {
		st.Invalid = true
		st.InvalidatedBy = inv.ByBatch
		st.InvalidatedAt = inv.At
		st.InvalidSeq = inv.Seq
	}
	return st, nil
}

// Receipt returns the persisted receipt for a commit sequence.
func (db *DB) Receipt(seq uint64) (*Receipt, error) {
	db.metaMu.RLock()
	r, ok := db.receipts[seq]
	db.metaMu.RUnlock()
	if !ok {
		// Fall back to a direct KV lookup (e.g. metadata map stale).
		e, found, err := db.lookupExact(keyReceipt(seq))
		if err != nil {
			return nil, err
		}
		if !found {
			return nil, fmt.Errorf("%w: receipt seq %d", ErrNotFound, seq)
		}
		rc, derr := decodeReceipt(e.Value)
		if derr != nil {
			return nil, derr
		}
		return &rc, nil
	}
	cp := r
	return &cp, nil
}
