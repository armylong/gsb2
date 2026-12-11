//go:build darwin

package main

import "syscall"

// Darwin 的 rusage.ru_maxrss 单位是字节。
func currentRSSMiBPlatform() float64 {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0
	}
	return float64(ru.Maxrss) / (1024.0 * 1024.0)
}
