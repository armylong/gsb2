//go:build darwin

package psq

import "syscall"

// PeakRSSBytes returns the maximum resident set size of the current process
// in bytes.  On macOS ru_maxrss is reported in bytes.
func PeakRSSBytes() int64 {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0
	}
	return ru.Maxrss
}
