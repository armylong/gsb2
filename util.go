package filterreg

import "fmt"

// shaHex returns a deterministic 64-hex-char placeholder checksum for metadata
// and scale seeding. Production callers supply real SHA-256 values.
func shaHex(n int) string { return fmt.Sprintf("%064x", n) }
