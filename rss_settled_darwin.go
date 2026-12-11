//go:build darwin

package filterreg

import (
	"os"
	"os/exec"
	"strconv"
	"strings"
)

// settledRSSBytes returns the current resident set size of this process via
// ps (macOS reports rss in KiB). Used by the scale harness for the steady
// state memory gate; the library itself never shells out.
func settledRSSBytes() uint64 {
	out, err := exec.Command("ps", "-o", "rss=", "-p", strconv.Itoa(os.Getpid())).Output()
	if err != nil {
		return 0
	}
	fields := strings.Fields(string(out))
	if len(fields) == 0 {
		return 0
	}
	kib, err := strconv.ParseUint(fields[0], 10, 64)
	if err != nil {
		return 0
	}
	return kib * 1024
}
