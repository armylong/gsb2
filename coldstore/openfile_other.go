//go:build !(darwin || linux || freebsd)

package coldstore

import "os"

// releaseReadLock 在不支持显式 flock 解锁的平台上为空操作。
// 这些平台上只读句柄保留 bbolt 的默认共享锁语义。
func releaseReadLock(_ *os.File) error { return nil }
