package docstore

import (
	"bufio"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// crashHookEnv names the hook fired by a deliberately-killed child process.
// It is used only by the crash-recovery test harness.
const crashHookEnv = "DOCSTORE_CRASH_HOOK"

// SetCrashHook installs a test-only fault point. When point is reached the
// process calls os.Exit immediately (no defers), simulating abrupt power loss.
// Pass an empty point to remove the hook.
func (db *DB) SetCrashHook(point string) {
	db.hooksMu.Lock()
	if point == "" {
		db.crashHook = nil
	} else {
		db.crashHook = func(p string) {
			if p == point {
				os.Exit(99)
			}
		}
	}
	db.hooksMu.Unlock()
}

func (db *DB) fireHook(point string) {
	db.hooksMu.Lock()
	h := db.crashHook
	db.hooksMu.Unlock()
	if h != nil {
		h(point)
	}
}

// recoverAndOpen implements idempotent startup recovery. It is safe to run
// after a crash during any phase of a write, rotation, compaction, or even
// mid-recovery itself: every step below either redoes or ignores prior work.
func (db *DB) recoverAndOpen() error {
	m, err := readManifest(db.dir)
	if err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		// Fresh database (or pre-first-manifest crash). Remove any leftover
		// data files from an interrupted initial rotation, then start clean.
		if err := db.removeOrphans(nil); err != nil {
			return err
		}
		return db.bootstrap()
	}

	// Reconcile the manifest against the directory before replaying. A crash
	// between a WAL rename and the following manifest write leaves the manifest
	// naming a file that no longer exists while the renamed segment sits on
	// disk unreferenced. Rebuild the file list from what is actually present.
	m, err = db.reconcileManifest(m)
	if err != nil {
		return err
	}

	st, validOffset, err := db.replayManifest(m)
	if err != nil {
		return err
	}
	db.state.Store(st)

	// Truncate the active WAL's torn tail so future appends stay contiguous.
	if len(m.Files) > 0 {
		active := m.Files[len(m.Files)-1]
		if err := truncateAt(filepath.Join(db.dir, active), validOffset); err != nil {
			return err
		}
		w, err := openWALWriter(filepath.Join(db.dir, active), !db.opt.NoSync)
		if err != nil {
			return err
		}
		db.wal = w
		db.walName = active
		db.walID = idFromName(active)
	} else {
		// Manifest with no files: create the first WAL.
		if err := db.bootstrap(); err != nil {
			return err
		}
	}
	db.manifest = m

	// Persist the reconciled manifest so the next open starts from a clean
	// root; this also makes recovery itself idempotent if interrupted here.
	if err := writeManifest(db.dir, m); err != nil {
		return err
	}

	// Delete every data/tmp file the manifest does not reference. This is what
	// makes interrupted compactions and rotations leave no accumulating junk.
	if err := db.removeOrphans(m.Files); err != nil {
		return err
	}
	return nil
}

// reconcileManifest rebuilds the ordered replay file list from the data files
// actually present in the directory.
//
// Numeric id order is NOT always replay order: a compaction baseline is
// allocated its id after the active WAL it supersedes, so the baseline can
// have a higher id than logs that must be replayed *after* it. Replay order
// is therefore: checkpoint (baseline) files first, each followed by the
// ordinary WAL segments newer than that baseline. A baseline begins with a
// frameCheckpoint marker; ordinary logs never do. Among same-kind files the
// monotonic id order applies.
func (db *DB) reconcileManifest(m *manifest) (*manifest, error) {
	entries, err := os.ReadDir(db.dir)
	if err != nil {
		return nil, err
	}
	type fileInfo struct {
		name       string
		id         uint64
		checkpoint bool
	}
	var files []fileInfo
	maxID := uint64(0)
	for _, e := range entries {
		name := e.Name()
		if !isDataFile(name) {
			continue
		}
		id := idFromName(name)
		if id > maxID {
			maxID = id
		}
		cp, err := startsWithCheckpoint(filepath.Join(db.dir, name))
		if err != nil {
			return nil, err
		}
		files = append(files, fileInfo{name: name, id: id, checkpoint: cp})
	}
	// Checkpoints first (at most one is reachable after a successful
	// compaction; an interrupted one leaves a single baseline too), then
	// ordinary segments in id order.
	sort.SliceStable(files, func(i, j int) bool {
		if files[i].checkpoint != files[j].checkpoint {
			return files[i].checkpoint
		}
		return files[i].id < files[j].id
	})

	onDisk := make([]string, 0, len(files))
	for _, f := range files {
		onDisk = append(onDisk, f.name)
	}
	nm := &manifest{
		Files:     onDisk,
		ActiveSeq: m.ActiveSeq,
		// NextID must stay ahead of every allocated id, including any file
		// produced by an interrupted rotation/compaction.
		NextID: maxID + 1,
	}
	if m.NextID > nm.NextID {
		nm.NextID = m.NextID
	}
	return nm, nil
}

// startsWithCheckpoint reports whether the first valid frame in the file is a
// checkpoint marker. An empty file or one whose header is torn returns false.
func startsWithCheckpoint(path string) (bool, error) {
	f, err := os.Open(path)
	if err != nil {
		return false, err
	}
	defer f.Close()
	br := bufio.NewReaderSize(f, 64*1024)
	isCP := false
	_, err = scanFrames(br, func(fr frame) error {
		isCP = fr.typ == frameCheckpoint
		return errStopScan
	})
	if errors.Is(err, errStopScan) {
		err = nil
	}
	return isCP, err
}

