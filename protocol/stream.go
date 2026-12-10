package protocol

import (
	"errors"
	"io"
	"sync"

	"muxstream/internal/hpack"
)

// Stream is an application handle to one logical stream. All methods are
// safe for concurrent use by one or more goroutines. A Stream becomes invalid
// when the connection closes; operations then return ErrConnClosed.
type Stream struct {
	conn *Conn
	id   uint32
	st   *stream
	ioMu sync.Mutex // serialises Read/write-side state changes on this handle
	wmu  sync.Mutex // serialises frame emission on this stream, preserving order
}

// ID returns the wire stream identifier.
func (s *Stream) ID() uint32 { return s.id }

// Headers returns the header list that opened this stream. For a locally
// opened stream it is the list passed to OpenStream.
func (s *Stream) Headers() ([]hpack.HeaderField, error) {
	s.conn.mu.Lock()
	defer s.conn.mu.Unlock()
	if s.st.headers == nil {
		return nil, errors.New("protocol: headers not available")
	}
	return s.st.headers, nil
}

// WriteData sends payload, honouring both flow-control windows and the peer's
// maximum frame size. It blocks while windows are exhausted and returns when
// all payload has been queued, END_STREAM was sent with endStream, or an error
// occurred (in which case the number of bytes accepted is returned).
//
// A partial write happens only when the stream or connection ends while the
// call is blocked.
func (s *Stream) WriteData(payload []byte, endStream bool) (int, error) {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	c := s.conn
	if len(payload) == 0 {
		c.mu.Lock()
		_, err := c.sess.writableStream(s.id, "write data")
		if err != nil {
			c.mu.Unlock()
			return 0, err
		}
		frames, _, berr := c.sess.buildData(s.id, nil, endStream)
		c.mu.Unlock()
		if berr != nil {
			return 0, berr
		}
		if !c.enqueueFrames(frames, false) {
			return 0, ErrConnClosed
		}
		return 0, nil
	}

	var total int
	rest := payload
	for len(rest) > 0 {
		c.mu.Lock()
		st := c.sess.streams[s.id]
		if st == nil {
			c.mu.Unlock()
			return total, ErrStreamReset
		}
		if st.state.closedLocal() {
			err := s.st.finalErr
			c.mu.Unlock()
			if err == nil {
				err = errors.New("protocol: write after local close")
			}
			return total, err
		}
		if c.err != nil {
			err := c.err
			c.mu.Unlock()
			return total, err
		}
		// Wait for send window if fully exhausted.
		avail := st.sendWin
		if connAvail := c.sess.connSendWin; connAvail < avail {
			avail = connAvail
		}
		if avail <= 0 {
			select {
			case <-c.done:
				c.mu.Unlock()
				return total, ErrConnClosed
			default:
			}
			c.state.Wait()
			c.mu.Unlock()
			continue
		}
		frames, sent, berr := c.sess.buildData(s.id, rest, endStream && len(rest) == len(payload)-total)
		c.mu.Unlock()
		if berr != nil {
			return total, berr
		}
		if !c.enqueueFrames(frames, false) {
			return total, ErrConnClosed
		}
		total += sent
		rest = rest[sent:]
		if endStream && total == len(payload) {
			break
		}
	}
	return total, nil
}

// Read reads up to len(p) bytes of data delivered by the peer. It returns
// io.EOF only after END_STREAM is received and all buffered bytes are drained.
// A stream reset yields a *ProtocolError wrapping the reset code; a connection
// failure yields ErrConnClosed joined with the cause.
func (s *Stream) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	c := s.conn
	for {
		c.mu.Lock()
		st := s.st
		if n := st.queue.unread(); n > 0 {
			read := st.queue.readTo(p)
			c.sess.creditConsumed(st, uint32(read))
			owed := c.sess.connConsumed > 0 || st.winCredited > 0
			c.mu.Unlock()
			if owed {
				c.queue.markFlow() // writer emits WINDOW_UPDATEs directly
			}
			// A partial read is normal: return what is buffered now.
			return read, nil
		}
		// Buffered data was fully drained above. A recorded failure (reset,
		// connection error) takes precedence over a clean EOF so callers cannot
		// mistake a truncated stream for a complete one.
		if st.finalErr != nil {
			err := st.finalErr
			c.mu.Unlock()
			return 0, err
		}
		if st.state.closedRemote() {
			c.mu.Unlock()
			return 0, io.EOF
		}
		if c.err != nil {
			err := c.err
			c.mu.Unlock()
			return 0, err
		}
		select {
		case <-c.done:
			c.mu.Unlock()
			return 0, ErrConnClosed
		default:
		}
		c.state.Wait()
		c.mu.Unlock()
	}
}

// CloseWrite sends END_STREAM without data.
func (s *Stream) CloseWrite() error {
	_, err := s.WriteData(nil, true)
	return err
}

// Reset aborts the stream with the given error code and releases its slot.
func (s *Stream) Reset(code Code) error {
	s.wmu.Lock()
	defer s.wmu.Unlock()
	c := s.conn
	c.mu.Lock()
	if c.err != nil {
		err := c.err
		c.mu.Unlock()
		return err
	}
	if _, ok := c.sess.streams[s.id]; !ok {
		c.mu.Unlock()
		return nil
	}
	frames := c.sess.buildRSTStream(s.id, code)
	c.mu.Unlock()
	if !c.enqueueFrames(frames, true) {
		return ErrConnClosed
	}
	return nil
}

// State reports the current stream state.
func (s *Stream) State() StreamState {
	s.conn.mu.Lock()
	defer s.conn.mu.Unlock()
	return s.st.state
}

// Done reports whether the stream has been closed on wire or by error.
func (s *Stream) Done() bool {
	s.conn.mu.Lock()
	defer s.conn.mu.Unlock()
	return s.st.state == StateClosed || s.st.finalErr != nil
}

// SendHeaders sends an additional header block on this stream. Blocks larger
// than the peer's maximum frame size are split across CONTINUATION frames.
// Calling it with endStream=true half-closes the stream locally.
func (s *Stream) SendHeaders(fields []hpack.HeaderField, endStream bool) error {
	if len(fields) == 0 {
		return errors.New("protocol: SendHeaders requires headers")
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	c := s.conn
	c.encMu.Lock()
	defer c.encMu.Unlock()
	c.mu.Lock()
	if c.err != nil {
		err := c.err
		c.mu.Unlock()
		return err
	}
	frames, err := c.sess.buildHeaders(s.id, fields, endStream)
	c.mu.Unlock()
	if err != nil {
		return err
	}
	if !c.enqueueFrames(frames, false) {
		return ErrConnClosed
	}
	return nil
}
