//go:build !darwin && !linux

package filterreg

func settledRSSBytes() uint64 { return 0 }