var errStopScan = errors.New("docstore: stop frame scan")

func (db *DB) bootstrap() error {
	id := uint64(1)
	name := dataFileName(id)
	w, err := openWALWriter(filepath.Join(db.dir, name), !db.opt.NoSync)
	if err != nil {
		return err
	}
	m := &manifest{Files: []string{name}, ActiveSeq: 0, NextID: id + 1}
	if err := writeManifest(db.dir, m); err != nil {
		_ = w.close()
		return err
	}
	db.wal = w
	db.walName = name
	db.walID = id
	db.manifest = m
	db.state.Store(&dbState{})
	return nil
}

// replayManifest walks files in manifest order and applies only fully
// committed transactions. Frames are serialized transaction-by-transaction
// (the WAL has a single writer and rotation happens on txn boundaries), so a
// simple accumulator suffices: mutation frames buffer up; a matching commit
// frame publishes them; end-of-log without a commit means a torn transaction
// and the buffer is dropped. It returns the reconstructed state and the valid
// byte offset of the last (active) file, used to trim its torn tail.
func (db *DB) replayManifest(m *manifest) (*dbState, int64, error) {
	st := &dbState{}
	var acc []dbMutation
	checkpointMode := false
	var lastValidOffset int64

	for fi, name := range m.Files {
		path := filepath.Join(db.dir, name)
		f, err := os.Open(path)
		if err != nil {
			if os.IsNotExist(err) {
				continue // a renamed-away file; harmless
			}
			return nil, 0, err
		}
		offset := int64(0)
		br := bufio.NewReaderSize(f, 64*1024)
		_, scanErr := scanFrames(br, func(fr frame) error {
			offset += int64(frameHeaderSize) + int64(len(fr.payload))
			switch fr.typ {
			case frameCheckpoint:
				// Baseline marker: snapshot puts that follow in this file are
				// authoritative; discard everything reconstructed before.
				r := uReader{b: fr.payload}
				seq, err := r.u64()
				if err != nil {
					return err
				}
				st = &dbState{seq: seq}
				acc = nil
				checkpointMode = true
			case framePut:
				key, body, tags, err := decodePut(fr.payload)
				if err != nil {
					return err
				}
				mu := dbMutation{typ: framePut, key: key, body: body, newTags: tags}
				if checkpointMode {
					st = applyMutations(st, st.seq, []dbMutation{mu})
				} else {
					acc = append(acc, mu)
				}
			case frameDelete:
				key, err := decodeKey(fr.payload)
				if err != nil {
					return err
				}
				acc = append(acc, dbMutation{typ: frameDelete, key: key})
			case frameTagAdd, frameTagRemove:
				key, tag, err := decodeTag(fr.payload)
				if err != nil {
					return err
				}
				acc = append(acc, dbMutation{typ: fr.typ, key: key, tag: tag})
			case frameCommit:
				_, seq, count, err := decodeCommit(fr.payload)
				if err != nil {
					return err
				}
				if uint32(len(acc)) == count {
					st = applyMutations(st, seq, acc)
				}
				// A count mismatch means a torn group; drop those frames.
				acc = nil
				checkpointMode = false
			}
			return nil
		})
		closeErr := f.Close()
		if scanErr != nil {
			return nil, 0, scanErr
		}
		if closeErr != nil {
			return nil, 0, closeErr
		}
		if fi == len(m.Files)-1 {
			lastValidOffset = offset
		}
	}
	return st, lastValidOffset, nil
}

func truncateAt(path string, offset int64) error {
	fi, err := os.Stat(path)
	if err != nil {
		return err
	}
	if fi.Size() == offset {
		return nil
	}
	f, err := os.OpenFile(path, os.O_RDWR, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Truncate(offset)
}

// removeOrphans deletes *.tmp files and any *.log data file not in keep.
func (db *DB) removeOrphans(keep []string) error {
	entries, err := os.ReadDir(db.dir)
	if err != nil {
		return err
	}
	live := make(map[string]struct{}, len(keep))
	for _, f := range keep {
		live[f] = struct{}{}
	}
	for _, e := range entries {
		name := e.Name()
		if name == manifestName {
			continue
		}
		if strings.HasSuffix(name, ".tmp") {
			if err := os.Remove(filepath.Join(db.dir, name)); err != nil && !os.IsNotExist(err) {
				return err
			}
			continue
		}
		if !isDataFile(name) {
			continue
		}
		if _, ok := live[name]; ok {
			continue
		}
		if err := os.Remove(filepath.Join(db.dir, name)); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return syncDir(db.dir)
}

func isDataFile(name string) bool {
	return strings.HasSuffix(name, ".log") && len(name) > 4
}

func idFromName(name string) uint64 {
	base := strings.TrimSuffix(name, ".log")
	var id uint64
	for _, c := range base {
		if c < '0' || c > '9' {
			return 0
		}
		id = id*10 + uint64(c-'0')
	}
	return id
}

// dumpSnapshot writes a full snapshot as put frames (one per live document).
func dumpSnapshot(w *frameFileWriter, s *dbState) error {
	for k, rec := range tAscend(s.primary, nil, nil) {
		if err := w.writeFrame(framePut, encodePut(k, rec.body, rec.tags)); err != nil {
			return err
		}
	}
	return nil
}
