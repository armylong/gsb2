package archive

import (
	"errors"
	"time"
)

// Excerpt is one published interview excerpt. ID identifies the excerpt,
// IntervieweeID identifies whose consent covers it. Retractions match only on
// IntervieweeID: a shared name or identical body text belonging to another
// interviewee stays visible.
type Excerpt struct {
	ID              int64  `json:"id"`
	IntervieweeID   int64  `json:"interviewee_id"`
	IntervieweeName string `json:"interviewee_name"`
	Group           string `json:"group"`
	Text            string `json:"text"`
}

// GroupCount is one group summary entry.
type GroupCount struct {
	Group string `json:"group"`
	Count int64  `json:"count"`
}

// SegmentMeta describes one immutable on-disk segment. It is the durable
// record shared by the WAL, checkpoints, and the segment footer.
//
// Version is the publish batch that created the segment, or for a compacted
// base segment the highest source version it absorbed. A view for version V is
// the ordered concatenation of every segment with Version <= V.
//
// Count bytes: Count/GroupCounts describe all records in the file;
// RetractedCounts describe records whose interviewee was already withdrawn when
// the counts were last written. A visible summary is Count - Retracted.
type SegmentMeta struct {
	SegID           int64    `json:"seg_id"`
	Version         uint64   `json:"version"`
	Count           int64    `json:"count"`
	Groups          []string `json:"groups"`
	GroupCounts     []int64  `json:"group_counts"`
	RetractedCounts []int64  `json:"retracted_counts"`
	MinID           int64    `json:"min_id"`
	MaxID           int64    `json:"max_id"`
	MinOrder        int64    `json:"min_order"`
	MaxOrder        int64    `json:"max_order"`
	DataStart       int64    `json:"data_start"`
	DataEnd         int64    `json:"data_end"`
	IdxOff          int64    `json:"idx_off"`
	IdxCount        int64    `json:"idx_count"`
	IvcOff          int64    `json:"ivc_off"`
	IvcCount        int64    `json:"ivc_count"`
	SeekOff         int64    `json:"seek_off"`
	SeekCount       int64    `json:"seek_count"`
	FileSize        int64    `json:"file_size"`
	CreatedUnix     int64    `json:"created_unix,omitempty"`
	BizID           string   `json:"biz_id,omitempty"`
}

func (m *SegmentMeta) clone() *SegmentMeta {
	if m == nil {
		return nil
	}
	c := *m
	c.Groups = append([]string(nil), m.Groups...)
	c.GroupCounts = append([]int64(nil), m.GroupCounts...)
	c.RetractedCounts = append([]int64(nil), m.RetractedCounts...)
	return &c
}

func (m *SegmentMeta) cloneCounts() *SegmentMeta {
	c := *m
	c.RetractedCounts = append([]int64(nil), m.RetractedCounts...)
	return &c
}

func (m *SegmentMeta) groupIndex(name string) (int, bool) {
	for i, g := range m.Groups {
		if g == name {
			return i, true
		}
	}
	return 0, false
}

func (m *SegmentMeta) visibleTotal() int64 {
	var n int64
	for i, c := range m.GroupCounts {
		if i < len(m.RetractedCounts) {
			c -= m.RetractedCounts[i]
		}
		if c > 0 {
			n += c
		}
	}
	return n
}

func (m *SegmentMeta) visibleGroups(dst []GroupCount) []GroupCount {
	for i, g := range m.Groups {
		c := m.GroupCounts[i]
		if i < len(m.RetractedCounts) {
			c -= m.RetractedCounts[i]
		}
		if c > 0 {
			dst = append(dst, GroupCount{Group: g, Count: c})
		}
	}
	return dst
}

// VersionView is the catalog and summary for one version at one snapshot.
type VersionView struct {
	Version     uint64       `json:"version"`
	Total       int64        `json:"total"`
	Groups      []GroupCount `json:"groups"`
	Segments    int          `json:"segments"`
	MaxOrder    int64        `json:"max_order"`
	CreatedUnix int64        `json:"created_unix,omitempty"`
	Expired     bool         `json:"expired,omitempty"`
}

// Page is one page of excerpts plus a content-based continuation cursor.
type Page struct {
	Version      uint64    `json:"version"`
	Items        []Excerpt `json:"items"`
	NextCursor   string    `json:"next_cursor,omitempty"`
	HasMore      bool      `json:"has_more"`
	VisibleTotal int64     `json:"visible_total"`
}

// Cursor pins the version and the last order already delivered. Continuation
// does not depend on hidden rows, so retractions between pages can neither
// duplicate nor skip still-visible unread excerpts.
type Cursor struct {
	Version uint64 `json:"v"`
	Order   int64  `json:"o"`
}

var (
	ErrNotFound       = errors.New("not found")
	ErrVersionUnknown = errors.New("version unknown")
	ErrVersionExpired = errors.New("version expired")
	ErrConflict       = errors.New("business id reused for a different operation")
	ErrClosed         = errors.New("store closed")
	ErrBadCursor      = errors.New("invalid cursor")
	ErrBadRequest     = errors.New("bad request")
	ErrReadOnly       = errors.New("store opened read only")
)

// RetractionResult is stable for a repeated business id.
type RetractionResult struct {
	BizID          string `json:"biz_id"`
	RequestedCount int    `json:"requested_count"`
	NewlyHidden    int64  `json:"newly_hidden"`
	Idempotent     bool   `json:"idempotent"`
}

// PublishResult is stable for a repeated business id.
type PublishResult struct {
	BizID      string `json:"biz_id"`
	Version    uint64 `json:"version"`
	Count      int64  `json:"count"`
	Idempotent bool   `json:"idempotent"`
}

// Stats is lightweight runtime information.
type Stats struct {
	Directory     string `json:"directory"`
	LatestVersion uint64 `json:"latest_version"`
	MinRetained   uint64 `json:"min_retained"`
	Segments      int    `json:"segments"`
	BaseSegments  int    `json:"base_segments"`
	Retracted     int    `json:"retracted_interviewees"`
	Orders        int64  `json:"next_order"`
	WALBytes      int64  `json:"wal_bytes"`
}

type opKind uint8

const (
	opPublish opKind = 1
	opRetract opKind = 2
	opMerge   opKind = 3
)

func (k opKind) String() string {
	switch k {
	case opPublish:
		return "publish"
	case opRetract:
		return "retract"
	case opMerge:
		return "merge"
	}
	return "unknown"
}

type segDelta struct {
	SegID       int64   `json:"seg_id"`
	GroupCounts []int64 `json:"group_counts"`
}

type dedupEntry struct {
	BizID     string
	Kind      opKind
	Digest    uint64
	Version   uint64
	Count     int64
	Hidden    int64
	Requested int
}

func nowUnix() int64 { return time.Now().Unix() }
