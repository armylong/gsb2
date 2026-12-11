//go:build !darwin && !linux

package main

func currentRSSBytes() (int64, bool) { return 0, false }
