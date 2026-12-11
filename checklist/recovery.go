package checklist

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// recover opens the persisted logs and segments, replays committed frames,
// repairs torn tails, removes orphan files and reconciles the version
// registry against the trusted data watermark. It is deterministic: running
// it again after an interrupted recovery reaches the same state.
func (s *Store) recover() error {
	rep := RecoveryReport{OpenedAt: time.Now()}

	// Clean everything in the staging directory and leftover manifest temp.
	_ = os.Remove(filepath.Join(s.dir, manifestFileName+segmentTmpSuffix))
	if entries, err := os.ReadDir(filepath.Join(s.dir, tmpDirName)); err == nil {
		for _, e := range entries {
			_ = os.Remove(filepath.Join(s.dir, tmpDirName, e.Name()))
			rep.OrphanFilesRemoved = append(rep.OrphanFilesRemoved, filepath.Join(tmpDirName, e.Name()))
		}
	}

	man, manOK := s.loadManifest(&rep)
	s.manifest = man
	rep.CheckpointSeq = man.CheckpointSeq
	s.lastDataSeq.Store(man.CheckpointSeq)

	// Ledger (versions, sign-offs, positions, request receipts) first: it
	// rebuilds the registry used later for recovery-gap reconciliation.
	ledger, err := openWAL(ledgerWALPath(s.dir))
	if err != nil {
		return fmt.Errorf("open ledger: %w", err)
	}
	s.ledgerWal = ledger
	lb, err := s.replayLedger(ledger)
	if lb != nil {
		rep.LedgerBoundary = lb
	}
	if err != nil {
		return fmt.Errorf("ledger recovery: %w", err)
	}

	// No process-local handle survives a restart: every registered version is
	// addressable by id/cursor but starts closed+recovered until the caller
	// restores a handle. This also prevents a version that was Active in the
	// dead process from pinning the retention limit forever. Invalid versions
	// (eviction/recovery-gap) stay invalid.
	s.regMu.Lock()
	for _, id := range s.versionOrder {
		v := s.versions[id]
		if v != nil && v.State != VersionInvalid {
			v.State = VersionClosed
			v.Recovered = true
		}
	}
	s.regMu.Unlock()

	// Segments referenced by the manifest, or discovered if the manifest is
	// missing/corrupt.
	segs, adopted, err := s.loadSegments(man, manOK, &rep)
	if err != nil {
		return err
	}
	s.segs = segs
	for _, seg := range segs {
		if seg.meta.ID > s.nextSegID {
			s.nextSegID = seg.meta.ID
		}
	}

	// Data WAL tail: frames at or below the manifest checkpoint are already
	// inside published segments.
	data, err := openWAL(dataWALPath(s.dir))
	if err != nil {
		return fmt.Errorf("open data wal: %w", err)
	}
	s.dataWal = data
	db, err := s.replayDataWAL(data, man.CheckpointSeq, &rep)
	if db != nil {
		rep.DataBoundaries = append(rep.DataBoundaries, *db)
	}
	if err != nil {
		return fmt.Errorf("data wal recovery: %w", err)
	}
	rep.TrustedDataSeq = s.lastDataSeq.Load()

	// If no data frame survived above the checkpoint, the WAL prefix is fully
	// represented by segments (crash between manifest publish and WAL truncate).
	if s.lastDataSeq.Load() <= man.CheckpointSeq {
		if data.size() > 0 {
			if err := data.truncateTo(0); err != nil {
				rep.Notes = append(rep.Notes, "could not truncate checkpointed data wal: "+err.Error())
			}
		}
	}

	// Recover ID counters from the registry.
	s.regMu.Lock()
	for _, id := range s.versionOrder {
		var n uint64
		if _, err := fmt.Sscanf(id, "V-%06d", &n); err == nil && n > s.versionCounter {
			s.versionCounter = n
		}
	}
	for id := range s.signoffMeta {
		var n uint64
		if _, err := fmt.Sscanf(id, "SO-%06d", &n); err == nil && n > s.signoffCounter {
			s.signoffCounter = n
		}
	}
	s.regMu.Unlock()

	// Reconcile versions whose anchor lies beyond the trusted data boundary.
	s.reconcileVersions(&rep)

	// If the manifest was unusable but segments were adopted, republish a
	// manifest built from the recovered segment footers and watermark.
	if !manOK || adopted {
		metas := make([]segMeta, 0, len(s.segs))
		maxSeq := uint64(0)
		for _, seg := range s.segs {
			metas = append(metas, seg.meta)
			if seg.meta.MaxSeq > maxSeq {
				maxSeq = seg.meta.MaxSeq
			}
		}
		cp := s.lastDataSeq.Load()
		if maxSeq > cp {
			cp = maxSeq
		}
		s.manifest = manifestData{Format: 1, CheckpointSeq: cp, Segments: metas, WrittenAt: time.Now()}
		s.lastDataSeq.Store(cp)
		if err := s.publishManifestLocked(); err != nil {
			rep.Notes = append(rep.Notes, "could not rebuild manifest: "+err.Error())
		}
	}

	if s.opts.CrashHook != nil {
		if err := s.opts.CrashHook(StageRecovery); err != nil {
			return err
		}
	}

	s.report = rep
	return nil
}

