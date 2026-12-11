package catalog

import (
	"fmt"
	"os"
)

// Compaction rewrites the live tree into a brand-new generation file.
//
// It exists so that repeated swaps and deletes do not grow the file without
// bound: each generation carries only the pages reachable from its published
// root. Compaction never touches the old generation; retained versions keep
// reading it until they are retired, and only then is the file removed.
//
// The new file is built, synced, and published exactly like a normal commit;
// a crash at any point leaves the previous generation authoritative and the
// partial file is discarded on the next open.
func (e *Engine) Compact() error {
	e.wmu.Lock()
	defer e.wmu.Unlock()
	if err := e.closedErr(); err != nil {
		return err
	}
	return e.compactLocked()
}

func (e *Engine) maybeCompactLocked() {
	threshold := e.compactAt
	if threshold == 0 {
		threshold = e.cur.pages + 8192
		if threshold < 16384 {
			threshold = 16384
		}
	}
	reclaimable := e.cur.nextPage
	if reclaimable <= threshold {
		return
	}
	_ = e.compactLocked()
}

func (e *Engine) compactLocked() error {
	cur := e.versions[len(e.versions)-1]
	if cur.root == 0 {
		// Nothing to rewrite; drop history by rebuilding an empty generation.
		return nil
	}

	newGen := e.cur.gen + 1
	path := filePath(e.dir, newGen)
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return fmt.Errorf("catalog: compaction cannot create %s: %w", path, err)
	}
	// Leave room for the superblock pair; page ids start at 1 as usual.
	if err := f.Truncate(superSize); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	fr := &fileRef{f: f, gen: newGen}
	// Reserve one reference for the engine's new active file; visibility is
	// only granted after publication.
	fr.refs.Store(1)

	t := &txn{e: e, fr: fr, gen: newGen, next: 1}
	root, live, err := t.rebuild(cur)
	if err != nil {
		fr.refs.Store(0)
		f.Close()
		os.Remove(path)
		return err
	}
	if !e.noSync {
		if err := f.Sync(); err != nil {
			fr.refs.Store(0)
			f.Close()
			os.Remove(path)
			return err
		}
	}
	rec := superRecord{
		seq:      e.cur.seq + 1,
		root:     root,
		nextPage: t.next,
		pages:    live,
		records:  e.cur.records,
		batches:  e.cur.batches,
		opID:     e.cur.opID + 1,
		gen:      newGen,
	}
	// The new file starts with its superblock in slot 0; slot 1 stays empty
	// until the first commit that follows.
	if err := writeSuperAt(f, 0, rec); err != nil {
		fr.refs.Store(0)
		f.Close()
		os.Remove(path)
		return err
	}
	if !e.noSync {
		if err := f.Sync(); err != nil {
			fr.refs.Store(0)
			f.Close()
			os.Remove(path)
			return err
		}
	}

	old := e.files[e.cur.gen]
	e.fmu.Lock()
	e.files[newGen] = fr
	e.fmu.Unlock()
	e.cur = rec
	e.supSlot = 0
	e.activeGen.Store(newGen)
	e.rmu.Lock()
	e.installVersionLocked()
	e.rmu.Unlock()
	e.compactions.Add(1)
	if old != nil {
		e.releaseFileRef(old)
	}
	if !e.noSync {
		e.syncDir()
	}
	_ = e.hit(StagePublished)
	return nil
}

// rebuild copies every live entry of the source version into the txn's file,
// returning the new root and the number of pages written.
func (t *txn) rebuild(v *Version) (uint64, uint64, error) {
	it, err := v.scan(nil, nil)
	if err != nil {
		return 0, 0, err
	}
	var entries []leafEntry
	for {
		key, val, ok, err := it.Next()
		if err != nil {
			return 0, 0, err
		}
		if !ok {
			break
		}
		entries = append(entries, leafEntry{key: append([]byte(nil), key...), val: append([]byte(nil), val...)})
	}
	refs, err := t.buildLeaves(entries)
	if err != nil {
		return 0, 0, err
	}
	root, err := t.packToRoot(refs, 1)
	if err != nil {
		return 0, 0, err
	}
	return root, uint64(t.wrote), nil
}
