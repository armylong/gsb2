package protocol

import (
	"errors"
	"io"
	"sync"

	"muxstream/internal/hpack"
)

// Conn is one endpoint of a multiplexed connection.
//
// Two Conns are wired back to back over bounded in-memory pipes (see Pair).
// Each Conn runs exactly one reader goroutine and one writer goroutine; both
// exit when the connection closes. Every exported method is safe for
// concurrent use and never panics on peer input: malformed peer frames surface
// as *ProtocolError values delivered through Read, Accept, or Err.
//
// Locking: mu guards the session state machine, the HPACK encoder, and all
// stream queues. The reader holds mu only while applying a frame, never while
// doing pipe I/O. Blocking waits on c.state release mu. Frames destined for
// one stream are ordered by each Stream's own write mutex; no connection-wide
// send lock exists, so a stream waiting for flow-control credit can never
// block header emission on another stream.
type Conn struct {
	role Role
	cfg  Config
	peer *Conn

	reader io.Reader
	writer io.Writer

	pipe *memPipe // non-nil when the writer is an in-memory pipe

	mu    sync.Mutex
	state *sync.Cond
	// encMu serialises HPACK encoding together with enqueueing of the frames
	// that carry it. The encoder's dynamic table is order-sensitive: the order
	// in which blocks are encoded must match the order the peer decodes them.
	// encMu is independent of mu, so a blocked enqueue never stalls the reader.
	encMu   sync.Mutex
	sess    *session
	queue   *frameQueue
	acceptQ []*stream
	acceptN int

	done        chan struct{}
	doneOnce    sync.Once
	err         error
	localClosed bool

	writerDone chan struct{}
	wg         sync.WaitGroup

	bytesIn  int64
	bytesOut int64
}

// Pair wires two connections over bounded in-memory pipes, capacity bytes per
// direction. cfgA and cfgB are each endpoint's receiver-side configuration; the
// initial SETTINGS exchange tells each side about the other's limits.
func Pair(roleA Role, cfgA, cfgB Config, capacity int) (*Conn, *Conn) {
	cfgA = cfgA.normalized()
	cfgB = cfgB.normalized()
	aToB := newMemPipe(capacity)
	bToA := newMemPipe(capacity)
	a := newConn(roleA, cfgA, cfgB, aToB, bToA)
	b := newConn(roleA.peer(), cfgB, cfgA, bToA, aToB)
	a.peer = b
	b.peer = a
	a.start()
	b.start()
	return a, b
}

// NewConn builds a standalone endpoint speaking on the given reader/writer.
// The peer is not simulated; outbound SETTINGS and ACKs are written to w.
func NewConn(role Role, cfg Config, r io.Reader, w io.Writer) *Conn {
	cfg = cfg.normalized()
	c := newConn(role, cfg, cfg, w, r)
	c.start()
	return c
}

func newConn(role Role, cfg, peerCfg Config, writer io.Writer, reader io.Reader) *Conn {
	c := &Conn{
		role:       role,
		cfg:        cfg,
		reader:     reader,
		writer:     writer,
		queue:      newFrameQueue(cfg.WireQueueDepth),
		done:       make(chan struct{}),
		writerDone: make(chan struct{}),
	}
	if p, ok := writer.(*memPipe); ok {
		c.pipe = p
	}
	c.state = sync.NewCond(&c.mu)
	c.sess = newSession(role, cfg, peerCfg)
	c.sess.onPeerReady = c.enqueueAccept
	c.sess.onReadyWaker = func() {
		c.state.Broadcast()
		// If the session now owes flow-control credit, wake the writer so it is
		// emitted even when no further inbound frame arrives to trigger it.
		if c.sess.connConsumed > 0 || hasOwedStreamCredit(c.sess) {
			c.queue.markFlow()
		}
	}
	c.sess.onStreamDropped = c.dropAccept
	return c
}

