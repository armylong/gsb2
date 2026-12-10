package protocol

// StreamState is the stream lifecycle, reduced to the states this engine
// distinguishes. Transitions are validated by the connection; illegal
// transitions become protocol errors instead of panics.
type StreamState int

const (
	StateIdle StreamState = iota
	StateOpen
	StateHalfClosedLocal
	StateHalfClosedRemote
	StateClosed
)

func (s StreamState) String() string {
	switch s {
	case StateIdle:
		return "idle"
	case StateOpen:
		return "open"
	case StateHalfClosedLocal:
		return "half-closed(locally)"
	case StateHalfClosedRemote:
		return "half-closed(remotely)"
	case StateClosed:
		return "closed"
	}
	return "unknown"
}

func (s StreamState) closedLocal() bool {
	return s == StateHalfClosedLocal || s == StateClosed
}

func (s StreamState) closedRemote() bool {
	return s == StateHalfClosedRemote || s == StateClosed
}

// values reports whether a stream may be opened or continue in this state.
func (s StreamState) active() bool {
	return s == StateOpen || s == StateHalfClosedLocal || s == StateHalfClosedRemote
}

// recvQueue is the per-stream receive buffer. The total unread bytes across
// all streams cannot exceed the connection receive window because payloads are
// only admitted when the window allows, so the buffer is bounded by design.
type recvQueue struct {
	buf  []byte
	read int
}

func (q *recvQueue) unread() int { return len(q.buf) - q.read }

func (q *recvQueue) append(p []byte) {
	if q.read == len(q.buf) {
		q.buf = q.buf[:0]
		q.read = 0
	}
	q.buf = append(q.buf, p...)
}

func (q *recvQueue) readTo(p []byte) int {
	n := len(p)
	if u := q.unread(); n > u {
		n = u
	}
	copy(p, q.buf[q.read:q.read+n])
	q.read += n
	if q.read == len(q.buf) {
		q.buf = q.buf[:0]
		q.read = 0
	} else if q.read > len(q.buf)/2 {
		copy(q.buf, q.buf[q.read:])
		q.buf = q.buf[:q.unread()]
		q.read = 0
	}
	return n
}

func (q *recvQueue) reset() {
	q.buf = q.buf[:0]
	q.read = 0
}
