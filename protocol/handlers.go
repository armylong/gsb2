package protocol

import (
	"errors"

	"muxstream/internal/hpack"
)

// streamError marks a fault confined to one stream: the connection survives
// and the peer receives RST_STREAM.
type streamError struct{ *ProtocolError }

func errStream(code Code, sid uint32, format string, args ...any) error {
	return streamError{protoErr(code, sid, format, args...)}
}

// handleFrame validates and applies one decoded frame. The returned frames are
// responses the endpoint must emit (ACKs, RST_STREAM, WINDOW_UPDATE...).
//
// Error model: a *ProtocolError with Stream == 0 (or any non-stream Error)
// aborts the connection; a streamError aborts only that stream, after which
// the caller queues the RST_STREAM it carries. The session itself never panics.
func (s *session) handleFrame(h FrameHeader, payload []byte) ([][]byte, error) {
	out, err := s.dispatch(h, payload)
	if err != nil {
		var se streamError
		if errors.As(err, &se) {
			s.abortStream(h.StreamID, se.ProtocolError)
		}
	}
	return out, err
}

// abortStream applies the state-machine consequence of a stream-level fault:
// the stream is closed, its buffer discarded, its slot released, and any open
// header block for it dropped. The caller only has to emit RST_STREAM.
func (s *session) abortStream(id uint32, pe *ProtocolError) {
	if s.cont.active && (s.cont.stream == id || (s.cont.pending != nil && s.cont.pending.id == id)) {
		s.cont = contState{}
	}
	if st := s.streams[id]; st != nil {
		if st.finalErr == nil {
			st.finalErr = errors.Join(ErrStreamReset, pe)
		}
		s.closeStream(st, errors.Join(ErrStreamReset, pe))
		delete(s.streams, id)
	}
}

func (s *session) dispatch(h FrameHeader, payload []byte) ([][]byte, error) {
	if s.closed {
		if s.fatal != nil {
			return nil, s.fatal
		}
		return nil, ErrConnClosed
	}

	switch h.Type {
	case FrameData, FrameHeaders, FrameRSTStream, FrameContinuation:
		if h.StreamID == 0 {
			return nil, protoErr(CodeProtocolError, 0, "%s frame on stream 0", typeName(h.Type))
		}
	case FrameWindowUpdate:
		// WINDOW_UPDATE is legal on stream 0 (connection window) and on
		// individual streams; handleWindowUpdate distinguishes them.
	case FrameSettings, FramePing, FrameGoAway:
		if h.StreamID != 0 {
			return nil, protoErr(CodeProtocolError, 0, "%s frame on stream %d", typeName(h.Type), h.StreamID)
		}
	default:
		return nil, protoErr(CodeProtocolError, h.StreamID, "unknown frame type 0x%x", h.Type)
	}

	if s.cont.active {
		if h.Type != FrameContinuation || h.StreamID != s.cont.stream {
			return nil, protoErr(CodeProtocolError, h.StreamID,
				"frame type 0x%x while CONTINUATION open on stream %d", h.Type, s.cont.stream)
		}
	} else if h.Type == FrameContinuation {
		return nil, protoErr(CodeProtocolError, h.StreamID, "CONTINUATION without an open header block")
	}

	switch h.Type {
	case FrameData:
		return s.handleData(h, payload)
	case FrameHeaders:
		return s.handleHeaders(h, payload)
	case FrameContinuation:
		return s.handleContinuation(h, payload)
	case FrameRSTStream:
		return s.handleRSTStream(h, payload)
	case FrameSettings:
		return s.handleSettings(h, payload)
	case FramePing:
		return s.handlePing(h, payload)
	case FrameGoAway:
		return s.handleGoAway(h, payload)
	case FrameWindowUpdate:
		return s.handleWindowUpdate(h, payload)
	}
	return nil, protoErr(CodeProtocolError, h.StreamID, "unhandled frame type 0x%x", h.Type)
}

func typeName(t uint8) string {
	switch t {
	case FrameData:
		return "DATA"
	case FrameHeaders:
		return "HEADERS"
	case FrameRSTStream:
		return "RST_STREAM"
	case FrameSettings:
		return "SETTINGS"
	case FramePing:
		return "PING"
	case FrameGoAway:
		return "GOAWOWAY"
	case FrameWindowUpdate:
		return "WINDOW_UPDATE"
	case FrameContinuation:
		return "CONTINUATION"
	}
	return "UNKNOWN"
}

