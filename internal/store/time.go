package store

import "time"

// timeFromUnixNano converts a Unix nanosecond timestamp (0 means unknown).
func timeFromUnixNano(v int64) time.Time {
	if v == 0 {
		return time.Time{}
	}
	return time.Unix(0, v)
}
