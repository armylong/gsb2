package filterreg

import (
	"bytes"
	"fmt"

	"filterreg/internal/sst"
)

// applyOps updates the in-memory metadata maps from a committed transaction's
// key/value operations. The KV tables remain the query source of truth; these
// maps only accelerate head/history/list operations.
func (db *DB) applyOps(ops []kvOp) error {
	db.metaMu.Lock()
	defer db.metaMu.Unlock()
	for _, op := range ops {
		if err := db.applyMetaKVLocked(op.Key, op.Value); err != nil {
			return err
		}
	}
	return nil
}

// rebuildMetadata repopulates all metadata maps by scanning the metadata key
// families across every open segment. Frame families are never scanned here.
func (db *DB) rebuildMetadata() error {
	db.metaMu.Lock()
	defer db.metaMu.Unlock()
	db.batches = make(map[BatchID]BatchInfo)
	db.cals = make(map[uint64]Calibration)
	db.calHead = make(map[string]uint64)
	db.rvs = make(map[uint64]ReadVersion)
	db.rvReleased = make(map[uint64]uint64)
	db.sets = make(map[ReadingSetID]readingSetRecord)
	db.invalidations = make(map[ReadingSetID]invalidationRecord)
	db.receipts = make(map[uint64]Receipt)

	families := [][]byte{
		[]byte("b\x00"), []byte("l\x00"), []byte("v\x00"), []byte("z\x00"),
		[]byte("r\x00"), []byte("i\x00"), []byte("p\x00"),
	}
	for _, t := range db.tables {
		for _, pfx := range families {
			it, err := t.SeekGE(pfx)
			if err != nil {
				return err
			}
			for it.Valid() {
				if !bytes.HasPrefix(it.Key(), pfx) {
					break
				}
				if err := db.applyMetaKVLocked(it.Key(), it.Value()); err != nil {
					return fmt.Errorf("rebuild %s: %w", t.Path(), err)
				}
				if !it.Next() {
					if it.Err() != nil {
						return it.Err()
					}
					break
				}
			}
		}
	}
	// Recompute chain heads from calibration records (the CAL family is the
	// authority; calHead is derived as the max-Seg/ID version per chain).
	for _, c := range db.cals {
		key := calChainKey(c.Batch, c.Camera)
		if cur, ok := db.calHead[key]; !ok || c.ID > cur {
			db.calHead[key] = c.ID
		}
	}
	return nil
}

func calChainKey(b BatchID, c CameraID) string {
	return string(b) + "\x00" + string(c)
}

// applyMetaKVLocked decodes one metadata KV. The caller holds metaMu.
func (db *DB) applyMetaKVLocked(key, value []byte) error {
	switch {
	case bytes.HasPrefix(key, []byte("b\x00")):
		bi, err := decodeBatch(value)
		if err != nil {
			return err
		}
		db.batches[bi.ID] = bi
	case bytes.HasPrefix(key, []byte("l\x00")):
		c, err := decodeCalibration(value)
		if err != nil {
			return err
		}
		db.cals[c.ID] = c
		key := calChainKey(c.Batch, c.Camera)
		if cur, ok := db.calHead[key]; !ok || c.ID > cur {
			db.calHead[key] = c.ID
		}
	case bytes.HasPrefix(key, []byte("v\x00")):
		rv, err := decodeRV(value)
		if err != nil {
			return err
		}
		db.rvs[rv.ID] = rv
	case bytes.HasPrefix(key, []byte("z\x00")):
		rel, err := decodeRelease(value)
		if err != nil {
			return err
		}
		db.rvReleased[rel.RVID] = rel.Seq
		delete(db.rvs, rel.RVID) // released versions are no longer signable/openable
	case bytes.HasPrefix(key, []byte("r\x00")):
		rs, err := decodeReadingSet(value)
		if err != nil {
			return err
		}
		db.sets[rs.ID] = rs
	case bytes.HasPrefix(key, []byte("i\x00")):
		inv, err := decodeInvalidation(value)
		if err != nil {
			return err
		}
		db.invalidations[inv.SetID] = inv
	case bytes.HasPrefix(key, []byte("p\x00")):
		rc, err := decodeReceipt(value)
		if err != nil {
			return err
		}
		db.receipts[rc.Seq] = rc
	}
	return nil
}

// metaSnapshot returns copies of the small metadata maps under the read lock.
func (db *DB) metaSnapshot() (
	batches map[BatchID]BatchInfo,
	cals map[uint64]Calibration,
	heads map[string]uint64,
	rvs map[uint64]ReadVersion,
	released map[uint64]uint64,
) {
	db.metaMu.RLock()
	defer db.metaMu.RUnlock()
	batches = make(map[BatchID]BatchInfo, len(db.batches))
	for k, v := range db.batches {
		batches[k] = v
	}
	cals = make(map[uint64]Calibration, len(db.cals))
	for k, v := range db.cals {
		cals[k] = v
	}
	heads = make(map[string]uint64, len(db.calHead))
	for k, v := range db.calHead {
		heads[k] = v
	}
	rvs = make(map[uint64]ReadVersion, len(db.rvs))
	for k, v := range db.rvs {
		rvs[k] = v
	}
	released = make(map[uint64]uint64, len(db.rvReleased))
	for k, v := range db.rvReleased {
		released[k] = v
	}
	return
}

var _ = sst.Entry{}