// streamForData classifies a DATA/RST target and returns the live stream or an
// error. Closed IDs are distinguished from idle ones using only monotonic
// counters, so classification needs no unbounded history.
func (s *session) classifyStream(id uint32, frame string) (*stream, error) {
	if st := s.streams[id]; st != nil {
		return st, nil
	}
	if s.role.parity(id) {
		// Locally initiated: every id below nextID was opened at some point.
		if id < s.nextID {
			return nil, errStream(CodeStreamClosed, id, "%s on closed stream %d", frame, id)
		}
		return nil, protoErr(CodeProtocolError, id, "%s on idle local stream %d", frame, id)
	}
	// Peer initiated: every id <= highestRemote was opened at some point.
	if s.highestRemote != 0 && id <= s.highestRemote {
		return nil, errStream(CodeStreamClosed, id, "%s on closed stream %d", frame, id)
	}
	return nil, protoErr(CodeProtocolError, id, "%s on idle peer stream %d", frame, id)
}

func (s *session) handleData(h FrameHeader, payload []byte) ([][]byte, error) {
	// Connection-level flow control is charged and settled FIRST, before any
	// stream classification. The sender debited these octets from its
	// connection send window regardless of what this endpoint thinks of the
	// stream, so symmetric accounting here is the only way a later
	// WINDOW_UPDATE can restore both sides. Doing this before classification
	// also covers DATA for closed, refused, or already-finalized streams, whose
	// stream-level credit must be discarded rather than silently retained.
	// (RFC 7540 Sections 5.1 and 6.9.)
	raw := int64(h.Length)
	if raw > s.connRecvWin {
		return nil, protoErr(CodeFlowControlError, h.StreamID,
			"connection receive window underflow: %d > %d", raw, s.connRecvWin)
	}

	body, perr := stripPadding(payload, h.Flags&FlagPadded != 0, h.Type, h.StreamID)
	if perr != nil {
		// Malformed padding is a connection error; the connection dies, so the
		// window it consumed no longer matters.
		return nil, perr
	}

	st, err := s.classifyStream(h.StreamID, "DATA")
	if err != nil {
		// The stream cannot accept the data: charge the connection window and
		// immediately return all `raw` octets as consumed, then fail the frame.
		s.connRecvWin -= raw
		s.connConsumed += raw
		return nil, err
	}
	if st.state.closedRemote() {
		s.connRecvWin -= raw
		s.connConsumed += raw
		return nil, errStream(CodeStreamClosed, h.StreamID, "DATA on stream in %s", st.state)
	}
	if raw > st.recvWin {
		// The stream is over its own window, but the connection window still
		// absorbed the frame and is credited back. The stream is reset by the
		// caller, which discards any buffered data and its credit.
		s.connRecvWin -= raw
		s.connConsumed += raw
		return nil, errStream(CodeFlowControlError, h.StreamID,
			"stream receive window underflow: %d > %d", raw, st.recvWin)
	}

	if h.Length == 0 {
		if h.Flags&FlagEndStream == 0 {
			if perr := s.noProgress(h.StreamID); perr != nil {
				return nil, perr
			}
		} else {
			s.madeProgress()
		}
	} else {
		s.connRecvWin -= raw
		st.recvWin -= raw
		st.winUnacked += uint32(raw)
		st.queue.append(body)
		// Padding and the pad-length octet were charged but are never
		// delivered; credit them back immediately so a padded-DATA flood
		// cannot shrink the windows.
		if pad := raw - int64(len(body)); pad > 0 {
			if uint32(pad) <= st.winUnacked {
				st.winUnacked -= uint32(pad)
			} else {
				st.winUnacked = 0
			}
			st.winCredited += uint32(pad)
			s.connConsumed += pad
		}
		s.madeProgress()
	}

	if h.Flags&FlagEndStream != 0 {
		s.remoteEnd(st)
		s.madeProgress()
	}
	if s.onReadyWaker != nil {
		s.onReadyWaker()
	}
	return nil, nil
}