func (s *Store) loadManifest(rep *RecoveryReport) (manifestData, bool) {
	raw, err := os.ReadFile(manifestPath(s.dir))
	if err != nil {
		return manifestData{}, false
	}
	fr, err := readFrameAt(bytes.NewReader(raw), 0)
	if err != nil || fr.kind != frameKindManifest {
		rep.Notes = append(rep.Notes, "MANIFEST unreadable or corrupt: "+errString(err)+"; discovering segment files")
		return manifestData{}, false
	}
	var m manifestData
	if err := json.Unmarshal(fr.payload, &m); err != nil {
		rep.Notes = append(rep.Notes, "MANIFEST payload invalid: "+err.Error()+"; discovering segment files")
		return manifestData{}, false
	}
	if m.Format != 1 {
		rep.Notes = append(rep.Notes, fmt.Sprintf("MANIFEST format %d unsupported; discovering segment files", m.Format))
		return manifestData{}, false
	}
	return m, true
}

func errString(err error) string {
	if err == nil {
		return ""
	}
	return err.Error()
}

// scanWALFrames scans a wal from offset 0, repairing a torn/corrupt tail by
// truncating to the last valid frame end. It returns the boundary report.
func scanWALFrames(w *walHandle, visit func(decodedFrame) error) (*BoundaryReport, error) {
	rep := &BoundaryReport{
		File:       filepath.Base(w.path),
		GoodOffset: 0,
	}
	size := w.size()
	goodEnd := int64(0)
	goodSeq := uint64(0)
	off := int64(0)
	for {
		fr, err := readFrameAt(w.f, off)
		if err == nil {
			if verr := visit(fr); verr != nil {
				// A semantic decode failure on a CRC-valid frame: stop before
				// it and let repair drop it and everything after.
				rep.BadOffset = off
				rep.LostBytes = size - off
				rep.Cause = verr.Error()
				rep.GoodOffset = goodEnd
				rep.GoodSeq = goodSeq
				if terr := w.truncateTo(goodEnd); terr != nil {
					return rep, terr
				}
				rep.Repaired = true
				return rep, verr
			}
			goodEnd = fr.end
			if fr.seq > goodSeq {
				goodSeq = fr.seq
			}
			off = fr.end
			continue
		}
		if errors.Is(err, io.EOF) {
			rep.GoodOffset = goodEnd
			rep.GoodSeq = goodSeq
			return rep, nil
		}
		// Truncated header/payload or checksum failure: first untrusted point.
		rep.BadOffset = off
		rep.LostBytes = size - off
		rep.Cause = err.Error()
		rep.GoodOffset = goodEnd
		rep.GoodSeq = goodSeq
		if goodEnd < size {
			if terr := w.truncateTo(goodEnd); terr != nil {
				return rep, terr
			}
			rep.Repaired = true
		}
		return rep, nil
	}
}

