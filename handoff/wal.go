package handoff

import (
	"os"
	"sync"
)

// walFile 是 append-only 记录段的写入器。写入在 Store 锁内进行；fsync 由后台
// 提交通道在锁外执行，从而多个写事务共享一次 fsync。
type walFile struct {
	mu      sync.Mutex
	f       *os.File
	path    string
	written int64
	closed  bool
}

func openWAL(path string) (*walFile, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, err
	}
	st, err := f.Stat()
	if err != nil {
		f.Close()
		return nil, err
	}
	return &walFile{f: f, path: path, written: st.Size()}, nil
}

func (w *walFile) append(rec []byte) error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return ErrClosed
	}
	if _, err := w.f.Write(rec); err != nil {
		return err
	}
	w.written += int64(len(rec))
	return nil
}

// sync 把所有已写入的字节 fsync 到盘并返回。
func (w *walFile) sync() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return ErrClosed
	}
	return w.f.Sync()
}

func (w *walFile) size() int64 {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.written
}

// reset 就地把段截断为空。调用方须保证没有并发追加（Store 持锁调用）。
//
// 用 ftruncate 而不是 remove+create：同一 inode 的目录项不变，避免"删除未持久、
// 新建未持久"导致的目录项歧义；截断本身由随后的 fsync 持久化。若崩溃发生在
// fsync 之前，重开看到的是旧段（记录 <= 快照事务号，会被跳过）或空段，两者都
// 与已持久化的快照一致。
func (w *walFile) reset() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return ErrClosed
	}
	if err := w.f.Sync(); err != nil {
		return err
	}
	if err := w.f.Truncate(0); err != nil {
		return err
	}
	if err := w.f.Sync(); err != nil {
		return err
	}
	w.written = 0
	return nil
}

func (w *walFile) close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return nil
	}
	err := w.f.Sync()
	w.closed = true
	if cerr := w.f.Close(); err == nil {
		err = cerr
	}
	return err
}
