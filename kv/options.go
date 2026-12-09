package kv

import "time"

// Options 控制引擎行为。零值不可直接使用，请通过 DefaultOptions 构造后按需修改。
type Options struct {
	// MaxKeySize 单个键的最大字节数。
	MaxKeySize int
	// MaxValueSize 单个值的最大字节数。
	MaxValueSize int
	// MaxSegmentBytes 活动 WAL 分段达到该大小后滚动。
	MaxSegmentBytes int64
	// SyncWAL 为 true 时每组提交在应答前 fsync；false 可压测但放弃崩溃 durability。
	SyncWAL bool
	// GroupCommitMaxWait 组提交攒批的最长等待；高并发下多事务共享一次 fsync。
	GroupCommitMaxWait time.Duration
	// GroupCommitMaxBatch 单批最大事务数，达到后立即刷盘。
	GroupCommitMaxBatch int
	// GCInterval 内存版本回收的执行间隔。
	GCInterval time.Duration
	// CompactInterval 后台压缩检查间隔。
	CompactInterval time.Duration
	// CompactSealedThreshold 已封存分段总大小超过该阈值时触发压缩。
	CompactSealedThreshold int64
}

// DefaultOptions 返回面向通用场景的默认配置。
func DefaultOptions() *Options {
	return &Options{
		MaxKeySize:             1 << 20,  // 1 MiB
		MaxValueSize:           64 << 20, // 64 MiB
		MaxSegmentBytes:        64 << 20, // 64 MiB
		SyncWAL:                true,
		GroupCommitMaxWait:     200 * time.Microsecond,
		GroupCommitMaxBatch:    256,
		GCInterval:             time.Second,
		CompactInterval:        2 * time.Second,
		CompactSealedThreshold: 128 << 20, // 128 MiB
	}
}

func (o *Options) normalize() {
	d := DefaultOptions()
	if o.MaxKeySize <= 0 {
		o.MaxKeySize = d.MaxKeySize
	}
	if o.MaxValueSize <= 0 {
		o.MaxValueSize = d.MaxValueSize
	}
	if o.MaxSegmentBytes <= 0 {
		o.MaxSegmentBytes = d.MaxSegmentBytes
	}
	if o.GroupCommitMaxWait <= 0 {
		o.GroupCommitMaxWait = d.GroupCommitMaxWait
	}
	if o.GroupCommitMaxBatch <= 0 {
		o.GroupCommitMaxBatch = d.GroupCommitMaxBatch
	}
	if o.GCInterval <= 0 {
		o.GCInterval = d.GCInterval
	}
	if o.CompactInterval <= 0 {
		o.CompactInterval = d.CompactInterval
	}
	if o.CompactSealedThreshold <= 0 {
		o.CompactSealedThreshold = d.CompactSealedThreshold
	}
}
