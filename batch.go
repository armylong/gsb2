package filterreg

import (
	"fmt"
	"strings"
	"time"

	"filterreg/internal/calstore"
)

const maxCamerasPerBatch = 60000

func validateID(s string, what string) error {
	if s == "" {
		return fmt.Errorf("%w: empty %s", ErrValidation, what)
	}
	if strings.ContainsRune(s, 0) {
		return fmt.Errorf("%w: %s contains NUL", ErrValidation, what)
	}
	if len(s) > 512 {
		return fmt.Errorf("%w: %s too long", ErrValidation, what)
	}
	return nil
}

// RegisterReadingSet records a previous set of readings. It is normally
// registered together with the invalidating batch via
// BatchRegistration.ReadingSets.
func (db *DB) RegisterReadingSet(in ReadingSetInput) error {
	if err := validateID(string(in.ID), "reading set id"); err != nil {
		return err
	}
	now := time.Now().UTC()
	_, err := db.runTxn("reading-set", "", "reading-set", func(seq uint64) ([]kvOp, *Receipt, error) {
		rs := readingSetRecord{ID: in.ID, Label: in.Label, Note: in.Note, CreatedAt: now, Seq: seq}
		r := &Receipt{}
		ops := []kvOp{{Key: keyReadingSet(in.ID), Value: encodeReadingSet(rs)}}
		return ops, r, nil
	})
	return err
}

// RegisterBatch atomically registers one scan batch: every camera sequence's
// raw frames, its calibration plates and calibration result, and the
// invalidation of the listed prior reading sets all become visible at the
// single returned commit sequence.
func (db *DB) RegisterBatch(reg BatchRegistration) (*Receipt, error) {
	if err := validateID(string(reg.BatchID), "batch id"); err != nil {
		return nil, err
	}
	if len(reg.Sequences) == 0 {
		return nil, fmt.Errorf("%w: batch %s has no camera sequences", ErrValidation, reg.BatchID)
	}
	if len(reg.Sequences) > maxCamerasPerBatch {
		return nil, fmt.Errorf("%w: too many cameras", ErrValidation)
	}
	committer := reg.Committer
	if committer == "" {
		committer = "anonymous"
	}

	// Pre-compute and lease calibration blobs so a concurrent GC cannot
	// remove a hash this transaction is about to reference.
	var blobSHAs []string
	for _, sq := range reg.Sequences {
		if sq.Cal != nil && len(sq.Cal.Payload) > 0 {
			sha := calstore.Hash(sq.Cal.Payload)
			blobSHAs = append(blobSHAs, sha)
			db.leases.acquire(sha)
		}
	}
	defer func() {
		for _, sha := range blobSHAs {
			db.leases.release(sha)
		}
	}()

	// Snapshot existing calibrations for BindExisting validation.
	_, cals, heads, _, _ := db.metaSnapshot()
	_ = heads

	seenCameras := make(map[CameraID]bool, len(reg.Sequences))
	seenFrameIDs := make(map[FrameID]bool)
	now := time.Now().UTC()

	return db.runTxn("batch", reg.BatchID, committer, func(seq uint64) ([]kvOp, *Receipt, error) {
		var ops []kvOp
		r := &Receipt{CalIDs: make([]uint64, 0, len(reg.Sequences))}
		batchInfo := BatchInfo{
			ID:          reg.BatchID,
			Committer:   committer,
			Note:        reg.Note,
			CreatedAt:   now,
			Seq:         seq,
			Cameras:     make([]CameraID, 0, len(reg.Sequences)),
			CalIDs:      make([]uint64, 0, len(reg.Sequences)),
			Invalidates: append([]ReadingSetID(nil), reg.Invalidates...),
		}

		// Register explicitly supplied prior reading sets first.
		for _, rs := range reg.ReadingSets {
			if err := validateID(string(rs.ID), "reading set id"); err != nil {
				return nil, nil, err
			}
			rec := readingSetRecord{ID: rs.ID, Label: rs.Label, Note: rs.Note, CreatedAt: now, Seq: seq}
			ops = append(ops, kvOp{Key: keyReadingSet(rs.ID), Value: encodeReadingSet(rec)})
		}
		// Invalidation markers (and implicit set records for ids not seen).
		for _, sid := range reg.Invalidates {
			if err := validateID(string(sid), "invalidated reading set id"); err != nil {
				return nil, nil, err
			}
			if _, known := db.sets[sid]; !known && !readingSetListContains(reg.ReadingSets, sid) {
				rec := readingSetRecord{ID: sid, Label: string(sid), CreatedAt: now, Seq: seq}
				ops = append(ops, kvOp{Key: keyReadingSet(sid), Value: encodeReadingSet(rec)})
			}
			inv := invalidationRecord{SetID: sid, ByBatch: reg.BatchID, Seq: seq, At: now}
			ops = append(ops, kvOp{Key: keyInvalidation(sid), Value: encodeInvalidation(inv)})
		}

		for ci, sq := range reg.Sequences {
			if err := validateID(string(sq.Camera), "camera id"); err != nil {
				return nil, nil, err
			}
			if seenCameras[sq.Camera] {
				return nil, nil, fmt.Errorf("%w: duplicate camera %s in batch %s", ErrValidation, sq.Camera, reg.BatchID)
			}
			seenCameras[sq.Camera] = true
			batchInfo.Cameras = append(batchInfo.Cameras, sq.Camera)

			var calID uint64
			var calRec *Calibration
			if sq.Cal != nil {
				if sq.BindExisting != 0 {
					return nil, nil, fmt.Errorf("%w: camera %s cannot both supply Cal and BindExisting", ErrValidation, sq.Camera)
				}
				calID = makeCalID(seq, ci)
				sha := calstore.Hash(sq.Cal.Payload)
				if err := db.calBlobs.Put(sha, sq.Cal.Payload); err != nil {
					return nil, nil, err
				}
				calRec = &Calibration{
					ID:          calID,
					Batch:       reg.BatchID,
					Camera:      sq.Camera,
					Committer:   committer,
					Note:        sq.Cal.Note,
					CreatedAt:   now,
					Seq:         seq,
					PayloadSHA:  sha,
					PayloadSize: int64(len(sq.Cal.Payload)),
					Params:      cloneParams(sq.Cal.Params),
				}
				// Chain to the current head of this batch/camera if one exists.
				if parent, ok := db.calHead[calChainKey(reg.BatchID, sq.Camera)]; ok {
					calRec.Parent = parent
				}
				r.CalIDs = append(r.CalIDs, calID)
				batchInfo.CalIDs = append(batchInfo.CalIDs, calID)

				// Calibration plates.
				for fi, cf := range sq.Cal.Frames {
					f, err := buildFrame(cf, reg.BatchID, sq.Camera, FrameCal, calID, seenFrameIDs, fi)
					if err != nil {
						return nil, nil, err
					}
					calRec.CalFrames = append(calRec.CalFrames, f.ID)
					batchInfo.FrameCount++
					ops = append(ops, frameKVs(f, seq)...)
				}
				ops = append(ops, kvOp{Key: keyCal(calID), Value: encodeCalibration(*calRec)})
			} else {
				calID = sq.BindExisting
				if calID == 0 {
					return nil, nil, fmt.Errorf("%w: camera %s sequence needs Cal or BindExisting", ErrValidation, sq.Camera)
				}
				cal, ok := cals[calID]
				if !ok || cal.Batch != reg.BatchID || cal.Camera != sq.Camera {
					return nil, nil, fmt.Errorf("%w: calibration %d not found for %s/%s", ErrNotFound, calID, reg.BatchID, sq.Camera)
				}
				if !db.calBlobs.Exists(cal.PayloadSHA) {
					return nil, nil, fmt.Errorf("%w: calibration %d blob missing", ErrCalibrationReclaimed, calID)
				}
			}

			// Raw frames bound to the (new or existing) calibration.
			for fi, rf := range sq.Raw {
				f, err := buildFrame(rf, reg.BatchID, sq.Camera, FrameRaw, calID, seenFrameIDs, fi)
				if err != nil {
					return nil, nil, err
				}
				batchInfo.FrameCount++
				ops = append(ops, frameKVs(f, seq)...)
				ops = append(ops, kvOp{Key: keyAssoc(f.ID, seq), Value: u64Bytes(calID)})
			}
		}

		ops = append(ops, kvOp{Key: keyBatch(reg.BatchID), Value: encodeBatch(batchInfo)})
		return ops, r, nil
	})
}

