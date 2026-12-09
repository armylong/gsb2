package kv

import "errors"

// 对外暴露的哨兵错误。
var (
	// ErrConflict 表示写写冲突：当前事务读取过的某个键已经被另一个
	// 先提交的事务修改，快照隔离下本事务必须中止。
	ErrConflict = errors.New("kv: write-write conflict, transaction aborted")

	// ErrReadOnly 只读事务执行写操作时返回。
	ErrReadOnly = errors.New("kv: transaction is read-only")

	// ErrClosed 数据库关闭后继续使用时返回。
	ErrClosed = errors.New("kv: database is closed")

	// ErrTxnFinished 事务提交或回滚后再次使用时返回。
	ErrTxnFinished = errors.New("kv: transaction has already finished")

	// ErrKeyTooLarge 键长度超过限制。
	ErrKeyTooLarge = errors.New("kv: key too large")

	// ErrValueTooLarge 值长度超过限制。
	ErrValueTooLarge = errors.New("kv: value too large")

	// ErrKeyEmpty 空键不允许。
	ErrKeyEmpty = errors.New("kv: empty key is not allowed")

	// ErrFatal 存储层发生不可恢复的 I/O 错误，整个 DB 进入不可用状态。
	ErrFatal = errors.New("kv: fatal storage error")
)
