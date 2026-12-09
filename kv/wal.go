package kv

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

// 磁盘文件布局（dir 目录下）：
//
//	000001.seg, 000002.seg, ...   只追加的 WAL 分段，编号单调递增
//	000003.snap, ...              后台压缩生成的快照（内容为 snapPut/snapDel 帧）
//	*.tmp                         压缩中途的临时文件，启动时一律删除
//
// 所有文件只追加；分段滚动后旧段不可变，只有活动段会被写入和（恢复时）截断。

const (
	segSuffix  = ".seg"
	snapSuffix = ".snap"
	tmpSuffix  = ".tmp"
)

func segPath(dir string, id uint64) string {
	return filepath.Join(dir, fmt.Sprintf("%020d%s", id, segSuffix))
}

func snapPath(dir string, id uint64) string {
	return filepath.Join(dir, fmt.Sprintf("%020d%s", id, snapSuffix))
}

func tmpSnapPath(dir string, id uint64) string {
	return filepath.Join(dir, fmt.Sprintf("%020d%s", id, tmpSuffix))
}

// listNumbered 列出 dir 下具有指定后缀的文件，按文件名中的编号升序返回 (id, path)。
func listNumbered(dir, suffix string) ([]numberedFile, error) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var out []numberedFile
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || filepath.Ext(name) != suffix {
			continue
		}
		var id uint64
		if _, err := fmt.Sscanf(name, "%020d"+suffix, &id); err != nil {
			continue // 不属于本引擎命名规范的文件直接忽略
		}
		out = append(out, numberedFile{id: id, path: filepath.Join(dir, name)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].id < out[j].id })
	return out, nil
}

type numberedFile struct {
	id   uint64
	path string
}

// removeTmpFiles 清理所有未完成的压缩临时文件（进程可能在 rename 前被杀）。
func removeTmpFiles(dir string) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() && filepath.Ext(e.Name()) == tmpSuffix {
			if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
				return err
			}
		}
	}
	return nil
}

// fsyncDir 对目录本身做 fsync，保证 rename / unlink 等元数据变更落盘。
func fsyncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	err = d.Sync()
	closeErr := d.Close()
	if err != nil {
		return err
	}
	return closeErr
}

// wal 管理活动 WAL 分段。所有写操作由单一协调 goroutine 串行执行，
// 因此内部的 mu 只用于保护 rotate 与 append 之间的文件切换。
type wal struct {
	dir        string
	mu         sync.Mutex
	active     *os.File
	activeID   uint64
	activeSize int64
	maxSegSize int64
	// allocID 是全库唯一的文件编号分配器（段与快照共用），保证文件名编号
	// 全局单调、永不跨后缀撞号。
	allocID func() uint64
}

func openWAL(dir string, maxSegSize int64, allocID func() uint64) (*wal, error) {
	segs, err := listNumbered(dir, segSuffix)
	if err != nil {
		return nil, err
	}
	w := &wal{dir: dir, maxSegSize: maxSegSize, allocID: allocID}
	if len(segs) == 0 {
		// 全新库：从分配器取首个编号，与快照编号空间统一。
		w.activeID = allocID()
	} else {
		w.activeID = segs[len(segs)-1].id
	}
	f, err := os.OpenFile(segPath(dir, w.activeID), os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	w.active = f
	w.activeSize = st.Size()
	return w, nil
}

// append 写入一帧并按需 fsync。调用方为单一协调 goroutine。
func (w *wal) append(frame []byte, sync bool) error {
	return w.appendBatch([][]byte{frame}, sync)
}

// appendBatch 一次 writev 风格地连续写入多帧，最后统一做一次 fsync。
// 组提交路径用它把整批事务的帧合并，显著降低 fsync 次数。
func (w *wal) appendBatch(frames [][]byte, sync bool) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	total := 0
	for _, f := range frames {
		total += len(f)
	}
	buf := make([]byte, 0, total)
	for _, f := range frames {
		buf = append(buf, f...)
	}
	if _, err := w.active.Write(buf); err != nil {
		return err
	}
	w.activeSize += int64(total)
	if sync {
		if err := w.active.Sync(); err != nil {
			return err
		}
	}
	return nil
}

// maybeRotate 在活动段达到阈值时滚动到下一个分段，返回新活动段 id（未滚动返回 0）。
func (w *wal) maybeRotate() (uint64, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.activeSize < w.maxSegSize {
		return 0, nil
	}
	return w.rotateLocked()
}

// rotate 强制滚动（压缩流程使用），返回新活动段 id。
func (w *wal) rotate() (uint64, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.rotateLocked()
}

// rotateLocked 执行实际滚动，调用方需持有 w.mu。新段编号取自全局分配器。
func (w *wal) rotateLocked() (uint64, error) {
	if err := w.active.Sync(); err != nil {
		return 0, err
	}
	if err := w.active.Close(); err != nil {
		return 0, err
	}
	w.activeID = w.allocID()
	f, err := os.OpenFile(segPath(w.dir, w.activeID), os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o644)
	if err != nil {
		return 0, err
	}
	w.active = f
	w.activeSize = 0
	return w.activeID, fsyncDir(w.dir)
}

func (w *wal) activeFileID() uint64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.activeID
}

func (w *wal) close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.active == nil {
		return nil
	}
	err := w.active.Sync()
	closeErr := w.active.Close()
	w.active = nil
	if err != nil {
		return err
	}
	return closeErr
}