func (s *Store) replayLedger(w *walHandle) (*BoundaryReport, error) {
	return scanWALFrames(w, func(fr decodedFrame) error {
		switch fr.kind {
		case frameKindReceipt:
			var r receiptRecord
			if err := json.Unmarshal(fr.payload, &r); err != nil {
				return err
			}
			s.reqs[r.RequestID] = r.DataSeq
		case frameKindVersion:
			var ev versionEvent
			if err := json.Unmarshal(fr.payload, &ev); err != nil {
				return err
			}
			s.applyVersionEvent(ev, true)
		case frameKindSignOff:
			var rec SignOffRecord
			if err := json.Unmarshal(fr.payload, &rec); err != nil {
				return err
			}
			s.signoffMeta[rec.ID] = SignOffMeta{
				ID: rec.ID, RequestID: rec.RequestID, Reviewer: rec.Reviewer,
				VersionID: rec.VersionID, AnchorSeq: rec.AnchorSeq, ItemCount: rec.ItemCount,
				ContentHash: rec.ContentHash, CommittedAt: rec.CommittedAt, PageNo: rec.PageNo, Note: rec.Note,
				ledgerOffset: fr.offset,
			}
			if rec.RequestID != "" {
				s.signoffReq[rec.RequestID] = rec.ID
			}
		case frameKindPosition:
			var p positionRecord
			if err := json.Unmarshal(fr.payload, &p); err != nil {
				return err
			}
			s.positions[positionKey{reviewer: p.Reviewer, versionID: p.VersionID}] = p.Cursor
		case frameKindData, frameKindManifest:
			// not expected in the ledger
		}
		return nil
	})
}

func (s *Store) replayDataWAL(w *walHandle, checkpointSeq uint64, rep *RecoveryReport) (*BoundaryReport, error) {
	return scanWALFrames(w, func(fr decodedFrame) error {
		if fr.kind != frameKindData {
			return nil
		}
		if fr.seq <= checkpointSeq {
			return nil
		}
		txn, err := decodeDataTxn(fr.payload)
		if err != nil {
			return err
		}
		// Rebuild the idempotency index from data frames as well: a receipt
		// frame may not have been appended if the process died between the two
		// durable appends.
		if txn.RequestID != "" {
			s.reqs[txn.RequestID] = fr.seq
		}
		for i := range txn.Cells {
			s.mem.put(txn.Cells[i])
		}
		if fr.seq > s.lastDataSeq.Load() {
			s.lastDataSeq.Store(fr.seq)
		}
		return nil
	})
}

func (s *Store) applyVersionEvent(ev versionEvent, recovering bool) {
	s.regMu.Lock()
	defer s.regMu.Unlock()
	info, exists := s.versions[ev.ID]
	if !exists {
		info = &VersionInfo{ID: ev.ID, CreatedAt: ev.At}
		s.versions[ev.ID] = info
		s.versionOrder = append(s.versionOrder, ev.ID)
	}
	info.AnchorSeq = ev.AnchorSeq
	info.UpdatedAt = ev.At
	switch ev.Type {
	case "open":
		info.State = VersionState(ev.State)
		if info.State == 0 {
			info.State = VersionActive
		}
		if recovering {
			// A process that died with an open handle cannot keep that handle;
			// the version is registered and restorable, so present it closed
			// until the caller explicitly restores it.
			info.State = VersionClosed
			info.Recovered = true
		}
	case "close":
		info.State = VersionClosed
	case "restore":
		info.State = VersionActive
		info.Recovered = false
	case "invalidate":
		info.State = VersionInvalid
		info.Reason = ev.Reason
	}
}

