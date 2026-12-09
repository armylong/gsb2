package lsm

import (
	"os"
	"path/filepath"
	"sort"
)

// ExportSnapshot writes a self-contained, openable database directory at dst
// containing exactly the logical state visible in snap. The source database
// keeps serving writes and background compaction: snap pins every source
// file/memtable it scans, and the export is built as fresh SSTables in a
// staging directory which is atomically renamed into place.
//
// dst must not exist. The returned sequence is snap.Seq(); the exported
// instance's sequence space starts after it.
func (db *DB) ExportSnapshot(dst string) (uint64, error) {
	snap, err := db.NewSnapshot()
	if err != nil {
		return 0, err
	}
	defer snap.Close()
	if err := db.ExportSnapshotTo(dst, snap); err != nil {
		return 0, err
	}
	return snap.Seq(), nil
}

// ExportSnapshotTo exports the exact view of an existing snapshot. The
// snapshot must remain open for the duration of the call.
func (db *DB) ExportSnapshotTo(dst string, snap *Snapshot) error {
	if snap == nil {
		return ErrInvalidBatch
	}
	if _, err := os.Stat(dst); err == nil {
		return ErrExportExists
	} else if !os.IsNotExist(err) {
		return err
	}

	stage := dst + ".stage"
	if err := os.RemoveAll(stage); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(stage, "cf"), 0o755); err != nil {
		return err
	}

	man, err := openManifest(filepath.Join(stage, manifestName))
	if err != nil {
		return err
	}
	// Empty WAL: the exported SSTables already contain the full state.
	walF, err := os.OpenFile(filepath.Join(stage, walName), os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		_ = man.close()
		return err
	}
	if err := walF.Sync(); err != nil {
		_ = walF.Close()
		_ = man.close()
		return err
	}
	_ = walF.Close()

	names := make([]string, 0, len(snap.views))
	for n := range snap.views {
		names = append(names, n)
	}
	sort.Strings(names)

	type cfExport struct {
		cfID   uint64
		meta   FileMeta
		hasAny bool
	}
	exports := make([]cfExport, 0, len(names))
	var fileID uint64

	for _, name := range names {
		view := snap.views[name]
		cfID := view.cf.id
		cfDirPath := cfDir(stage, cfID)
		if err := os.MkdirAll(cfDirPath, 0o755); err != nil {
			_ = man.close()
			return err
		}
		fileID++
		finalPath := sstPath(stage, cfID, fileID)
		tmpPath := finalPath + ".tmp"
		w, err := newSSTWriter(tmpPath)
		if err != nil {
			_ = man.close()
			return err
		}
		it, err := snap.NewIterator(name)
		if err != nil {
			w.f.Close()
			_ = man.close()
			return err
		}
		count := 0
		for it.Valid() {
			if !it.Deleted() {
				// Rewrite at the snapshot sequence so the clone's ordering and
				// sequence space are well-defined.
				ik := makeInternalKey(it.Key(), snap.Seq(), kindValue)
				if err := w.add(ik, it.Value()); err != nil {
					it.Close()
					w.f.Close()
					_ = man.close()
					return err
				}
				count++
			}
			it.Next()
		}
		if err := it.Err(); err != nil {
			it.Close()
			w.f.Close()
			_ = man.close()
			return err
		}
		it.Close()
		meta, err := w.finish(fileID, cfID, 0)
		if err != nil {
			_ = man.close()
			return err
		}
		if err := renameSync(tmpPath, finalPath, cfDirPath); err != nil {
			_ = man.close()
			return err
		}
		exports = append(exports, cfExport{cfID: cfID, meta: meta, hasAny: count > 0})
	}

	// Metadata: create all CFs first, then their version edits.
	for _, n := range names {
		view := snap.views[n]
		if err := man.append(manRecord{Cmd: manCreateCF, CFID: view.cf.id, Name: n}); err != nil {
			_ = man.close()
			return err
		}
	}
	for _, e := range exports {
		if err := man.append(manRecord{Cmd: manVersion, CFID: e.cfID, Added: []FileMeta{e.meta}}); err != nil {
			_ = man.close()
			return err
		}
	}
	if err := man.close(); err != nil {
		return err
	}
	if err := syncDir(stage); err != nil {
		return err
	}
	// Atomic publication of the whole snapshot directory.
	if err := os.Rename(stage, dst); err != nil {
		return err
	}
	if parent := filepath.Dir(dst); parent != "" {
		_ = syncDir(parent)
	}
	return nil
}