func (s *session) handleHeaders(h FrameHeader, payload []byte) ([][]byte, error) {
	block, perr := stripPadding(payload, h.Flags&FlagPadded != 0, h.Type, h.StreamID)
	if perr != nil {
		return nil, perr
	}
	if len(block) > s.cfg.MaxHeaderBlockBytes {
		return nil, protoErr(CodeCompressionError, h.StreamID,
			"header block %d octets exceeds %d", len(block), s.cfg.MaxHeaderBlockBytes)
	}

	var st *stream
	var out [][]byte
	if existing := s.streams[h.StreamID]; existing != nil {
		st = existing
		if st.state.closedRemote() {
			// The block MUST still be decoded: HPACK's dynamic table is
			// connection-scoped, and the peer's encoder has already applied
			// every representation in it. Skipping the decode here would leave
			// this decoder one block behind and corrupt every later block.
			if _, derr := s.dec.Decode(block); derr != nil {
				return nil, protoErr(CodeCompressionError, 0, "header decode on stream %d: %v", h.StreamID, derr)
			}
			return nil, errStream(CodeStreamClosed, h.StreamID, "HEADERS on %s stream", st.state)
		}
		s.madeProgress()
	} else {
		if s.role.parity(h.StreamID) {
			return nil, protoErr(CodeProtocolError, h.StreamID, "peer opened locally reserved stream id %d", h.StreamID)
		}
		if s.highestRemote != 0 && h.StreamID <= s.highestRemote {
			// Opening a stream with an id not greater than a previously opened
			// one is an ordering violation, not a benign late frame: RFC 7540
			// Section 5.1.1 requires strictly increasing identifiers.
			return nil, protoErr(CodeProtocolError, h.StreamID,
				"out-of-order stream id %d after %d", h.StreamID, s.highestRemote)
		}
		// Out-of-order (skipped) peer ids are legal in RFC 7540 as long as they
		// strictly increase; ids below the high-water mark are not.
		overLimit := s.streamCount >= s.cfg.MaxConcurrentStreams
		s.highestRemote = h.StreamID
		st = &stream{
			id:      h.StreamID,
			state:   StateOpen,
			recvWin: int64(s.cfg.InitialWindowSize),
			sendWin: int64(s.peer.initialWindowSize),
		}
		if overLimit {
			// The header block must still be decoded so HPACK state stays in
			// sync with the peer; the stream is then reset without ever being
			// counted as active. It is tracked separately so DATA arriving
			// before we finish decoding is rejected as closed, not idle.
			st.refuse = true
			s.recordClosed(h.StreamID)
		} else {
			s.streams[h.StreamID] = st
			s.streamCount++
		}
		s.madeProgress()
	}

	if h.Flags&FlagEndHeaders == 0 {
		if len(block) == 0 {
			if perr := s.noProgress(h.StreamID); perr != nil {
				return nil, perr
			}
		}
		s.cont.active = true
		s.cont.stream = h.StreamID
		s.cont.pending = st
		s.cont.endsStream = h.Flags&FlagEndStream != 0
		s.cont.block = append(s.cont.block[:0], block...)
		s.cont.frames = 0
		return out, nil
	}
	return s.finishHeaders(st, block, h.Flags&FlagEndStream != 0)
}

func (s *session) handleContinuation(h FrameHeader, payload []byte) ([][]byte, error) {
	s.cont.frames++
	if s.cont.frames > s.cfg.MaxContinuationFrames {
		return nil, protoErr(CodeCompressionError, h.StreamID,
			"header block spans more than %d CONTINUATION frames", s.cfg.MaxContinuationFrames)
	}
	if len(payload) == 0 {
		if perr := s.noProgress(h.StreamID); perr != nil {
			return nil, perr
		}
	} else {
		s.madeProgress()
	}
	if len(s.cont.block)+len(payload) > s.cfg.MaxHeaderBlockBytes {
		s.cont = contState{}
		return nil, protoErr(CodeCompressionError, h.StreamID,
			"reassembled header block exceeds %d octets", s.cfg.MaxHeaderBlockBytes)
	}
	s.cont.block = append(s.cont.block, payload...)
	if h.Flags&FlagEndHeaders == 0 {
		return nil, nil
	}

	sid := s.cont.stream
	endsStream := s.cont.endsStream
	block := s.cont.block
	st := s.cont.pending
	s.cont = contState{}
	if st == nil {
		// Decode to keep HPACK state aligned, then report the stream error.
		if _, derr := s.dec.Decode(block); derr != nil {
			return nil, protoErr(CodeCompressionError, 0, "header decode on stream %d: %v", sid, derr)
		}
		return nil, errStream(CodeStreamClosed, sid, "header block completed after stream close")
	}
	return s.finishHeaders(st, block, endsStream)
}

