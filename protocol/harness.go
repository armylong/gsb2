package protocol

import (
	"bytes"
	"errors"
)

// Script is a synchronous, single-endpoint driver used by tests and fuzzers to
// feed arbitrary byte streams to a fresh session and observe its responses.
//
// It exposes exactly the same state machine the concurrent Conn uses, minus
// the goroutines, so adversarial input can be driven deterministically.
type Script struct {
	Role   Role
	Cfg    Config
	sess   *session
	out    [][]byte // frames the session asked us to emit
	closed bool
}

// NewScript creates a Script endpoint.
func NewScript(role Role, cfg Config) *Script {
	cfg = cfg.normalized()
	return &Script{Role: role, Cfg: cfg, sess: newSession(role, cfg, cfg)}
}

// FeedBytes parses and processes one or more complete frames from raw bytes.
// It stops at the first connection-level error, returning it immediately.
// Stream-level faults emit RST_STREAM, keep the connection alive, and are
// recorded so the call returns the first such error after draining the input.
func (sc *Script) FeedBytes(data []byte) error {
	if sc.closed {
		return ErrConnClosed
	}
	var firstStreamErr error
	for len(data) > 0 {
		if len(data) < HeaderSize {
			sc.closed = true
			return protoErr(CodeFrameSizeError, 0, "trailing %d octets without a frame header", len(data))
		}
		h, perr := ParseHeader(data, sc.Cfg.MaxFrameSize)
		if perr != nil {
			sc.closed = true
			return perr
		}
		if len(data) < HeaderSize+int(h.Length) {
			sc.closed = true
			return protoErr(CodeFrameSizeError, 0, "frame payload truncated: have %d need %d", len(data)-HeaderSize, h.Length)
		}
		payload := data[HeaderSize : HeaderSize+int(h.Length)]
		data = data[HeaderSize+int(h.Length):]
		out, err := sc.sess.handleFrame(h, payload)
		sc.out = append(sc.out, out...)
		if err != nil {
			var se streamError
			if errors.As(err, &se) {
				sc.out = append(sc.out, sc.sess.frame(FrameRSTStream, 0, h.StreamID, u32(uint32(se.Code))))
				if firstStreamErr == nil {
					firstStreamErr = err
				}
				continue
			}
			sc.closed = true
			return err
		}
	}
	return firstStreamErr
}

// Out returns all frames the session emitted so far.
func (sc *Script) Out() [][]byte { return sc.out }

// OutputBytes concatenates all emitted frames.
func (sc *Script) OutputBytes() []byte {
	var b bytes.Buffer
	for _, f := range sc.out {
		b.Write(f)
	}
	return b.Bytes()
}

// Session exposes the raw state for invariant checks.
func (sc *Script) Session() *session { return sc.sess }

// liveStreams returns the number of stream entries currently tracked by a
// connection, taken under its lock so tests never race the reader.
func liveStreams(c *Conn) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.sess.streams)
}

// ---- frame builders for tests ---------------------------------------------

// FrameBytes builds one frame with an explicit type, flags, stream id and
// payload, ignoring length (set from the payload).
func FrameBytes(typ, flags uint8, sid uint32, payload []byte) []byte {
	return BuildFrame(FrameHeader{Type: typ, Flags: flags, StreamID: sid}, payload)
}

// RawFrameBytes builds a frame from a caller-supplied raw 24-bit length, so
// tests can craft length/type disagreements independent of payload size.
func RawFrameBytes(length uint32, typ, flags uint8, sid uint32, payload []byte) []byte {
	var hb [HeaderSize]byte
	hb[0] = byte(length >> 16)
	hb[1] = byte(length >> 8)
	hb[2] = byte(length)
	hb[3] = typ
	hb[4] = flags
	copy(hb[5:], u32(sid))
	return append(hb[:], payload...)
}

// settingsPayload encodes a SETTINGS frame payload.
func settingsPayload(settings ...Setting) []byte {
	var p []byte
	for _, s := range settings {
		p = append(p, byte(s.ID>>8), byte(s.ID))
		p = append(p, byte(s.Value>>24), byte(s.Value>>16), byte(s.Value>>8), byte(s.Value))
	}
	return p
}
