//go:build !darwin && !linux

package filterreg

func currentRSSBytes() uint64 { return 0 }