// enqueueAccept is called by the session with mu held when peer headers
// complete. It always accepts; capacity is enforced by the protocol layer's
// own stream limit, and the queue is drained by Accept which cannot exceed it.
func (c *Conn) enqueueAccept(st *stream) bool {
	// The accept queue is coupled to the active-stream count, which is itself
	// bounded by MaxConcurrentStreams and the peer's advertised limit, so it
	// cannot grow past that many entries between Accept calls.
	c.acceptQ = append(c.acceptQ, st)
	c.acceptN++
	return true
}

// dropAccept is called by the session (with mu held) when a stream is finalized
// before the application accepted it, so its queue entry does not linger.
func (c *Conn) dropAccept(st *stream) {
	for i := 0; i < len(c.acceptQ); i++ {
		if c.acceptQ[i] == st {
			c.acceptQ = append(c.acceptQ[:i], c.acceptQ[i+1:]...)
			c.acceptN--
			return
		}
	}
}

func (c *Conn) start() {
	c.queue.enqueueControl(c.sess.frame(FrameSettings, 0, 0, c.ownSettings()))
	c.wg.Add(2)
	go c.writeLoop()
	go c.readLoop()
}

// ownSettings serialises this endpoint's limits for the peer.
func (c *Conn) ownSettings() []byte {
	var p []byte
	add := func(id uint16, v uint32) {
		p = append(p, byte(id>>8), byte(id))
		p = append(p, byte(v>>24), byte(v>>16), byte(v>>8), byte(v))
	}
	add(SettingHeaderTableSize, c.cfg.MaxTableSize)
	add(SettingMaxConcurrent, c.cfg.MaxConcurrentStreams)
	add(SettingInitialWindowSize, c.cfg.InitialWindowSize)
	add(SettingMaxFrameSize, c.cfg.MaxFrameSize)
	add(SettingMaxHeaderListSize, uint32(c.cfg.MaxHeaderListBytes))
	return p
}

// Done is closed when the connection stops, whether cleanly or on error.
func (c *Conn) Done() <-chan struct{} { return c.done }

// Err returns the connection-level error, if any.
func (c *Conn) Err() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

func (c *Conn) Role() Role { return c.role }

// Stats returns received and sent byte counts.
func (c *Conn) Stats() (in, out int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.bytesIn, c.bytesOut
}

// ActiveStreams returns the number of active streams.
func (c *Conn) ActiveStreams() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return int(c.sess.streamCount)
}

// BufferedBytes returns unread received data summed over all streams. It is
// bounded by the connection receive window.
func (c *Conn) BufferedBytes() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, st := range c.sess.streams {
		n += st.queue.unread()
	}
	return n
}

// OpenStream allocates a locally initiated stream and sends the header list.
// On success the returned Stream is ready for Write.
func (c *Conn) OpenStream(fields []hpack.HeaderField, endStream bool) (*Stream, error) {
	if len(fields) == 0 {
		return nil, errors.New("protocol: OpenStream requires headers")
	}
	c.encMu.Lock()
	defer c.encMu.Unlock()

	c.mu.Lock()
	// Wait for a free active-stream slot. c.state.Wait releases mu, so the
	// reader can keep finalising completed streams while we wait.
	for {
		if c.err != nil {
			err := c.err
			c.mu.Unlock()
			return nil, err
		}
		if c.sess.streamCount < c.sess.peer.maxConcurrent && !c.sess.peerWentAway {
			break
		}
		if c.sess.peerWentAway {
			c.mu.Unlock()
			return nil, &ProtocolError{Code: CodeRefusedStream, Detail: "peer sent GOAWAY"}
		}
		select {
		case <-c.done:
			c.mu.Unlock()
			return nil, ErrConnClosed
		default:
		}
		c.state.Wait()
	}
	id, err := c.sess.openStream(fields, endStream)
	if err != nil {
		c.mu.Unlock()
		return nil, err
	}
	st := c.sess.streams[id]
	if st == nil {
		c.mu.Unlock()
		return nil, errors.New("protocol: internal stream allocation fault")
	}
	frames, herr := c.sess.buildHeaders(id, fields, endStream)
	c.mu.Unlock()
	if herr != nil {
		c.shutdown(herr)
		return nil, herr
	}
	if !c.enqueueFrames(frames, false) {
		return nil, ErrConnClosed
	}
	return &Stream{conn: c, id: id, st: st}, nil
}

