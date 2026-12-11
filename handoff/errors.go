package handoff

import (
	"errors"
	"fmt"
)

var (
	// ErrClosed 表示 Store 已关闭，或此前发生了不可恢复的持久化错误。
	ErrClosed = errors.New("handoff: store closed")
	// ErrStaleReader 表示确认来自已被交接取代的读者：确认被拒绝且不改变进度。
	ErrStaleReader = errors.New("handoff: stale reader")
	// ErrReleased 表示 Reader 已被其持有者显式释放。
	ErrReleased = errors.New("handoff: reader released")
	// ErrBadRange 表示读取范围、确认位置或工位名非法。
	ErrBadRange = errors.New("handoff: invalid argument")
	// ErrEmptyBatch 表示一次写入没有任何采集项。
	ErrEmptyBatch = errors.New("handoff: empty batch")
	// ErrStationNotFound 表示工位不存在（含删除后尚未重建）。
	ErrStationNotFound = errors.New("handoff: station not found")
	// ErrStationExists 表示 CreateStation 撞上已存在的工位名。
	ErrStationExists = errors.New("handoff: station already exists")
	// ErrMemoryLimit 表示本次写入会使库估算内存超出配置上限。
	ErrMemoryLimit = errors.New("handoff: memory limit exceeded")
	// ErrLocked 表示存储目录已被另一个进程独占。
	ErrLocked = errors.New("handoff: storage directory locked by another process")
	// ErrCorrupt 表示持久化数据无法通过格式/CRC 校验，Store 拒绝打开。
	ErrCorrupt = errors.New("handoff: corrupt persisted data")
	// ErrBadKey 表示交接时的领取人或幂等键非法（空或超过长度上限）。
	ErrBadKey = errors.New("handoff: invalid handoff owner or key")
	// ErrItemTooLarge 表示单条采集项超过单条 payload 上限。
	ErrItemTooLarge = errors.New("handoff: item too large")
)

func keyedErr(kind error, format string, args ...any) error {
	return fmt.Errorf("%w: %s", kind, fmt.Sprintf(format, args...))
}
