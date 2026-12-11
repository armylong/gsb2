package filterreg

import "syscall"

// currentRSSBytes returns the peak resident set size of the current process.
// On Darwin rusage.ru_maxrss is in bytes; on Linux it is in KiB. The scale
// reopen process is fresh, so its peak is a conservative steady-state bound.
func currentRSSBytes() uint64 {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0
	}
	return uint64(ru.Maxrss)
}