// Accept blocks until a peer-initiated stream's headers arrive. It returns
// ErrConnClosed when the connection ends.
func (c *Conn) Accept() (*Stream, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for {
		if len(c.acceptQ) > 0 {
			st := c.acceptQ[0]
			c.acceptQ[0] = nil
			c.acceptQ = c.acceptQ[1:]
			c.acceptN--
			if cur := c.sess.streams[st.id]; cur == st {
				return &Stream{conn: c, id: st.id, st: st}, nil
			}
			// Stream was reset between decode and accept.
			continue
		}
		if c.err != nil {
			return nil, c.err
		}
		select {
		case <-c.done:
			return nil, ErrConnClosed
		default:
		}
		c.state.Wait()
	}
}

// enqueueFrames pushes a frame group onto the bounded queue atomically, so a
// HEADERS + CONTINUATION batch is never split by another goroutine's frames.
// Control frames use the non-blocking lane; data frames block for room.
func (c *Conn) enqueueFrames(frames [][]byte, control bool) bool {
	if len(frames) == 0 {
		return true
	}
	if len(frames) == 1 && !control {
		return c.queue.enqueueData(frames[0])
	}
	return c.queue.enqueueBatch(frames, control) == nil
}

// emitControl best-effort sends connection-level control frames.
func (c *Conn) emitControl(frames [][]byte) {
	for _, f := range frames {
		_ = c.queue.enqueueControl(f)
	}
}

// shutdown tears the connection down once, recording err and waking waiters.
func (c *Conn) shutdown(err error) {
	c.mu.Lock()
	if c.err == nil {
		c.err = err
	}
	c.localClosed = true
	// Fail every live stream so blocked Reads/Writes wake with a cause.
	for _, st := range c.sess.streams {
		if st.finalErr == nil {
			st.finalErr = errors.Join(ErrConnClosed, err)
		}
	}
	c.state.Broadcast()
	c.mu.Unlock()

	c.doneOnce.Do(func() {
		// Enable graceful writer drain (queue close, not abort), then close the
		// pipe with EOF so the peer drains already-queued frames. Only the
		// peer-facing pipe is closed here; the reader terminates on EOF.
		c.queue.close()
		close(c.done)
		if c.pipe != nil {
			_ = c.pipe.CloseWithEOF()
		}
	})
}

// Close performs a graceful shutdown: GOAWAY(NO_ERROR), drain the queue, then
// close both pipes. It is idempotent and safe to call concurrently.
func (c *Conn) Close() error {
	c.shutdown(nil)
	// Writer pipe: EOF lets the peer drain already-queued frames. Reader
	// pipe: abort unblocks this endpoint's reader even if the peer never
	// closes, which makes Close terminate unconditionally. Both are
	// idempotent, so concurrent Close calls are safe.
	if c.pipe != nil {
		_ = c.pipe.CloseWithEOF()
	}
	if p, ok := c.reader.(*memPipe); ok {
		_ = p.Abort()
	}
	c.wg.Wait()
	return nil
}

