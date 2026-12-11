package checklist

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"
)

// AddFrames implements requirement 1: group add of frames.
func (s *Store) AddFrames(ctx context.Context, req AddRequest) (*CommitResult, error) {
	if req.Group == "" {
		return nil, errors.New("checklist: AddRequest.Group is required (provenance)")
	}
	if req.RequestID == "" {
		req.RequestID = s.newRequestID()
	}
	specs := make(map[string]FrameInput)
	for _, f := range req.Frames {
		if err := f.Key.Validate(); err != nil {
			return nil, err
		}
		specs[f.Key.Canonical()] = f
	}
	if req.Range != nil {
		if err := req.Range.validate(); err != nil {
			return nil, err
		}
		for _, k := range req.Range.keys() {
			ck := k.Canonical()
			if _, explicit := specs[ck]; explicit {
				continue
			}
			var focus *Focus
			if req.RangeFocus != nil {
				f := *req.RangeFocus
				focus = &f
			}
			specs[ck] = FrameInput{Key: k, Focus: focus}
		}
	}
	if len(specs) == 0 {
		return nil, errors.New("checklist: AddFrames requires Frames or a Range")
	}
	keys := make([]string, 0, len(specs))
	for k := range specs {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	return s.commitData(ctx, "add", req.RequestID, req.Group, func(seq uint64) ([]Cell, error) {
		cells := make([]Cell, 0, len(keys))
		for _, ck := range keys {
			in := specs[ck]
			c := Cell{
				Key:       ck,
				Seq:       seq,
				BornSeq:   seq,
				Op:        'a',
				StatusSeq: seq,
				StatusGrp: req.Group,
				StatusReq: req.RequestID,
			}
			if in.Focus != nil && focusPresent(*in.Focus) {
				c.Flags |= cellFlagFocus
				c.Focus = in.Focus.Score
				c.FState = uint8(in.Focus.State)
				c.FNote = in.Focus.Note
				c.FocusSeq = seq
				c.FocusGrp = req.Group
				c.FocusReq = req.RequestID
			}
			cells = append(cells, c)
		}
		return cells, nil
	})
}

func focusPresent(f Focus) bool {
	return f.Score != 0 || f.State != FocusUnknown || f.Note != ""
}

// VoidRange atomically revokes every existing frame in the inclusive range.
func (s *Store) VoidRange(ctx context.Context, req VoidRangeRequest) (*CommitResult, error) {
	if req.Group == "" {
		return nil, errors.New("checklist: VoidRangeRequest.Group is required (provenance)")
	}
	if err := req.Range.validate(); err != nil {
		return nil, err
	}
	if req.RequestID == "" {
		req.RequestID = s.newRequestID()
	}
	return s.commitData(ctx, "void", req.RequestID, req.Group, func(seq uint64) ([]Cell, error) {
		rows, err := s.rangeCurrentRows(req.Range)
		if err != nil {
			return nil, err
		}
		cells := make([]Cell, 0, len(rows))
		for _, r := range rows {
			c := r.winner
			c.Seq = seq
			c.Op = 'v'
			c.Flags |= cellFlagVoid
			c.Reason = req.Reason
			c.StatusSeq = seq
			c.StatusGrp = req.Group
			c.StatusReq = req.RequestID
			cells = append(cells, c)
		}
		return cells, nil
	})
}

// CorrectFocus applies focus corrections to explicit frames and/or every
// existing frame in a range.
func (s *Store) CorrectFocus(ctx context.Context, req CorrectFocusRequest) (*CommitResult, error) {
	if req.Group == "" {
		return nil, errors.New("checklist: CorrectFocusRequest.Group is required (provenance)")
	}
	if len(req.Items) == 0 && req.Range == nil {
		return nil, errors.New("checklist: CorrectFocus requires Items or a Range")
	}
	if req.Range != nil {
		if err := req.Range.validate(); err != nil {
			return nil, err
		}
		if req.RangeFocus == nil {
			return nil, errors.New("checklist: Range correction requires RangeFocus")
		}
	}
	for _, it := range req.Items {
		if err := it.Key.Validate(); err != nil {
			return nil, err
		}
	}
	if req.RequestID == "" {
		req.RequestID = s.newRequestID()
	}

	// All state reads and cell construction happen inside commitData's lock in
	// the build closure, so concurrent overlapping corrections cannot resolve
	// against a stale view and overwrite a concurrent void's status.
	return s.commitData(ctx, "correct", req.RequestID, req.Group, func(seq uint64) ([]Cell, error) {
		updates := make(map[string]Focus)
		for _, it := range req.Items {
			updates[it.Key.Canonical()] = it.Focus
		}
		if req.Range != nil && req.RangeFocus != nil {
			rows, err := s.rangeCurrentRows(*req.Range)
			if err != nil {
				return nil, err
			}
			for _, r := range rows {
				if _, explicit := updates[r.key]; !explicit {
					updates[r.key] = *req.RangeFocus
				}
			}
		}
		keys := make([]string, 0, len(updates))
		for k := range updates {
			keys = append(keys, k)
		}
		sort.Strings(keys)

		cells := make([]Cell, 0, len(keys))
		var missing []string
		for _, k := range keys {
			c, ok, err := s.currentCell(k)
			if err != nil {
				return nil, err
			}
			if !ok {
				missing = append(missing, k)
				continue
			}
			f := updates[k]
			c.Seq = seq
			c.Op = 'c'
			c.Flags |= cellFlagFocus
			c.Focus = f.Score
			c.FState = uint8(f.State)
			c.FNote = f.Note
			c.FocusSeq = seq
			c.FocusGrp = req.Group
			c.FocusReq = req.RequestID
			cells = append(cells, c)
		}
		if len(missing) > 0 {
			return nil, fmt.Errorf("%w: %d frame(s) do not exist, e.g. %s", ErrNotFound, len(missing), missing[0])
		}
		return cells, nil
	})
}

func (s *Store) newRequestID() string {
	return fmt.Sprintf("auto-%d-%d", time.Now().UnixNano(), s.autoReq.Add(1))
}

// rangeCurrentRows returns the resolved current rows for an inclusive range
// at the latest committed data watermark.
func (s *Store) rangeCurrentRows(r FrameRange) ([]scannedRow, error) {
	lo := FrameKey{Station: r.Station, Date: r.Date, Frame: r.From}.Canonical()
	hiFrame := r.To
	if hiFrame < 1<<62 {
		hiFrame++
	}
	hi := FrameKey{Station: r.Station, Date: r.Date, Frame: hiFrame}.Canonical()
	headSeq := s.lastDataSeq.Load()
	info := &VersionInfo{AnchorSeq: headSeq}
	rows, _, err := s.runScan(info, scanOptions{
		anchorSeq:   headSeq,
		lower:       lo,
		upper:       hi,
		limit:       1 << 30,
		includeVoid: true,
	})
	if err != nil {
		return nil, err
	}
	return rows, nil
}

// currentCell fetches the winner cell for one canonical key at the head.
func (s *Store) currentCell(canonical string) (Cell, bool, error) {
	headSeq := s.lastDataSeq.Load()
	info := &VersionInfo{AnchorSeq: headSeq}
	rows, _, err := s.runScan(info, scanOptions{
		anchorSeq:   headSeq,
		lower:       canonical,
		limit:       1,
		includeVoid: true,
	})
	if err != nil {
		return Cell{}, false, err
	}
	if len(rows) == 0 || rows[0].key != canonical {
		return Cell{}, false, nil
	}
	return rows[0].winner, true, nil
}

// commitData is the single serialization point for data transactions. Each
// request becomes exactly one checksummed WAL frame containing all its cells,
// so recovery applies the whole operation or none of it.
func (s *Store) commitData(ctx context.Context, kindName, requestID, group string, build func(seq uint64) ([]Cell, error)) (*CommitResult, error) {
	if err := s.checkOpen(); err != nil {
		return nil, err
	}
	if group == "" {
		return nil, errors.New("checklist: write group is required")
	}
	if requestID == "" {
		requestID = s.newRequestID()
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if oldSeq, ok := s.reqs[requestID]; ok {
		return &CommitResult{Seq: oldSeq, RequestID: requestID, Kind: kindName, Replayed: true}, nil
	}

	seq := s.lastDataSeq.Load() + 1
	cells, err := build(seq)
	if err != nil {
		return nil, err
	}
	sort.Slice(cells, func(i, j int) bool {
		if cells[i].Key != cells[j].Key {
			return cells[i].Key < cells[j].Key
		}
		return cells[i].Seq < cells[j].Seq
	})

	txn := dataTxn{RequestID: requestID, Group: group, Kind: opCode(kindName), Cells: cells}
	frame := encodeFrame(frameKindData, seq, encodeDataTxn(txn))

	// Write the frame first, expose the crash milestone, then sync. A torn or
	// checksum-bad tail is discarded by recovery; a complete valid frame is
	// an atomic transaction even if the process dies before the in-memory
	// publish.
	if err := s.dataWal.appendFrame(frame, false); err != nil {
		return nil, err
	}
	if s.opts.CrashHook != nil {
		if err := s.opts.CrashHook(StageDataWritten); err != nil {
			return nil, err
		}
	}
	if !s.opts.DisableFsync {
		if err := s.dataWal.sync(); err != nil {
			return nil, err
		}
	}
	if s.opts.CrashHook != nil {
		if err := s.opts.CrashHook(StageDataSynced); err != nil {
			return nil, err
		}
	}

	s.viewMu.Lock()
	for i := range cells {
		s.mem.put(cells[i])
	}
	s.viewMu.Unlock()
	if s.opts.CrashHook != nil {
		if err := s.opts.CrashHook(StageMemApplied); err != nil {
			return nil, err
		}
	}

	receipt := receiptRecord{
		RequestID: requestID,
		DataSeq:   seq,
		Kind:      kindName,
		Count:     len(cells),
		At:        time.Now(),
	}
	ledgerFrame := encodeFrame(frameKindReceipt, 0, marshalJSON(receipt))
	if err := s.ledgerWal.appendFrame(ledgerFrame, !s.opts.DisableFsync); err != nil {
		return nil, err
	}
	s.reqs[requestID] = seq
	s.lastDataSeq.Store(seq)
	if s.opts.CrashHook != nil {
		if err := s.opts.CrashHook(StageLedger); err != nil {
			return nil, err
		}
	}

	if s.mem.count >= s.opts.MemFlushCells {
		if err := s.flushLocked(); err != nil {
			return nil, fmt.Errorf("flush after commit: %w", err)
		}
	}
	return &CommitResult{Seq: seq, RequestID: requestID, Kind: kindName, Affected: len(cells)}, nil
}
