package filterreg

import (
	"errors"
	"os"
	"syscall"
	"time"
)

// ErrLockTimeout is returned when the inter-process lock cannot be acquired
// within the configured timeout.
var ErrLockTimeout = errors.New("filterreg: timed out waiting for registry lock")

// fileLock is an advisory exclusive flock on the registry LOCK file. The lock
// is released explicitly or by the kernel when the process exits.
type fileLock struct {
	f *os.File
}

func acquireLock(path string, timeout time.Duration) (*fileLock, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	deadline := time.Now().Add(timeout)
	for {
		err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
		if err == nil {
			return &fileLock{f: f}, nil
		}
		if !errors.Is(err, syscall.EWOULDBLOCK) {
			_ = f.Close()
			return nil, err
		}
		if timeout > 0 && time.Now().After(deadline) {
			_ = f.Close()
			return nil, ErrLockTimeout
		}
		select {
		case <-time.After(10 * time.Millisecond):
		}
	}
}

func (l *fileLock) release() {
	if l == nil || l.f == nil {
		return
	}
	_ = syscall.Flock(int(l.f.Fd()), syscall.LOCK_UN)
	_ = l.f.Close()
	l.f = nil
}
