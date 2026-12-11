//go:build windows

package checklist

// flockExclusive is a no-op on Windows; the library is targeted at macOS/Linux
// local stations. A later implementation can use LockFileEx.
func flockExclusive(f interface{ Fd() uintptr }) error { return nil }

func flockRelease(f interface{ Fd() uintptr }) {}