// loadSegments opens manifest segments and/or discovers orphan-on-disk files.
func (s *Store) loadSegments(man manifestData, manOK bool, rep *RecoveryReport) ([]*segment, bool, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, false, err
	}
	disk := make(map[string]bool)
	for _, e := range entries {
		name := e.Name()
		if strings.HasPrefix(name, "seg-") && strings.HasSuffix(name, segmentExt) {
			disk[name] = true
		}
		if strings.HasPrefix(name, "seg-") && strings.HasSuffix(name, segmentTmpSuffix) {
			_ = os.Remove(filepath.Join(s.dir, name))
			rep.OrphanFilesRemoved = append(rep.OrphanFilesRemoved, name)
		}
	}

	var out []*segment
	adopted := false
	if manOK {
		listed := make(map[string]bool, len(man.Segments))
		for _, m := range man.Segments {
			listed[m.File] = true
			seg, err := openSegment(s.dir, m, s.cache)
			if err != nil {
				return nil, false, fmt.Errorf("open published segment %s: %w", m.File, err)
			}
			out = append(out, seg)
		}
		for name := range disk {
			if !listed[name] {
				if err := os.Remove(filepath.Join(s.dir, name)); err == nil {
					rep.OrphanFilesRemoved = append(rep.OrphanFilesRemoved, name)
				}
			}
		}
		return out, false, nil
	}

	// Manifest absent/corrupt: adopt every valid segment file, sorted by id.
	names := make([]string, 0, len(disk))
	for name := range disk {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		id := parseSegmentID(name)
		seg, err := openSegment(s.dir, segMeta{ID: id, File: name}, s.cache)
		if err != nil {
			return nil, false, fmt.Errorf("adopt segment %s: %w", name, err)
		}
		out = append(out, seg)
		adopted = true
		rep.Notes = append(rep.Notes, "adopted segment "+name+" without manifest")
	}
	return out, adopted, nil
}

func parseSegmentID(name string) uint64 {
	num := strings.TrimSuffix(strings.TrimPrefix(name, "seg-"), segmentExt)
	id, err := strconv.ParseUint(num, 10, 64)
	if err != nil {
		return 0
	}
	return id
}

// reconcileVersions marks registered versions whose anchor is beyond the
// trusted recovered data watermark. It appends durable invalidation events so
// the verdict survives another restart.
func (s *Store) reconcileVersions(rep *RecoveryReport) {
	s.regMu.RLock()
	ids := append([]string(nil), s.versionOrder...)
	s.regMu.RUnlock()
	for _, id := range ids {
		s.regMu.RLock()
		v := s.versions[id]
		invalid := v != nil && v.State != VersionInvalid && v.AnchorSeq > s.lastDataSeq.Load()
		anchor := uint64(0)
		if v != nil {
			anchor = v.AnchorSeq
		}
		s.regMu.RUnlock()
		if !invalid {
			continue
		}
		reason := fmt.Sprintf("recovery gap: version anchor data seq %d exceeds trusted boundary %d", anchor, s.lastDataSeq.Load())
		rep.InvalidVersions = append(rep.InvalidVersions, id)
		ev := versionEvent{Type: "invalidate", ID: id, AnchorSeq: anchor, State: int(VersionInvalid), Reason: reason, At: time.Now()}
		payload := marshalJSON(ev)
		frame := encodeFrame(frameKindVersion, 0, payload)
		if s.ledgerWal != nil {
			_ = s.ledgerWal.appendFrame(frame, !s.opts.DisableFsync)
		}
		s.applyVersionEvent(ev, false)
	}
}

// publishManifestLocked atomically writes the current manifest. The caller
// must hold s.mu.
func (s *Store) publishManifestLocked() error {
	payload := marshalJSON(s.manifest)
	frame := encodeFrame(frameKindManifest, s.manifest.CheckpointSeq, payload)
	tmp := manifestPath(s.dir) + segmentTmpSuffix
	f, err := os.OpenFile(tmp, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(frame); err != nil {
		_ = f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if !s.opts.DisableFsync {
		if err := f.Sync(); err != nil {
			_ = f.Close()
			_ = os.Remove(tmp)
			return err
		}
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, manifestPath(s.dir)); err != nil {
		return err
	}
	syncDir(s.dir)
	if s.opts.CrashHook != nil {
		if err := s.opts.CrashHook(StageManifest); err != nil {
			return err
		}
	}
	return nil
}
