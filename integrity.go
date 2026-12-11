package filterreg

import (
	"fmt"
	"sort"
)

// Verify runs a full offline consistency check: segment entry CRCs, frame to
// calibration references, calibration parent chains, signed snapshot cal sets
// against a fresh MVCC recomputation, and blob checksums for every calibration
// still reachable by a retained read version. Semantic problems are returned
// in the report; storage CRC/IO failures are returned as errors.
func (db *DB) Verify() (*IntegrityReport, error) {
	if err := db.checkOpen(); err != nil {
		return nil, err
	}
	rep := &IntegrityReport{}

	// 1. Segment CRC and entry counts.
	for _, t := range db.sources() {
		n, err := t.Verify()
		if err != nil {
			return rep, fmt.Errorf("%w: %v", ErrCorrupt, err)
		}
		rep.Segments++
		rep.EntriesChecked += n
	}

	db.metaMu.RLock()
	cals := make(map[uint64]Calibration, len(db.cals))
	for k, v := range db.cals {
		cals[k] = v
	}
	rvs := make(map[uint64]ReadVersion, len(db.rvs))
	for k, v := range db.rvs {
		rvs[k] = v
	}
	db.metaMu.RUnlock()
	rep.Calibrations = len(cals)
	rep.ReadVersions = len(rvs)

	// 2. Calibration parent chains and receipts.
	for id, c := range cals {
		if c.ID != id {
			rep.Problems = append(rep.Problems, fmt.Sprintf("cal id map mismatch %d vs record %d", id, c.ID))
		}
		if c.Parent != 0 {
			p, ok := cals[c.Parent]
			if !ok {
				rep.Problems = append(rep.Problems, fmt.Sprintf("cal %d parent %d missing", id, c.Parent))
			} else if p.Batch != c.Batch || p.Camera != c.Camera {
				rep.Problems = append(rep.Problems, fmt.Sprintf("cal %d parent %d crosses chain", id, c.Parent))
			} else if p.Seq >= c.Seq {
				rep.Problems = append(rep.Problems, fmt.Sprintf("cal %d seq %d not after parent seq %d", id, c.Seq, p.Seq))
			}
		}
		if _, err := db.Receipt(c.Seq); err != nil {
			rep.Problems = append(rep.Problems, fmt.Sprintf("cal %d commit seq %d has no receipt", id, c.Seq))
		}
	}

	// 3. Every camera/time index entry decodes, its key suffix matches the
	//    record id and its calibration exists. The by-id family is counted
	//    separately below (both families are written in the same transaction
	//    segment and already CRC-checked by the segment scan).
	ctScanner := newScanner(db, []byte("c\x00"), []byte("c\x00"), ^uint64(0))
	fidCount := 0
	for ctScanner.Next() {
		k, val, _ := ctScanner.Entry()
		_, _, fid, ok := parseCamTimeKey(k)
		if !ok {
			rep.Problems = append(rep.Problems, fmt.Sprintf("unparsable camtime key %q", k))
			continue
		}
		f, err := decodeFrame(val)
		if err != nil {
			rep.Problems = append(rep.Problems, fmt.Sprintf("frame %s decode: %v", fid, err))
			continue
		}
		rep.Frames++
		if f.ID != fid {
			rep.Problems = append(rep.Problems, fmt.Sprintf("camtime key id %s != record id %s", fid, f.ID))
		}
		if _, ok := cals[f.CalID]; !ok {
			rep.Problems = append(rep.Problems, fmt.Sprintf("frame %s references missing cal %d", f.ID, f.CalID))
		}
	}
	if err := ctScanner.Err(); err != nil {
		return rep, err
	}

	// Count the by-id index family and spot-decode every entry's id.
	fidScanner := newScanner(db, []byte("f\x00"), []byte("f\x00"), ^uint64(0))
	for fidScanner.Next() {
		k, val, _ := fidScanner.Entry()
		fidCount++
		id := FrameID(k[2:])
		f, err := decodeFrame(val)
		if err != nil {
			rep.Problems = append(rep.Problems, fmt.Sprintf("by-id frame %s decode: %v", id, err))
			continue
		}
		if f.ID != id {
			rep.Problems = append(rep.Problems, fmt.Sprintf("by-id key %s != record id %s", id, f.ID))
		}
	}
	if err := fidScanner.Err(); err != nil {
		return rep, err
	}
	if fidCount != rep.Frames {
		rep.Problems = append(rep.Problems, fmt.Sprintf("frame index count mismatch: camtime=%d by-id=%d", rep.Frames, fidCount))
	}

	// 4. Signed read versions: recorded CalRefs must equal a fresh snapshot
	//    computation, and every referenced blob must be present and valid.
	for _, rv := range rvs {
		got, err := db.computeCalRefs(rv.AsOfSeq)
		if err != nil {
			return rep, err
		}
		if !sameUint64Set(got, rv.CalRefs) {
			rep.Problems = append(rep.Problems, fmt.Sprintf(
				"read version %d cal refs drift: signed=%v recomputed=%v", rv.ID, rv.CalRefs, got))
		}
		for _, cid := range rv.CalRefs {
			c, ok := cals[cid]
			if !ok {
				rep.Problems = append(rep.Problems, fmt.Sprintf("rv %d references missing cal %d", rv.ID, cid))
				continue
			}
			if !db.calBlobs.Exists(c.PayloadSHA) {
				rep.Problems = append(rep.Problems, fmt.Sprintf(
					"rv %d pins cal %d whose blob %s was reclaimed", rv.ID, cid, c.PayloadSHA))
				continue
			}
			if err := db.calBlobs.Verify(c.PayloadSHA); err != nil {
				rep.Problems = append(rep.Problems, fmt.Sprintf("rv %d cal %d blob: %v", rv.ID, cid, err))
			}
		}
	}

	// 5. Current chain heads must have blobs (head is always live).
	db.metaMu.RLock()
	heads := make(map[string]uint64, len(db.calHead))
	for k, v := range db.calHead {
		heads[k] = v
	}
	db.metaMu.RUnlock()
	for chain, cid := range heads {
		c, ok := cals[cid]
		if !ok {
			rep.Problems = append(rep.Problems, fmt.Sprintf("head %s -> missing cal %d", chain, cid))
			continue
		}
		if !db.calBlobs.Exists(c.PayloadSHA) {
			rep.Problems = append(rep.Problems, fmt.Sprintf("head %s cal %d blob absent", chain, cid))
		}
	}
	return rep, nil
}

