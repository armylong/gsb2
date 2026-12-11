package main

import "context"

func contextBackground() context.Context { return context.Background() }

// currentRSSMiB 返回当前进程峰值常驻内存（MiB）。平台相关实现见 rss_*.go；
// 不支持的平台返回 0，规模核对以 tools/run_mem.py 的子进程 rusage 为准。
func currentRSSMiB() float64 { return currentRSSMiBPlatform() }
