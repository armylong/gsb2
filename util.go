package milllog

import (
	"os"
	"sort"
	"syscall"
)

// maxFrameLen 是单个批次帧的硬上限（默认由 Options.MaxBatchBytes 控制，
// 这里只做文件格式层面的防御性限制）。
const maxFrameLen = 1 << 30 // 1GiB

func syncFile(f *os.File) error {
	return f.Sync()
}

// syncDir 保证目录内的新建/改名/删除条目落盘。
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

// fileLock 是进程级排他锁，防止两个进程同时打开同一个日志目录。
type fileLock struct {
	f *os.File
}

func acquireFileLock(dir string) (*fileLock, error) {
	path := dir + string(os.PathSeparator) + "lock"
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		return nil, err
	}
	return &fileLock{f: f}, nil
}

func (l *fileLock) release() error {
	if l == nil || l.f == nil {
		return nil
	}
	_ = syscall.Flock(int(l.f.Fd()), syscall.LOCK_UN)
	return l.f.Close()
}

func sortStrings(s []string) { sort.Strings(s) }

func sortU64(s []uint64) {
	sort.Slice(s, func(i, j int) bool { return s[i] < s[j] })
}
