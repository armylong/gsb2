package protocol

import (
	"encoding/binary"
	"fmt"

	"muxstream/internal/hpack"
)

// stream is one logical stream's state. All fields are guarded by Conn.mu.
type stream struct {
	id      uint32
	state   StreamState
	recvWin int64 // remaining receive window; never negative
	sendWin int64 // remaining send window; may go negative after a shrink
	queue   recvQueue
	// winUnacked counts received bytes not yet credited back to the peer.
	winUnacked uint32
	// winCredited counts bytes the application consumed since the last
	// WINDOW_UPDATE was emitted for this stream.
	winCredited uint32
	// headerBytes counts decoded header octets ever produced for this stream.
	headerBytes int
	// headers holds the decoded header list once a block completed.
	headers []hpack.HeaderField
	// finalErr is delivered after buffered data drains.
	finalErr error
	// refuse marks a peer-initiated stream to be rejected after its header
	// block has been decoded, so HPACK state stays in sync.
	refuse bool
	// finalized records that the active slot was reclaimed on close.
	finalized bool
	// notified records that the application was handed this stream.
	notified bool
}

// peerSettings is the negotiated view of what the remote endpoint allows.
type peerSettings struct {
	headerTableSize   uint32
	maxConcurrent     uint32
	initialWindowSize uint32
	maxFrameSize      uint32
	maxHeaderListSize uint32
}

func peerSettingsFrom(cfg Config) peerSettings {
	return peerSettings{
		headerTableSize:   cfg.MaxTableSize,
		maxConcurrent:     cfg.MaxConcurrentStreams,
		initialWindowSize: cfg.InitialWindowSize,
		maxFrameSize:      cfg.MaxFrameSize,
		maxHeaderListSize: uint32(cfg.MaxHeaderListBytes),
	}
}

// session is the protocol state machine of one endpoint. It performs no I/O
// and starts no goroutines, which makes it directly fuzzable and keeps the
// concurrency layer thin. It is not safe for concurrent use; Conn serialises it.
type session struct {
	role    Role
	cfg     Config
	enc     *hpack.Encoder
	dec     *hpack.Decoder
	peerCfg Config
	peer    peerSettings

	streams       map[uint32]*stream
	streamCount   uint32
	nextID        uint32
	highestRemote uint32 // highest peer-initiated stream id observed

	connRecvWin  int64
	connSendWin  int64
	connConsumed int64 // received bytes not yet credited back to the peer

	cont contState

	recentClosed []uint32
	recentHead   int

	emptyStreak int

	peerWentAway bool
	goAwayLast   uint32
	closed       bool
	fatal        error

	// onPeerReady is the connection's Accept hook. It returns false when the
	// application has no room for another incoming stream, in which case the
	// stream is refused after its headers are decoded.
	onPeerReady func(*stream) bool
	// onReadyWaker wakes blocked application readers after state changes.
	onReadyWaker func()
	// onStreamDropped removes a finalized stream from the accept queue so peer
	// churn cannot grow it without bound.
	onStreamDropped func(*stream)
}

const maxRecentClosed = 64

func newSession(role Role, cfg, peerCfg Config) *session {
	cfg = cfg.normalized()
	peerCfg = peerCfg.normalized()
	s := &session{
		role:    role,
		cfg:     cfg,
		peerCfg: peerCfg,
		enc:     hpack.NewEncoder(cfg.MaxTableSize, cfg.Huffman, cfg.SensitiveHeaders),
		dec: hpack.NewDecoder(cfg.MaxTableSize, cfg.MaxHeaderBlockBytes,
			cfg.MaxHeaderListBytes, cfg.MaxHeaderFields, cfg.MaxStringBytes),
		streams:      make(map[uint32]*stream),
		nextID:       role.firstStreamID(),
		peer:         peerSettingsFrom(peerCfg),
		connRecvWin:  int64(cfg.ConnWindowSize),
		connSendWin:  int64(cfg.ConnWindowSize),
		recentClosed: make([]uint32, 0, maxRecentClosed),
	}
	s.enc.SetLimits(cfg.MaxHeaderBlockBytes, cfg.MaxHeaderListBytes)
	return s
}

