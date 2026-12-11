package filterreg

import (
	"fmt"
	"sort"
	"time"
)

// SignReadVersion creates a durable signed read version at the current head
// commit. The version records the calibration ids reachable from its snapshot,
// which pins those calibration payloads against garbage collection until the
// version is released (or an open view still references it).
func (db *DB) SignReadVersion(in SignInput) (*ReadVersion, error) {
	if err := db.checkOpen(); err != nil {
		return nil, err
	}
	if in.Signer == "" {
		in.Signer = "reviewer"
	}
	name := in.Name
	if name == "" {
		name = fmt.Sprintf("rv-%d", time.Now().UnixNano())
	}

	var signed ReadVersion
	_, err := db.runTxn("sign", "", in.Signer, func(seq uint64) ([]kvOp, *Receipt, error) {
		asOf := seq - 1 // the sign transaction itself does not change data
		refs, err := db.computeCalRefs(asOf)
		if err != nil {
			return nil, nil, err
		}
		signed = ReadVersion{
			ID:        seq,
			Name:      name,
			Signer:    in.Signer,
			Note:      in.Note,
			AsOfSeq:   asOf,
			CreatedAt: time.Now().UTC(),
			CalRefs:   refs,
		}
		ops := []kvOp{{Key: keyRV(seq), Value: encodeRV(signed)}}
		return ops, &Receipt{}, nil
	})
	if err != nil {
		return nil, err
	}
	return &signed, nil
}

// ReleaseReadVersion marks a signed version as no longer retained. Any View
// already opened on it keeps working until closed (its active pin is a GC
// root); new OpenView calls fail with ErrReadVersionReleased.
func (db *DB) ReleaseReadVersion(rvID uint64, committer string) error {
	if err := db.checkOpen(); err != nil {
		return err
	}
	if committer == "" {
		committer = "reviewer"
	}
	now := time.Now().UTC()
	_, err := db.runTxn("rv-release", "", committer, func(seq uint64) ([]kvOp, *Receipt, error) {
		db.metaMu.RLock()
		_, exists := db.rvs[rvID]
		db.metaMu.RUnlock()
		if !exists {
			return nil, nil, fmt.Errorf("%w: read version %d", ErrNotFound, rvID)
		}
		rel := releaseRecord{RVID: rvID, Seq: seq, ReleasedAt: now}
		ops := []kvOp{{Key: keyRVRelease(rvID), Value: encodeRelease(rel)}}
		return ops, &Receipt{}, nil
	})
	return err
}

// ListReadVersions returns all retained signed read versions ordered by id.
func (db *DB) ListReadVersions() []ReadVersion {
	_, _, _, rvs, _ := db.metaSnapshot()
	out := make([]ReadVersion, 0, len(rvs))
	for _, rv := range rvs {
		out = append(out, rv)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// GetReadVersion returns one retained signed read version.
func (db *DB) GetReadVersion(rvID uint64) (*ReadVersion, error) {
	db.metaMu.RLock()
	defer db.metaMu.RUnlock()
	rv, ok := db.rvs[rvID]
	if !ok {
		if _, rel := db.rvReleased[rvID]; rel {
			return nil, fmt.Errorf("%w: read version %d", ErrReadVersionReleased, rvID)
		}
		return nil, fmt.Errorf("%w: read version %d", ErrNotFound, rvID)
	}
	cp := rv
	return &cp, nil
}