func (s *session) finishHeaders(st *stream, block []byte, endStream bool) ([][]byte, error) {
	// The block is ALWAYS decoded, even when the stream will be refused or is
	// over budget: HPACK table state is shared by the whole connection, and
	// skipping a block would desynchronise this decoder from the peer encoder
	// and corrupt every later header block. The decode itself is bounded by
	// MaxHeaderBlockBytes / MaxHeaderListBytes, so this cannot be abused.
	fields, err := s.dec.Decode(block)
	if err != nil {
		// HPACK state is connection-wide; a compression fault is fatal.
		return nil, protoErr(CodeCompressionError, 0, "header decode on stream %d: %v", st.id, err)
	}
	if st.refuse {
		// The block was decoded (keeping HPACK in sync) but the stream is
		// rejected without being counted active.
		delete(s.streams, st.id)
		return nil, errStream(CodeRefusedStream, st.id, "refused: concurrent limit or accept queue full")
	}
	for _, f := range fields {
		st.headerBytes += len(f.Name) + len(f.Value)
	}
	if st.headerBytes > s.cfg.MaxStreamHeaderBytes {
		return nil, errStream(CodeHeaderBudget, st.id, "stream header budget exhausted")
	}
	st.headers = fields
	if !st.notified && s.role.peer().parity(st.id) {
		if s.onPeerReady != nil && !s.onPeerReady(st) {
			st.refuse = true
			return nil, errStream(CodeRefusedStream, st.id, "application accept queue full")
		}
		st.notified = true
	}
	if s.onReadyWaker != nil {
		s.onReadyWaker()
	}
	s.madeProgress()
	if endStream {
		s.remoteEnd(st)
	}
	return nil, nil
}

func (s *session) handleRSTStream(h FrameHeader, payload []byte) ([][]byte, error) {
	code, perr := parseRST(payload, h.StreamID)
	if perr != nil {
		return nil, perr
	}
	st, err := s.classifyStream(h.StreamID, "RST_STREAM")
	if err != nil {
		// RST_STREAM on an idle stream is a connection error per RFC 7540;
		// on a closed stream it may be ignored.
		if se, ok := err.(streamError); ok && se.Code == CodeStreamClosed {
			return nil, nil
		}
		return nil, err
	}
	if s.cont.active && s.cont.stream == st.id {
		// A reset may legally abort an open header block.
		s.cont = contState{}
	}
	s.removeStream(st, errors.Join(ErrStreamReset, &ProtocolError{Code: code, Stream: st.id, Detail: "peer reset"}))
	s.madeProgress()
	return nil, nil
}

func (s *session) handleSettings(h FrameHeader, payload []byte) ([][]byte, error) {
	sf, perr := ParseSettings(payload, h.Flags)
	if perr != nil {
		return nil, perr
	}
	if sf.Ack {
		s.madeProgress()
		return nil, nil
	}
	for _, set := range sf.Settings {
		if perr := set.Validate(); perr != nil {
			return nil, perr
		}
	}
	oldInit := int64(s.peer.initialWindowSize)
	// Duplicate identifiers must be rejected: applying them one by one would
	// double-apply window deltas and other side effects.
	seen := make(map[uint16]bool, len(sf.Settings))
	for _, set := range sf.Settings {
		if seen[set.ID] {
			return nil, protoErr(CodeProtocolError, 0, "duplicate SETTINGS identifier 0x%x", set.ID)
		}
		seen[set.ID] = true
	}
	for _, set := range sf.Settings {
		switch set.ID {
		case SettingHeaderTableSize:
			s.peer.headerTableSize = set.Value
			s.enc.SetMaxAllowed(set.Value)
			if cur := s.enc.TableSize(); cur > set.Value {
				s.enc.SetTableSize(set.Value)
			}
		case SettingEnablePush:
			// This engine never pushes; the value is validated above.
		case SettingMaxConcurrent:
			s.peer.maxConcurrent = set.Value
		case SettingInitialWindowSize:
			s.peer.initialWindowSize = set.Value
			delta := int64(set.Value) - oldInit
			if delta > 0 {
				// RFC 7540 Section 6.9.2: increasing the initial window must not
				// push any existing stream window above 2^31-1.
				for _, st := range s.streams {
					if st.sendWin+delta > maxWindow {
						return nil, protoErr(CodeFlowControlError, 0,
							"initial window increase overflows stream %d window", st.id)
					}
				}
			}
			for _, st := range s.streams {
				st.sendWin += delta
			}
		case SettingMaxFrameSize:
			s.peer.maxFrameSize = set.Value
		case SettingMaxHeaderListSize:
			s.peer.maxHeaderListSize = set.Value
		}
	}
	s.madeProgress()
	return [][]byte{s.frame(FrameSettings, FlagAck, 0, nil)}, nil
}

