package milllog

import "errors"

// 公开错误。调用方可以用 errors.Is 判别。
var (
	// ErrClosed 表示日志已经关闭，不能再执行操作。
	ErrClosed = errors.New("milllog: log is closed")
	// ErrEmptyBatch 表示一次写入没有携带任何记录。
	ErrEmptyBatch = errors.New("milllog: batch contains no records")
	// ErrBatchTooLarge 表示批次大小超过 MaxBatchBytes。
	ErrBatchTooLarge = errors.New("milllog: batch exceeds MaxBatchBytes")
	// ErrTooManyRecords 表示批次内记录数超过 MaxRecordsPerBatch。
	ErrTooManyRecords = errors.New("milllog: batch contains too many records")
	// ErrNotDelivered 表示请求的序列位置尚未持久化（还没交付），
	// 确认位置因此不允许跨过它。
	ErrNotDelivered = errors.New("milllog: requested sequence is not delivered yet")
	// ErrInvalidSequence 表示确认序列非法（为 0 或回退）。
	ErrInvalidSequence = errors.New("milllog: invalid confirm sequence")
	// ErrTooManyPending 表示班组非连续确认堆积的缺口超限。
	ErrTooManyPending = errors.New("milllog: too many pending gaps for group")
	// ErrEmptyGroup 表示班组名为空。
	ErrEmptyGroup = errors.New("milllog: empty group name")
)
