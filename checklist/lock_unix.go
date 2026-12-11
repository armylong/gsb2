//go:build !windows

package checklist

import (
	"errors"
	"syscall"
)

// flockExclusive takes a non-blocking exclusive advisory lock on the lock file.
// The returned file must be closed (which releases the lock) on Close.
func flockExclusive(f interface{ Fd() uintptr }) error {
	err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
	if errors.Is(err, syscall.EWOULDBLOCK) {
		return ErrAlreadyOpen
	}
	return err
}

func flockRelease(f interface{ Fd() uintptr }) {
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
}