func (s *session) handlePing(h FrameHeader, payload []byte) ([][]byte, error) {
	ack, data, perr := parsePing(payload, h.Flags, h.StreamID)
	if perr != nil {
		return nil, perr
	}
	if ack {
		s.madeProgress()
		return nil, nil
	}
	s.madeProgress()
	return [][]byte{s.frame(FramePing, FlagAck, 0, data)}, nil
}

func (s *session) handleGoAway(h FrameHeader, payload []byte) ([][]byte, error) {
	last, _, _, perr := parseGoAway(payload)
	if perr != nil {
		return nil, perr
	}
	s.peerWentAway = true
	s.goAwayLast = last
	// Streams we initiated above the peer's last-processed id will never
	// complete; fail them explicitly.
	for id, st := range s.streams {
		if s.role.parity(id) && id > last {
			s.removeStream(st, &ProtocolError{Code: CodeRefusedStream, Stream: id, Detail: "beyond GOAWAY last stream"})
		}
	}
	s.madeProgress()
	return nil, nil
}

func (s *session) handleWindowUpdate(h FrameHeader, payload []byte) ([][]byte, error) {
	inc, perr := parseWindowUpdate(payload, h.StreamID)
	if perr != nil {
		// A zero increment is a connection error on stream 0 and a stream error
		// on any individual stream (RFC 7540 Section 6.9).
		if perr.Code == CodeZeroIncrement && h.StreamID != 0 {
			return nil, errStream(CodeZeroIncrement, h.StreamID, "WINDOW_UPDATE increment is zero")
		}
		return nil, perr
	}
	if h.StreamID == 0 {
		if int64(inc) > maxWindow-s.connSendWin {
			return nil, protoErr(CodeFlowControlError, 0,
				"connection send window overflow: %d + %d", s.connSendWin, inc)
		}
		s.connSendWin += int64(inc)
		s.madeProgress()
		return nil, nil
	}
	st, err := s.classifyStream(h.StreamID, "WINDOW_UPDATE")
	if err != nil {
		if se, ok := err.(streamError); ok && se.Code == CodeStreamClosed {
			// Window updates for closed streams are permitted and ignored.
			return nil, nil
		}
		return nil, err
	}
	if !st.state.active() {
		return nil, nil
	}
	if int64(inc) > maxWindow-st.sendWin {
		return nil, errStream(CodeFlowControlError, st.id,
			"stream send window overflow: %d + %d", st.sendWin, inc)
	}
	st.sendWin += int64(inc)
	s.madeProgress()
	return nil, nil
}

// ---- outbound data path ------------------------------------------------------

// checkReadable returns a stream that can be written to.
func (s *session) writableStream(id uint32, what string) (*stream, error) {
	st := s.streams[id]
	if st == nil {
		return nil, s.localError("%s: unknown stream %d", what, id)
	}
	if st.state.closedLocal() {
		return nil, s.localError("%s: stream %d is %s", what, id, st.state)
	}
	return st, nil
}

