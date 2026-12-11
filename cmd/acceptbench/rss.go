//go:build linux

package main

import (
	"os"
	"strconv"
	"strings"
)

// currentRSSBytes reads this process's resident set size from
// /proc/self/statm on Linux. On other platforms it reports not-available and
// the acceptance script measures RSS externally (ps -o rss).
func currentRSSBytes() (int64, bool) {
	b, err := os.ReadFile("/proc/self/statm")
	if err != nil {
		return 0, false
	}
	f := strings.Fields(string(b))
	if len(f) < 2 {
		return 0, false
	}
	pages, err := strconv.ParseInt(f[1], 10, 64)
	if err != nil {
		return 0, false
	}
	return pages * int64(os.Getpagesize()), true
}

func dirSize(dir string) int64 {
	var total int64
	ents, err := os.ReadDir(dir)
	if err != nil {
		return 0
	}
	for _, e := range ents {
		info, err := e.Info()
		if err != nil {
			continue
		}
		if e.IsDir() {
			total += dirSize(dir + "/" + e.Name())
		} else {
			total += info.Size()
		}
	}
	return total
}
