package archive

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

type versionState struct {
	Version     uint64  `json:"version"`
	CreatedUnix int64   `json:"created_unix"`
	Cumulative  []int64 `json:"cumulative"`
}

type dedupRecord struct {
	BizID     string `json:"biz_id"`
	Kind      string `json:"kind"`
	Digest    uint64 `json:"digest"`
	Version   uint64 `json:"version,omitempty"`
	Count     int64  `json:"count,omitempty"`
	Hidden    int64  `json:"hidden,omitempty"`
	Requested int    `json:"requested,omitempty"`
}

type checkpointState struct {
	Format      string         `json:"format"`
	Seq         uint64         `json:"seq"`
	WALID       int            `json:"wal_id"`
	WALOffset   int64          `json:"wal_offset"`
	NextVersion uint64         `json:"next_version"`
	NextOrder   int64          `json:"next_order"`
	NextSegID   int64          `json:"next_seg_id"`
	Segments    []*SegmentMeta `json:"segments"`
	Versions    []versionState `json:"versions"`
	Groups      []string       `json:"groups"`
	Retracted   []int64        `json:"retracted"`
	Dedup       []dedupRecord  `json:"dedup"`
}

func checkpointPath(dir string) string { return filepath.Join(dir, "checkpoint.json") }

func loadCheckpoint(dir string) (*checkpointState, error) {
	b, err := os.ReadFile(checkpointPath(dir))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var cp checkpointState
	if err := json.Unmarshal(b, &cp); err != nil {
		return nil, fmt.Errorf("checkpoint decode: %w", err)
	}
	if cp.Format != "ohist-checkpoint-v1" {
		return nil, fmt.Errorf("checkpoint format %q", cp.Format)
	}
	for _, s := range cp.Segments {
		if len(s.Groups) != len(s.GroupCounts) || len(s.Groups) != len(s.RetractedCounts) {
			return nil, fmt.Errorf("checkpoint segment %d has inconsistent groups", s.SegID)
		}
	}
	return &cp, nil
}

// writeCheckpoint writes atomically: a crash mid-write leaves the previous
// checkpoint intact and recovery replays from the previous WAL offset.
func writeCheckpoint(dir string, cp *checkpointState) error {
	cp.Format = "ohist-checkpoint-v1"
	b, err := json.Marshal(cp)
	if err != nil {
		return err
	}
	tmp := checkpointPath(dir) + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(b); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, checkpointPath(dir)); err != nil {
		os.Remove(tmp)
		return err
	}
	return syncDir(dir)
}
