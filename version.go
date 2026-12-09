package lsm

// Version is an immutable multilevel file set. New versions are produced
// functionally on flush/compaction install; snapshots pin the exact version
// they captured.
type Version struct {
	levels [][]*sstFile
}

func newVersion(maxLevels int) *Version {
	return &Version{levels: make([][]*sstFile, maxLevels)}
}

func (v *Version) pin() {
	for _, lvl := range v.levels {
		for _, f := range lvl {
			f.retain()
		}
	}
}

func (v *Version) unpin() {
	for _, lvl := range v.levels {
		for _, f := range lvl {
			f.release()
		}
	}
}

func (v *Version) fileCount() int {
	n := 0
	for _, lvl := range v.levels {
		n += len(lvl)
	}
	return n
}

func (v *Version) totalBytes() int64 {
	var n int64
	for _, lvl := range v.levels {
		for _, f := range lvl {
			n += f.meta.Size
		}
	}
	return n
}

// withAdded returns a copy of v with f appended to the given level. The
// caller owns pin accounting: the returned version must be pinned once when
// installed.
func (v *Version) withAdded(level int, f *sstFile) *Version {
	nv := newVersion(len(v.levels))
	for i := range v.levels {
		nv.levels[i] = append([]*sstFile(nil), v.levels[i]...)
	}
	if level >= len(nv.levels) {
		level = len(nv.levels) - 1
	}
	nv.levels[level] = append(nv.levels[level], f)
	return nv
}

// withEdit returns a copy with removed IDs deleted and added files inserted
// at their meta.Level.
func (v *Version) withEdit(added []*sstFile, removed map[uint64]bool) *Version {
	nv := newVersion(len(v.levels))
	for li := range v.levels {
		for _, f := range v.levels[li] {
			if removed != nil && removed[f.meta.ID] {
				continue
			}
			nv.levels[li] = append(nv.levels[li], f)
		}
	}
	for _, f := range added {
		lvl := f.meta.Level
		if lvl >= len(nv.levels) {
			lvl = len(nv.levels) - 1
		}
		if lvl < 0 {
			lvl = 0
		}
		nv.levels[lvl] = append(nv.levels[lvl], f)
	}
	return nv
}
