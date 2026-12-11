package rigging

import (
	"encoding/json"
	"fmt"
	"hash/crc32"
	"os"
	"path/filepath"
	"sort"
)

// Checkpoint and manifest files let recovery skip already-compacted history:
//
//	ckp-XXXXXXXX.ckp   live bookings as of a sequence, CRC-framed
//	manifest.json      seq, active checkpoint, live segments, WAL generation
//
// Both are written to a temp file, fsynced, then atomically renamed; the
// directory is fsynced afterwards. Recovery trusts exactly the files the
// manifest names and removes strays left by an interrupted cleanup.

type ckpBooking struct {
	Key      string // zone\x00point
	ReqID    string
	Start    int64
	End      int64
	AddedSeq uint64
}

type checkpoint struct {
	Seq      uint64
	Bookings []ckpBooking
}

func checkpointPath(dir string, id uint64) string {
	return filepath.Join(dir, fmt.Sprintf("ckp-%08d.ckp", id))
}

func writeCheckpoint(dir string, id uint64, ckp *checkpoint) (string, error) {
	buf := make([]byte, 0, 4096)
	buf = appendU64(buf, ckp.Seq)
	buf = appendU32(buf, uint32(len(ckp.Bookings)))
	for _, b := range ckp.Bookings {
		buf = appendStr(buf, b.Key)
		buf = appendStr(buf, b.ReqID)
		buf = appendU64(buf, uint64(b.Start))
		buf = appendU64(buf, uint64(b.End))
		buf = appendU64(buf, b.AddedSeq)
	}
	frame := make([]byte, 0, len(buf)+4)
	frame = appendU32(frame, crc32.ChecksumIEEE(buf))
	frame = append(frame, buf...)

	final := checkpointPath(dir, id)
	tmp := final + ".tmp"
	if err := writeFileAtomic(dir, tmp, final, frame); err != nil {
		return "", err
	}
	return final, nil
}

func readCheckpoint(path string) (*checkpoint, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	if len(raw) < 4 {
		return nil, errCorrupt
	}
	crc := uint32(raw[0])<<24 | uint32(raw[1])<<16 | uint32(raw[2])<<8 | uint32(raw[3])
	body := raw[4:]
	if crc32.ChecksumIEEE(body) != crc {
		return nil, errCorrupt
	}
	d := &decoder{buf: body}
	ckp := &checkpoint{Seq: d.u64()}
	n := d.u32()
	if d.err == nil && n > 1<<24 {
		d.err = errCorrupt
	}
	for i := uint32(0); i < n && d.err == nil; i++ {
		b := ckpBooking{
			Key:      d.str(),
			ReqID:    d.str(),
			Start:    int64(d.u64()),
			End:      int64(d.u64()),
			AddedSeq: d.u64(),
		}
		ckp.Bookings = append(ckp.Bookings, b)
	}
	if d.err != nil {
		return nil, d.err
	}
	return ckp, nil
}

type manifest struct {
	Seq        uint64   `json:"seq"`
	CkpSeq     uint64   `json:"ckpSeq"`     // WAL records with seq <= CkpSeq are covered by the checkpoint
	Checkpoint string   `json:"checkpoint"` // base name, "" if none
	Segments   []string `json:"segments"`   // base names, newest first
	WALGen     int      `json:"walGen"`     // active WAL generation
	FileID     uint64   `json:"fileID"`     // next file id for segments/checkpoints
}

func manifestPath(dir string) string { return filepath.Join(dir, "manifest.json") }

func writeManifest(dir string, m *manifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	final := manifestPath(dir)
	tmp := final + ".tmp"
	return writeFileAtomic(dir, tmp, final, raw)
}

func readManifest(dir string) (*manifest, error) {
	raw, err := os.ReadFile(manifestPath(dir))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var m manifest
	if err := json.Unmarshal(raw, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

// writeFileAtomic writes data to tmp, fsyncs, renames to final, fsyncs dir.
func writeFileAtomic(dir, tmp, final string, data []byte) error {
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, final); err != nil {
		return err
	}
	return fsyncDir(dir)
}

func fsyncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// removeStrays deletes WAL/segment/checkpoint files that are not referenced
// by the manifest — leftovers from a cleanup that crashed midway.
func removeStrays(dir string, keep map[string]bool) error {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range ents {
		name := e.Name()
		if keep[name] {
			continue
		}
		if isStoreFile(name) {
			_ = os.Remove(filepath.Join(dir, name))
		}
	}
	return nil
}

func isStoreFile(name string) bool {
	for _, pre := range []string{"wal-", "rcpt-", "ckp-"} {
		if len(name) > len(pre) && name[:len(pre)] == pre {
			return true
		}
	}
	return false
}

var _ = sort.Strings