func sameUint64Set(a, b []uint64) bool {
	if len(a) != len(b) {
		return false
	}
	x := append([]uint64(nil), a...)
	y := append([]uint64(nil), b...)
	sort.Slice(x, func(i, j int) bool { return x[i] < x[j] })
	sort.Slice(y, func(i, j int) bool { return y[i] < y[j] })
	for i := range x {
		if x[i] != y[i] {
			return false
		}
	}
	return true
}

// ChainProof is the verifiable version chain of one batch/camera calibration.
type ChainProof struct {
	Batch    BatchID
	Camera   CameraID
	Head     uint64
	Chain    []Calibration // oldest first
	Problems []string
}

// VerifyCalChain walks the parent links from the current head and checks that
// the chain is complete, strictly ordered and each version has a receipt. It
// is the "which version is finally queryable" proof.
func (db *DB) VerifyCalChain(batch BatchID, camera CameraID) (*ChainProof, error) {
	head, err := db.HeadCalibration(batch, camera)
	if err != nil {
		return nil, err
	}
	db.metaMu.RLock()
	cals := make(map[uint64]Calibration, len(db.cals))
	for k, v := range db.cals {
		cals[k] = v
	}
	db.metaMu.RUnlock()

	proof := &ChainProof{Batch: batch, Camera: camera, Head: head.ID}
	seen := make(map[uint64]bool)
	var walked []Calibration
	cur := head.ID
	for cur != 0 {
		if seen[cur] {
			proof.Problems = append(proof.Problems, fmt.Sprintf("cycle at cal %d", cur))
			break
		}
		seen[cur] = true
		c, ok := cals[cur]
		if !ok {
			proof.Problems = append(proof.Problems, fmt.Sprintf("chain missing cal %d", cur))
			break
		}
		walked = append(walked, c)
		cur = c.Parent
	}
	for i := len(walked) - 1; i >= 0; i-- {
		proof.Chain = append(proof.Chain, walked[i])
	}
	for i := 1; i < len(proof.Chain); i++ {
		if proof.Chain[i-1].Seq >= proof.Chain[i].Seq {
			proof.Problems = append(proof.Problems, fmt.Sprintf(
				"chain order broken between %d and %d", proof.Chain[i-1].ID, proof.Chain[i].ID))
		}
	}
	for _, c := range proof.Chain {
		r, err := db.Receipt(c.Seq)
		if err != nil {
			proof.Problems = append(proof.Problems, fmt.Sprintf("cal %d receipt missing: %v", c.ID, err))
			continue
		}
		matched := r.CalID == c.ID
		if !matched {
			for _, id := range r.CalIDs {
				if id == c.ID {
					matched = true
					break
				}
			}
		}
		if !matched {
			proof.Problems = append(proof.Problems, fmt.Sprintf("cal %d not recorded in receipt seq %d", c.ID, c.Seq))
		}
	}
	return proof, nil
}

// VerifyReceipt checks a returned receipt against the durable receipt record
// and the entities it commits.
func (db *DB) VerifyReceipt(r *Receipt) error {
	if r == nil {
		return fmt.Errorf("nil receipt")
	}
	stored, err := db.Receipt(r.Seq)
	if err != nil {
		return err
	}
	if stored.TxID != r.TxID || stored.Hash != r.Hash || stored.Kind != r.Kind ||
		stored.BatchID != r.BatchID || stored.Committer != r.Committer {
		return fmt.Errorf("receipt seq %d does not match persisted record", r.Seq)
	}
	if len(stored.CalIDs) != len(r.CalIDs) {
		return fmt.Errorf("receipt seq %d cal ids mismatch", r.Seq)
	}
	for i, id := range r.CalIDs {
		if stored.CalIDs[i] != id {
			return fmt.Errorf("receipt seq %d cal id mismatch at %d", r.Seq, i)
		}
		if _, err := db.GetCalibration(id); err != nil {
			return err
		}
	}
	if r.Kind == "cal-swap" && r.CalID != 0 {
		c, err := db.GetCalibration(r.CalID)
		if err != nil {
			return err
		}
		if c.Parent != r.Parent {
			return fmt.Errorf("receipt %d parent %d != record %d", r.Seq, r.Parent, c.Parent)
		}
	}
	return nil
}
