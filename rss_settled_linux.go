//go:build linux

package filterreg

import (
	"os"
	"strconv"
	"strings"
)

// settledRSSBytes reads VmRSS from /proc/self/status (KiB).
func settledRSSBytes() uint64 {
	b, err := os.ReadFile("/proc/self/status")
	if err != nil {
		return 0
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "VmRSS:") {
			fields := strings.Fields(line)
			if len(fields) >= 2 {
				kib, err := strconv.ParseUint(fields[1], 10, 64)
				if err == nil {
					return kib * 1024
				}
			}
		}
	}
	return 0
}
