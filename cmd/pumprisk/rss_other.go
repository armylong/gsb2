//go:build !darwin && !linux

package main

func currentRSSMiBPlatform() float64 { return 0 }