// contState tracks the single open CONTINUATION sequence allowed by RFC 7540.
type contState struct {
	active     bool
	stream     uint32
	endsStream bool
	block      []byte
	frames     int
	// pending is the stream (possibly a refused placeholder) the block
	// belongs to; it stays valid across all CONTINUATION frames.
	pending *stream
}

func (s *session) fatalErr(err error) error {
	if s.fatal == nil {
		s.fatal = err
	}
	if !s.closed {
		s.closed = true
		s.dec.Close()
		s.enc.Close()
	}
	return err
}

// localError builds an error caused by this endpoint (not the peer).
func (s *session) localError(format string, args ...any) error {
	return fmt.Errorf("protocol: local: "+format, args...)
}

func (s *session) recordClosed(id uint32) {
	if len(s.recentClosed) < maxRecentClosed {
		s.recentClosed = append(s.recentClosed, id)
		return
	}
	s.recentClosed[s.recentHead] = id
	s.recentHead = (s.recentHead + 1) % maxRecentClosed
}

func (s *session) madeProgress() { s.emptyStreak = 0 }

func (s *session) noProgress(sid uint32) *ProtocolError {
	s.emptyStreak++
	if s.emptyStreak > s.cfg.MaxEmptyFrames {
		return protoErr(CodeProtocolError, 0, "peer sent %d consecutive frames without progress", s.emptyStreak)
	}
	return nil
}

// frame assembles one wire frame.
func (s *session) frame(typ, flags uint8, sid uint32, payload []byte) []byte {
	return BuildFrame(FrameHeader{Type: typ, Flags: flags, StreamID: sid}, payload)
}

func (s *session) activeStreams() uint32 { return s.streamCount }

// openStream allocates the next locally initiated stream.
func (s *session) openStream(initial []hpack.HeaderField, endStream bool) (uint32, error) {
	if s.closed {
		if s.fatal != nil {
			return 0, s.fatal
		}
		return 0, ErrConnClosed
	}
	if s.peerWentAway {
		return 0, &ProtocolError{Code: CodeRefusedStream, Detail: "peer sent GOAWAY"}
	}
	if s.streamCount >= s.peer.maxConcurrent {
		return 0, &ProtocolError{Code: CodeStreamLimitReached, Detail: "active streams at limit"}
	}
	if s.nextID > maxStreamID {
		return 0, &ProtocolError{Code: CodeStreamLimitReached, Detail: "stream id space exhausted"}
	}
	id := s.nextID
	s.nextID += 2
	st := &stream{
		id:      id,
		state:   StateOpen,
		recvWin: int64(s.cfg.InitialWindowSize),
		sendWin: int64(s.peer.initialWindowSize),
	}
	s.streams[id] = st
	s.streamCount++
	// END_STREAM is applied by buildHeaders once the block is encoded, so the
	// stream is freshly writable here.
	_ = endStream
	return id, nil
}

func (s *session) localEnd(st *stream) {
	if st.state == StateHalfClosedRemote {
		st.state = StateClosed
	} else {
		st.state = StateHalfClosedLocal
	}
	s.finalize(st)
}

func (s *session) remoteEnd(st *stream) {
	if st.state == StateHalfClosedLocal {
		st.state = StateClosed
	} else {
		st.state = StateHalfClosedRemote
	}
	s.finalize(st)
}