// readLoop parses inbound frames and applies them to the state machine.
func (c *Conn) readLoop() {
	defer c.wg.Done()
	var hdr [HeaderSize]byte
	for {
		if _, err := io.ReadFull(c.reader, hdr[:]); err != nil {
			// An unclosed CONTINUATION sequence at transport end means the peer
			// abandoned a header block mid-flight; surface that as a protocol
			// fault rather than a silent close.
			c.mu.Lock()
			open := c.sess.cont.active
			c.mu.Unlock()
			if open && errors.Is(err, io.EOF) {
				c.shutdown(protoErr(CodeProtocolError, 0, "connection ended with an unclosed header block"))
				return
			}
			c.shutdown(err)
			return
		}
		h, perr := ParseHeader(hdr[:], c.cfg.MaxFrameSize)
		if perr != nil {
			c.shutdown(perr)
			return
		}
		payload := make([]byte, h.Length)
		if _, err := io.ReadFull(c.reader, payload); err != nil {
			c.shutdown(err)
			return
		}
		c.mu.Lock()
		c.bytesIn += int64(HeaderSize) + int64(h.Length)
		out, herr := c.sess.handleFrame(h, payload)
		owed := c.sess.connConsumed > 0 || hasOwedStreamCredit(c.sess)
		c.mu.Unlock()
		if len(out) > 0 {
			c.emitControl(out)
		}
		if owed {
			c.queue.markFlow()
		}
		if herr != nil {
			var se streamError
			if errors.As(herr, &se) {
				// The session has already closed the stream and released its
				// slot; only the reset frame and a wakeup remain.
				c.emitControl([][]byte{FrameBytes(FrameRSTStream, 0, h.StreamID, u32(uint32(se.Code)))})
				c.mu.Lock()
				c.state.Broadcast()
				c.mu.Unlock()
				continue
			}
			// Connection-level fault: GOAWAY then stop.
			c.mu.Lock()
			last := c.sess.highestRemote
			c.mu.Unlock()
			c.emitControl([][]byte{FrameBytes(FrameGoAway, 0, 0, goAwayPayload(last, herr))})
			c.shutdown(herr)
			return
		}
		c.mu.Lock()
		c.state.Broadcast()
		c.mu.Unlock()
	}
}

// writeLoop drains the outbound queue into the pipe.
//
// Flow-control ordering: WINDOW_UPDATE frames are emitted between other frames
// (never inside a HEADERS/CONTINUATION sequence). The writer never spins: it
// blocks in queue.pop until a frame arrives or a flow signal wakes it, so it
// cannot hog the session lock and starve OpenStream/Read.
func (c *Conn) writeLoop() {
	defer c.wg.Done()
	defer close(c.writerDone)
	inHeaderBatch := false
	for {
		frame, ok := c.queue.pop()
		if !ok {
			return
		}
		if frame != nil {
			inHeaderBatch = frameContinuesHeaderBlock(frame)
			n, err := c.writer.Write(frame)
			c.mu.Lock()
			c.bytesOut += int64(n)
			if err != nil && c.err == nil {
				c.err = err
				c.localClosed = true
				c.state.Broadcast()
			}
			c.mu.Unlock()
			if err != nil {
				c.doneOnce.Do(func() {
					c.queue.abort()
					close(c.done)
				})
				return
			}
		}
		// Between frames (or after a flow wakeup), flush owed credit. Draining
		// clears the debt, so this never re-arms itself spuriously.
		if !inHeaderBatch {
			if _, err := c.writeFlowControl(); err != nil {
				return
			}
		}
	}
}

// writeFlowControl drains owed WINDOW_UPDATE frames straight to the pipe so
// they cannot be dropped or reordered behind a header block.
func (c *Conn) writeFlowControl() (int, error) {
	c.mu.Lock()
	wu := c.sess.takeFlowControlFrames()
	c.mu.Unlock()
	for _, f := range wu {
		if _, err := c.writer.Write(f); err != nil {
			return 0, err
		}
	}
	return len(wu), nil
}

// frameContinuesHeaderBlock reports whether, after this frame, a header block
// is still open on the wire (HEADERS or CONTINUATION without END_HEADERS).
func hasOwedStreamCredit(s *session) bool {
	for _, st := range s.streams {
		if st.winCredited > 0 {
			return true
		}
	}
	return false
}

func frameContinuesHeaderBlock(f []byte) bool {
	if len(f) < HeaderSize {
		return false
	}
	h, perr := ParseHeader(f, 1<<24)
	if perr != nil {
		return false
	}
	return (h.Type == FrameHeaders || h.Type == FrameContinuation) && h.Flags&FlagEndHeaders == 0
}

func goAwayPayload(last uint32, err error) []byte {
	code := CodeProtocolError
	var pe *ProtocolError
	if errors.As(err, &pe) {
		code = pe.Code
	}
	b := u32(last)
	return append(b, u32(uint32(code))...)
}
