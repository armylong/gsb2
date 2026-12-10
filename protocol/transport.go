package protocol

import (
	"errors"
	"io"
	"sync"
)

// ErrPipeClosed is returned by wire operations after the pipe was closed.
var ErrPipeClosed = errors.New("protocol: wire pipe closed")

// memPipe is a bounded in-memory byte stream standing in for a network socket.
//
// A pipe has a single writer goroutine (the owning Conn's writer) and a single
// reader goroutine (the peer Conn's reader). Reads return as many bytes as are
// available up to the supplied buffer length, so frame parsing is exercised
// with arbitrary slicing. Capacity is fixed: Write blocks with backpressure
// instead of growing memory, which is what makes the bounded-memory guarantees
// hold end to end.
type memPipe struct {
	mu      sync.Mutex
	cond    *sync.Cond
	buf     []byte
	r       int
	cap     int
	eof     bool // reader side sees EOF after draining buffered data
	aborted bool
}

func newMemPipe(capacity int) *memPipe {
	if capacity < 4 {
		capacity = 4
	}
	p := &memPipe{cap: capacity}
	p.cond = sync.NewCond(&p.mu)
	return p
}

// Read implements io.Reader.
func (p *memPipe) Read(b []byte) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for {
		if p.aborted {
			return 0, ErrPipeClosed
		}
		if n := len(p.buf) - p.r; n > 0 {
			if len(b) < n {
				n = len(b)
			}
			copy(b, p.buf[p.r:p.r+n])
			p.r += n
			if p.r == len(p.buf) {
				p.buf = p.buf[:0]
				p.r = 0
			}
			p.cond.Broadcast() // space became available
			return n, nil
		}
		if p.eof {
			return 0, io.EOF
		}
		if len(b) == 0 {
			return 0, nil
		}
		p.cond.Wait()
	}
}

// Write implements io.Writer. It never allocates beyond capacity: when the
// buffer is full it waits for the reader, then resumes.
func (p *memPipe) Write(b []byte) (int, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	written := 0
	for written < len(b) {
		if p.aborted || p.eof {
			return written, ErrPipeClosed
		}
		space := p.cap - (len(p.buf) - p.r)
		if space == 0 {
			// Reclaim consumed prefix before waiting.
			if p.r > 0 {
				copy(p.buf, p.buf[p.r:])
				p.buf = p.buf[:len(p.buf)-p.r]
				p.r = 0
				continue
			}
			p.cond.Wait()
			continue
		}
		n := space
		if rest := len(b) - written; rest < n {
			n = rest
		}
		p.buf = append(p.buf, b[written:written+n]...)
		written += n
		p.cond.Broadcast()
	}
	return written, nil
}

// CloseWithEOF marks end of stream: the reader drains what is buffered and
// then sees io.EOF. Subsequent writes fail. It is used for graceful shutdown
// where already-enqueued frames must still reach the peer.
func (p *memPipe) CloseWithEOF() error {
	p.mu.Lock()
	p.eof = true
	p.cond.Broadcast()
	p.mu.Unlock()
	return nil
}

// Abort discards buffered data and unblocks both reader and writer.
func (p *memPipe) Abort() error {
	p.mu.Lock()
	p.aborted = true
	p.buf = nil
	p.r = 0
	p.cond.Broadcast()
	p.mu.Unlock()
	return nil
}

// Close implements io.Closer with EOF semantics.
func (p *memPipe) Close() error { return p.CloseWithEOF() }

// discardPipe accepts and drops all bytes. It is used by fuzz harnesses that
// do not inspect outbound bytes and must not block.
type discardPipe struct{ closed bool }

func (d *discardPipe) Write(b []byte) (int, error) {
	if d.closed {
		return 0, ErrPipeClosed
	}
	return len(b), nil
}

func (d *discardPipe) Close() error {
	d.closed = true
	return nil
}