// finalize releases the active slot when a stream reaches StateClosed and
// removes it from the live map. The Stream handle keeps its own pointer so the
// application can still drain data buffered before the close; monotonic id
// counters classify later frames as STREAM_CLOSED without unbounded history.
func (s *session) finalize(st *stream) {
	if st.state != StateClosed || st.finalized {
		return
	}
	st.finalized = true
	// Buffered data stay readable through the Stream handle until the
	// application drains them or the connection ends; each drained octet
	// returns its credit via the normal read path.
	//
	// Every octet this stream ever charged to the connection window must be
	// returned exactly once. `winUnacked` still counts received-but-uncredited
	// octets (including bytes still buffered and readable through the handle);
	// hand them to the connection-level credit now. Stream-scoped credit is
	// meaningless once the stream is closed (the peer ignores a stream-level
	// WINDOW_UPDATE on a closed stream), so it is dropped after this transfer.
	if st.winUnacked > 0 {
		s.connConsumed += int64(st.winUnacked)
		st.winUnacked = 0
	}
	st.winCredited = 0
	if s.streamCount > 0 {
		s.streamCount--
	}
	s.recordClosed(st.id)
	if cur := s.streams[st.id]; cur == st {
		delete(s.streams, st.id)
	}
	// Drop any pending accept entry: the application can no longer receive a
	// stream that was finalized before it was accepted.
	if s.onStreamDropped != nil {
		s.onStreamDropped(st)
	}
	// Wake waiters: blocked Read/Write/OpenStream/Accept must observe the freed
	// slot and the closed stream even when the trigger was purely local.
	if s.onReadyWaker != nil {
		s.onReadyWaker()
	}
}

// closeStream terminates a stream abnormally, releasing the active slot. Data
// buffered for the application is discarded (the stream is being reset), and
// its connection-level credit is returned so the connection window cannot
// shrink permanently.
func (s *session) closeStream(st *stream, err error) {
	if st.state == StateClosed {
		return
	}
	if st.finalErr == nil {
		st.finalErr = err
	}
	st.state = StateClosed
	s.releaseBuffered(st)
	s.finalize(st)
}

// releaseBuffered returns the connection-level flow-control credit for data
// that will never be read, so a reset stream cannot permanently shrink the
// connection receive window.
func (s *session) releaseBuffered(st *stream) {
	if unread := st.queue.unread(); unread > 0 {
		s.connConsumed += int64(unread)
		if uint32(unread) <= st.winUnacked {
			st.winUnacked -= uint32(unread)
		} else {
			st.winUnacked = 0
		}
		st.queue.reset()
	}
}

// connWindowFrame returns a connection-level WINDOW_UPDATE when enough bytes
// have been consumed or discarded since the last one. It is called after each
// inbound frame so discarded stream data cannot permanently shrink the
// connection window.

func (s *session) removeStream(st *stream, err error) {
	s.closeStream(st, err)
	delete(s.streams, st.id)
}

// emitHeaders encodes a header list and splits it over HEADERS and
// CONTINUATION frames so no frame exceeds the peer's maximum frame size.
func (s *session) emitHeaders(sid uint32, fields []hpack.HeaderField, endStream bool) ([][]byte, error) {
	block, err := s.enc.Encode(fields)
	if err != nil {
		return nil, s.localError("header encode: %v", err)
	}
	return s.splitHeaderBlock(sid, block, endStream), nil
}

func (s *session) splitHeaderBlock(sid uint32, block []byte, endStream bool) [][]byte {
	max := int(s.peer.maxFrameSize)
	if len(block) <= max {
		var flags uint8 = FlagEndHeaders
		if endStream {
			flags |= FlagEndStream
		}
		return [][]byte{s.frame(FrameHeaders, flags, sid, block)}
	}
	var out [][]byte
	first := block[:max]
	var flags uint8
	if endStream {
		flags |= FlagEndStream
	}
	out = append(out, s.frame(FrameHeaders, flags, sid, first))
	block = block[max:]
	for len(block) > max {
		out = append(out, s.frame(FrameContinuation, 0, sid, block[:max]))
		block = block[max:]
	}
	out = append(out, s.frame(FrameContinuation, FlagEndHeaders, sid, block))
	return out
}

// u32 encodes a 32-bit frame payload.
func u32(v uint32) []byte {
	b := make([]byte, 4)
	binary.BigEndian.PutUint32(b, v)
	return b
}
