package archive

import (
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

func opKindFromString(s string) opKind {
	switch s {
	case "publish":
		return opPublish
	case "retract":
		return opRetract
	case "merge":
		return opMerge
	}
	return 0
}

func kindFromString(s string) opKind { return opKindFromString(s) }

func (k opKind) string() string { return k.String() }

func parseSegName(name string) (int64, bool) {
	if !strings.HasSuffix(name, ".seg") {
		return 0, false
	}
	n, err := strconv.ParseInt(strings.TrimSuffix(name, ".seg"), 10, 64)
	if err != nil {
		return 0, false
	}
	return n, true
}

// retiredSegPath returns where a merged-away source segment is moved once no
// state references it. It is removed lazily by fileRef.
func retiredSegPath(dir string, segID int64) string {
	return filepath.Join(dir, "retired", strconv.FormatInt(segID, 10)+".seg")
}

// retireFile schedules removal of a segment source after all readers release
// it. It must be called only after the new state (without the source) has been
// published; safeRetire installs the finalizer on the old ref.
func (s *Store) retireFile(meta *SegmentMeta) {
	ref, ok := s.refs[meta.SegID]
	if !ok {
		return
	}
	ref.retired.Store(true)
	// Drop the store's own reference. If no state/scan still holds it, the
	// file is removed immediately; otherwise the last release unlinks it.
	delete(s.refs, meta.SegID)
	ref.release()
}

func (s *Store) retireRemovedSources(removed []*storedSeg) {
	for _, st := range removed {
		if _, still := s.segByID[st.meta.SegID]; still {
			continue
		}
		ref, ok := s.refs[st.meta.SegID]
		if !ok {
			continue
		}
		ref.retired.Store(true)
		delete(s.refs, st.meta.SegID)
		ref.release()
	}
}

func fileExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

var _ = sort.Ints
