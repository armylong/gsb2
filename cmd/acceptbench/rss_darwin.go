//go:build darwin

package main

import (
	"os/exec"
	"strconv"
	"strings"
)

// currentRSSBytes samples this process's resident size with ps on macOS, since
// /proc is Linux-only.
func currentRSSBytes() (int64, bool) {
	out, err := exec.Command("ps", "-o", "rss=", "-p", strconv.Itoa(osGetpid())).Output()
	if err != nil {
		return 0, false
	}
	s := strings.TrimSpace(string(out))
	kb, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		return 0, false
	}
	return kb * 1024, true
}