func readingSetListContains(list []ReadingSetInput, id ReadingSetID) bool {
	for _, rs := range list {
		if rs.ID == id {
			return true
		}
	}
	return false
}

func cloneParams(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		out[k] = v
	}
	return out
}

// makeCalID derives a globally unique calibration id from the commit sequence
// and the camera index inside that transaction. High bits are the sequence, so
// ids preserve commit order and need no cross-process id allocation.
func makeCalID(seq uint64, cameraIndex int) uint64 {
	if cameraIndex >= 1<<16 {
		panic(fmt.Sprintf("filterreg: too many cameras in batch (%d)", cameraIndex))
	}
	return seq<<16 | uint64(cameraIndex&0xffff)
}

func calIDSeq(id uint64) uint64 { return id >> 16 }

func buildFrame(in FrameInput, batch BatchID, cam CameraID, kind FrameKind, calID uint64, seen map[FrameID]bool, index int) (Frame, error) {
	id := in.ID
	if id == "" {
		seq := in.Seq
		if seq == 0 {
			seq = uint32(index + 1)
		}
		id = FrameID(fmt.Sprintf("%s/%s/%s/%06d", batch, cam, frameKindTag(kind), seq))
	}
	if err := validateID(string(id), "frame id"); err != nil {
		return Frame{}, err
	}
	if seen[id] {
		return Frame{}, fmt.Errorf("%w: duplicate frame id %s", ErrValidation, id)
	}
	seen[id] = true
	return Frame{
		ID:     id,
		Batch:  batch,
		Camera: cam,
		Seq:    in.Seq,
		Kind:   kind,
		Time:   in.Time,
		Path:   in.Path,
		Size:   in.Size,
		SHA256: in.SHA256,
		CalID:  calID,
		Note:   in.Note,
	}, nil
}

func frameKindTag(k FrameKind) string {
	if k == FrameCal {
		return "cal"
	}
	return "raw"
}

// frameKVs returns the by-id and camera/time index operations for a frame.
func frameKVs(f Frame, seq uint64) []kvOp {
	val := encodeFrame(f)
	return []kvOp{
		{Key: keyFrameByID(f.ID), Value: val},
		{Key: keyCamTime(f.Camera, f.Time, f.ID), Value: val},
	}
}
