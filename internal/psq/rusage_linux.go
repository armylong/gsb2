//go:build linux

package psq

import "syscall"

// PeakRSSBytes returns the maximum resident set size of the current process
// in bytes.  On Linux ru_maxrss is reported in kilobytes.
func PeakRSSBytes() int64 {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0
	}
	return ru.Maxrss * 1024
}