// buildHeaders emits HEADERS [+ CONTINUATION] for a locally initiated stream.
func (s *session) buildHeaders(id uint32, fields []hpack.HeaderField, endStream bool) ([][]byte, error) {
	st, err := s.writableStream(id, "send headers")
	if err != nil {
		return nil, err
	}
	frames, err := s.emitHeaders(id, fields, endStream)
	if err != nil {
		// Encoder state has already advanced by the partial encoding; the
		// connection cannot continue safely.
		return nil, s.fatalErr(err)
	}
	st.headers = fields
	if endStream {
		s.localEnd(st)
	}
	return frames, nil
}

// buildData splits src into frames honouring both flow-control windows and the
// peer's maximum frame size. It returns the frames and the bytes queued; the
// caller passes queued bytes to wire and may call repeatedly.
//
// It does not consume any window if nothing can be sent.
func (s *session) buildData(id uint32, src []byte, endStream bool) ([][]byte, int, error) {
	st, err := s.writableStream(id, "send data")
	if err != nil {
		return nil, 0, err
	}
	if len(src) == 0 {
		if endStream {
			s.localEnd(st)
			return [][]byte{s.frame(FrameData, FlagEndStream, id, nil)}, 0, nil
		}
		return nil, 0, nil
	}
	var out [][]byte
	sent := 0
	maxFrame := int64(s.peer.maxFrameSize)
	for sent < len(src) {
		avail := s.connSendWin
		if st.sendWin < avail {
			avail = st.sendWin
		}
		if avail <= 0 {
			break
		}
		n := int64(len(src) - sent)
		if n > maxFrame {
			n = maxFrame
		}
		if n > avail {
			n = avail
		}
		frag := src[sent : sent+int(n)]
		flags := uint8(0)
		if sent+int(n) == len(src) && endStream {
			flags |= FlagEndStream
		}
		out = append(out, s.frame(FrameData, flags, id, frag))
		s.connSendWin -= n
		st.sendWin -= n
		sent += int(n)
		if !st.state.active() {
			break
		}
	}
	if sent == len(src) && endStream {
		s.localEnd(st)
	}
	return out, sent, nil
}

// creditConsumed accounts for bytes the application consumed. It only updates
// counters; the writer goroutine turns owed credit into WINDOW_UPDATE frames
// (see session.takeFlowControlFrames). Counting here instead of emitting
// immediately prevents both threshold deadlock (credit stalled below a flush
// point) and control-queue overflow (dropped WUs, which desynchronise flow
// control permanently).
func (s *session) creditConsumed(st *stream, n uint32) {
	if st == nil || n == 0 {
		return
	}
	if n > st.winUnacked {
		n = st.winUnacked
	}
	st.winUnacked -= n
	st.winCredited += n
	s.connConsumed += int64(n)
}

// takeFlowControlFrames converts all owed credit into WINDOW_UPDATE frames and
// clears the counters. It must be called with mu held. The caller is the
// writer goroutine, which writes these frames directly so they can never be
// dropped or reordered ahead of a header block.
func (s *session) takeFlowControlFrames() [][]byte {
	var out [][]byte
	var dead []uint32
	for id, st := range s.streams {
		if st.winCredited == 0 {
			continue
		}
		inc := st.winCredited
		room := maxWindow - st.recvWin
		if int64(inc) > room {
			inc = uint32(room)
		}
		if inc == 0 {
			continue
		}
		st.recvWin += int64(inc)
		st.winCredited -= inc
		out = append(out, s.frame(FrameWindowUpdate, 0, id, u32(inc)))
	}
	_ = dead
	if s.connConsumed > 0 {
		inc := s.connConsumed
		if inc > maxWindow-s.connRecvWin {
			inc = maxWindow - s.connRecvWin
		}
		if inc > 0 {
			s.connRecvWin += inc
			s.connConsumed -= inc
			out = append(out, s.frame(FrameWindowUpdate, 0, 0, u32(uint32(inc))))
		}
	}
	return out
}

// buildRSTStream terminates a locally decided stream. Because closing may
// discard buffered data, it also returns any connection-level window credit
// that discard released; without that, repeatedly resetting streams with unread
// data would permanently shrink the connection window and stall the peer.
func (s *session) buildRSTStream(id uint32, code Code) [][]byte {
	if st := s.streams[id]; st != nil {
		s.removeStream(st, &ProtocolError{Code: code, Stream: id, Detail: "local reset"})
	}
	return [][]byte{s.frame(FrameRSTStream, 0, id, u32(uint32(code)))}
}
