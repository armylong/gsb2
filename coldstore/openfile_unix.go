//go:build darwin || linux || freebsd

package coldstore

import (
	"os"
	"syscall"
)

// releaseReadLock 释放只读 db 底层文件 fd 上的 flock。
//
// 背景：bbolt 只读打开会对文件加共享锁（LOCK_SH），写打开需要排他锁（LOCK_EX），
// 二者互斥，会导致长期打开的只读查询进程阻塞写进程。只读事务只经 mmap 读取
// 已落盘页，而 bbolt 的 COW 保证写事务永远改写新页、不原地改读者映射的旧页，
// 因此只读句柄不持锁是安全的；需要互斥的两个写句柄仍正常持有排他锁。
//
// 调用时机：bolt.Open 成功（已完成 LOCK_SH）之后立即 LOCK_UN。
func releaseReadLock(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}
