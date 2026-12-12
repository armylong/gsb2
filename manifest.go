package milllog

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
)

// manifest 是段文件清单（优化/加速恢复用，不是唯一权威——
// 日志段本身可独立扫描重建）。通过 临时文件+rename 原子发布。
type manifestEntry struct {
	ID     uint64 `json:"id"`
	MinSeq uint64 `json:"min_seq"`
	MaxSeq uint64 `json:"max_seq"`
	Size   int64  `json:"size"`
	Active bool   `json:"active"`
}

type manifest struct {
	Version int `json:"version"`
	// NextSeq/NextID 仅作可观测信息；恢复时不读取它们，而是通过扫描
	// 磁盘上段文件的实际最大序号/ID 重建（见 recoverSegments），因此
	// 清单落后或丢失都不会导致序号或段 ID 复用。
	NextSeq uint64          `json:"next_seq"`
	NextID  uint64          `json:"next_id"`
	Entries []manifestEntry `json:"entries"`
}

const manifestVersion = 1

func manifestPath(dir string) string    { return filepath.Join(dir, "manifest.json") }
func manifestTmpPath(dir string) string { return filepath.Join(dir, "manifest.json.tmp") }

func writeManifest(dir string, m *manifest) error {
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	tmp := manifestTmpPath(dir)
	f, err := os.OpenFile(tmp, os.O_RDWR|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := syncFile(f); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, manifestPath(dir)); err != nil {
		return err
	}
	return syncDir(dir)
}

func readManifest(dir string) (*manifest, error) {
	data, err := os.ReadFile(manifestPath(dir))
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var m manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, nil // 损坏的清单不致命，按目录重建
	}
	if m.Version != manifestVersion {
		return nil, nil
	}
	return &m, nil
}

// discoverSegments 扫描目录，返回所有段文件的 ID（来自文件名）。
func discoverSegments(dir string) ([]uint64, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var ids []uint64
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".log") {
			continue
		}
		stem := strings.TrimSuffix(name, ".log")
		id, ok := parseHexName(stem)
		if !ok {
			continue
		}
		ids = append(ids, id)
	}
	return ids, nil
}

// cleanupOrphans 删除不属于活动清单的临时文件与孤儿文件。
// live 为当前保留段的 ID 集合。
func cleanupOrphans(dir string, live map[uint64]bool) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() {
			continue
		}
		switch {
		case name == "manifest.json.tmp" || name == "groups.snap.tmp":
			if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		case strings.HasSuffix(name, ".log.merge") || strings.HasSuffix(name, ".idx.merge"):
			// 未完成的合并临时文件：直接丢弃。
			if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		case strings.HasSuffix(name, ".log") || strings.HasSuffix(name, ".idx"):
			ext := filepath.Ext(name)
			stem := strings.TrimSuffix(name, ext)
			id, ok := parseHexName(stem)
			if !ok {
				continue
			}
			if !live[id] {
				if err := os.Remove(filepath.Join(dir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
					return err
				}
			}
		}
	}
	return syncDir(dir)
}
