//go:build !darwin && !linux

package psq

// PeakRSSBytes is unsupported on this platform and returns 0.
func PeakRSSBytes() int64 { return 0 }
