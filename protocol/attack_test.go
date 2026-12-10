package protocol

import (
	"encoding/binary"
	"errors"
	"testing"

	"muxstream/internal/hpack"
)

func headerBlock(t *testing.T, fields []hpack.HeaderField) []byte {
	t.Helper()
	enc := hpack.NewEncoder(4096, false, false)
	b, err := enc.Encode(fields)
	if err != nil {
		t.Fatalf("encode headers: %v", err)
	}
	return b
}

func miniCfg() Config {
	return Config{
		MaxFrameSize:          16 * 1024,
		MaxHeaderBlockBytes:   1024,
		MaxHeaderListBytes:    1024,
		MaxHeaderFields:       64,
		MaxStringBytes:        512,
		MaxStreamHeaderBytes:  2048,
		MaxConcurrentStreams:  8,
		MaxTableSize:          4096,
		InitialWindowSize:     16 * 1024,
		ConnWindowSize:        32 * 1024,
		MaxContinuationFrames: 64,
		MaxEmptyFrames:        16,
	}
}

// openStream opens peer stream 1 with a small valid header block.
func openStream(t *testing.T, sc *Script) {
	t.Helper()
	blk := headerBlock(t, []hpack.HeaderField{{Name: ":method", Value: "GET"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, blk)); err != nil {
		t.Fatalf("open stream: %v", err)
	}
}

// assertConnError requires a connection-level (non-stream) protocol error.
func assertConnError(t *testing.T, err error, code Code) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected connection error %s, got nil", code)
	}
	var se streamError
	if errors.As(err, &se) {
		t.Fatalf("expected connection error %s, got stream error %v", code, err)
	}
	var pe *ProtocolError
	if !errors.As(err, &pe) {
		t.Fatalf("expected ProtocolError, got %T %v", err, err)
	}
	if code != 0 && pe.Code != code {
		t.Fatalf("expected code %s, got %s (%v)", code, pe.Code, err)
	}
}

func assertStreamError(t *testing.T, err error, code Code) {
	t.Helper()
	var se streamError
	if !errors.As(err, &se) {
		t.Fatalf("expected stream error %s, got %T %v", code, err, err)
	}
	if code != 0 && se.Code != code {
		t.Fatalf("expected stream code %s, got %s (%v)", code, se.Code, err)
	}
}

// TestAttackFrameStructure collects hand-built frame-shape attacks.
func TestAttackFrameStructure(t *testing.T) {
	cases := []struct {
		name string
		data []byte
		want Code
	}{
		{"unknown frame type", FrameBytes(0x20, 0, 0, nil), CodeProtocolError},
		{"DATA on stream 0", FrameBytes(FrameData, 0, 0, []byte("x")), CodeProtocolError},
		{"HEADERS on stream 0", FrameBytes(FrameHeaders, FlagEndHeaders, 0, []byte{0x82}), CodeProtocolError},
		{"RST_STREAM on stream 0", FrameBytes(FrameRSTStream, 0, 0, u32(0)), CodeProtocolError},
		{"CONTINUATION on stream 0", FrameBytes(FrameContinuation, FlagEndHeaders, 0, nil), CodeProtocolError},
		{"SETTINGS on non-zero stream", FrameBytes(FrameSettings, 0, 1, nil), CodeProtocolError},
		{"PING on non-zero stream", FrameBytes(FramePing, 0, 3, make([]byte, 8)), CodeProtocolError},
		{"GOAWAY on non-zero stream", FrameBytes(FrameGoAway, 0, 2, append(u32(0), u32(0)...)), CodeProtocolError},
		{"SETTINGS bad multiple", FrameBytes(FrameSettings, 0, 0, make([]byte, 7)), CodeFrameSizeError},
		{"SETTINGS ACK with payload", FrameBytes(FrameSettings, FlagAck, 0, []byte{0, 1, 0, 0, 0, 1}), CodeFrameSizeError},
		{"PING wrong length", FrameBytes(FramePing, 0, 0, make([]byte, 7)), CodeFrameSizeError},
		{"WINDOW_UPDATE wrong length", FrameBytes(FrameWindowUpdate, 0, 0, make([]byte, 3)), CodeFrameSizeError},
		{"GOAWAY too short", FrameBytes(FrameGoAway, 0, 0, make([]byte, 7)), CodeFrameSizeError},
		{"RST_STREAM wrong length", FrameBytes(FrameRSTStream, 0, 1, make([]byte, 3)), CodeFrameSizeError},
		{"frame exceeds max size", RawFrameBytes(17*1024, FrameData, 0, 1, make([]byte, 10)), CodeFrameSizeError},
		{"reserved stream bit", RawFrameBytes(0, FrameData, 0, 0x80000001, nil), CodeProtocolError},
		{"CONTINUATION without block", FrameBytes(FrameContinuation, FlagEndHeaders, 1, []byte{0x82}), CodeProtocolError},
		{"DATA on idle peer stream", FrameBytes(FrameData, 0, 2, []byte("x")), CodeProtocolError},
		{"WINDOW_UPDATE zero stream increment zero", FrameBytes(FrameWindowUpdate, 0, 0, u32(0)), CodeZeroIncrement},
	}
	for _, c := range cases {
		sc := NewScript(RoleServer, miniCfg())
		err := sc.FeedBytes(c.data)
		assertConnError(t, err, c.want)
		_ = c.name
	}
}

// TestAttackWindowUpdate covers flow-control field attacks.
func TestAttackWindowUpdate(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	openStream(t, sc)

	// Zero increment on a live stream is a stream error.
	assertStreamError(t, sc.FeedBytes(FrameBytes(FrameWindowUpdate, 0, 1, u32(0))), CodeZeroIncrement)
	// Zero increment on the connection is a connection error.
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameWindowUpdate, 0, 0, u32(0))), CodeZeroIncrement)

	// Connection overflow: the starting window plus maxWindow exceeds 2^31-1.
	sc = NewScript(RoleServer, miniCfg())
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameWindowUpdate, 0, 0, u32(maxWindow))), CodeFlowControlError)

	// Stream overflow: adding maxWindow to a non-empty stream window overflows.
	sc = NewScript(RoleServer, miniCfg())
	openStream(t, sc)
	assertStreamError(t, sc.FeedBytes(FrameBytes(FrameWindowUpdate, 0, 1, u32(maxWindow))), CodeFlowControlError)

	// WINDOW_UPDATE on a closed stream is permitted and ignored.
	sc = NewScript(RoleServer, miniCfg())
	openStream(t, sc)
	_ = sc.FeedBytes(FrameBytes(FrameData, FlagEndStream, 1, nil))
	if err := sc.FeedBytes(FrameBytes(FrameWindowUpdate, 0, 1, u32(1))); err != nil {
		t.Fatalf("window update after close: %v", err)
	}
}

// TestAttackFlowControlUnderflow feeds more data than the advertised window.
func TestAttackFlowControlUnderflow(t *testing.T) {
	// Stream window smaller than a single frame.
	cfg := miniCfg()
	cfg.InitialWindowSize = 1024
	cfg.ConnWindowSize = 4096
	sc := NewScript(RoleServer, cfg)
	openStream(t, sc)
	assertStreamError(t, sc.FeedBytes(FrameBytes(FrameData, 0, 1, make([]byte, 2048))), CodeFlowControlError)

	// Connection window underflow takes precedence even when stream window is
	// larger; both drain independently.
	cfg = miniCfg()
	cfg.InitialWindowSize = 16384
	cfg.ConnWindowSize = 16384
	cfg.MaxFrameSize = 16384
	sc = NewScript(RoleServer, cfg)
	openStream(t, sc)
	// Filling the connection window leaves no credit for further data.
	if err := sc.FeedBytes(FrameBytes(FrameData, 0, 1, make([]byte, 16384))); err != nil {
		t.Fatalf("fill conn window: %v", err)
	}
	// Any further non-zero data underflows the connection window.
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameData, 0, 1, make([]byte, 1))), CodeFlowControlError)
}

// TestAttackStreamReuseAfterClose covers DATA and HEADERS on a closed stream.
func TestAttackStreamReuseAfterClose(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	openStream(t, sc)
	if err := sc.FeedBytes(FrameBytes(FrameData, FlagEndStream, 1, nil)); err != nil {
		t.Fatalf("close stream: %v", err)
	}
	// DATA after remote close on an otherwise open stream is a stream error.
	assertStreamError(t, sc.FeedBytes(FrameBytes(FrameData, 0, 1, []byte("late"))), CodeStreamClosed)
	// Reopening an already-used stream ID violates monotonic ordering.
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}}))), CodeProtocolError)

	// Opening an id below the high-water mark violates ordering as well.
	sc = NewScript(RoleServer, miniCfg())
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 5, headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}}))); err != nil {
		t.Fatalf("stream 5: %v", err)
	}
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 3, headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}}))), CodeProtocolError)

	// A peer opening a locally-parity stream is a connection error.
	sc = NewScript(RoleServer, miniCfg())
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 2, headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}}))), CodeProtocolError)
}

// TestAttackHeaderContinuationSequences covers header block reassembly attacks.
func TestAttackHeaderContinuationSequences(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	blk := headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}})
	// HEADERS without END_HEADERS opens a continuation sequence.
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, 0, 1, blk[:1])); err != nil {
		t.Fatalf("headers fragment: %v", err)
	}
	// Interleaving any other frame is a connection error.
	assertConnError(t, sc.FeedBytes(FrameBytes(FramePing, 0, 0, make([]byte, 8))), CodeProtocolError)

	// A valid completion on the same stream works when nothing interleaves.
	sc = NewScript(RoleServer, miniCfg())
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, 0, 1, blk[:1])); err != nil {
		t.Fatalf("headers fragment: %v", err)
	}
	if err := sc.FeedBytes(FrameBytes(FrameContinuation, FlagEndHeaders, 1, blk[1:])); err != nil {
		t.Fatalf("continuation completion: %v", err)
	}

	// An unfinished block at connection end is a protocol error.
	sc = NewScript(RoleServer, miniCfg())
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, 0, 1, blk)); err != nil {
		t.Fatalf("open block: %v", err)
	}
	if sc.Session().cont.active == false {
		t.Fatalf("expected open continuation")
	}

	// CONTINUATION on a different stream while one is open.
	sc = NewScript(RoleServer, miniCfg())
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, 0, 1, blk)); err != nil {
		t.Fatalf("open block: %v", err)
	}
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameContinuation, FlagEndHeaders, 3, blk)), CodeProtocolError)
}

func TestAttackContinuationFlood(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxEmptyFrames = 4
	sc := NewScript(RoleServer, cfg)
	blk := headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, 0, 1, blk[:1])); err != nil {
		t.Fatalf("open block: %v", err)
	}
	var err error
	for i := 0; i < 32; i++ {
		err = sc.FeedBytes(FrameBytes(FrameContinuation, 0, 1, nil))
		if err != nil {
			break
		}
	}
	assertConnError(t, err, CodeProtocolError)
}

func TestAttackZeroProgressDataSpam(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxEmptyFrames = 4
	sc := NewScript(RoleServer, cfg)
	openStream(t, sc)
	var err error
	for i := 0; i < 32; i++ {
		err = sc.FeedBytes(FrameBytes(FrameData, 0, 1, nil))
		if err != nil {
			break
		}
	}
	assertConnError(t, err, CodeProtocolError)
}

func TestAttackHeaderBudget(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxStreamHeaderBytes = 64
	sc := NewScript(RoleServer, cfg)
	openStream(t, sc)
	// Repeated headers on the same stream exceed the per-stream budget.
	var err error
	for i := 0; i < 200; i++ {
		err = sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, headerBlock(t, []hpack.HeaderField{
			{Name: "x-pad", Value: "0123456789012345678901234567890123456789"},
		})))
		if err != nil {
			break
		}
	}
	assertStreamError(t, err, CodeHeaderBudget)
}

func TestAttackHpackMalformed(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxHeaderBlockBytes = 4096
	cases := []struct {
		name string
		blk  []byte
	}{
		{"index zero", []byte{0x80}},
		{"index beyond tables", []byte{0xff, 0x7f}},
		{"literal index beyond", []byte{0x40, 0x7f, 0x00}},
		{"truncated string", []byte{0x40, 0x05, 'a'}},
		{"integer continuation too long", []byte{0x7f, 0xff, 0xff, 0xff, 0xff}},
		{"huffman bad padding", []byte{0x00, 0x83, 'x', 'x', 'x', 0x00}},
	}
	for _, c := range cases {
		sc := NewScript(RoleServer, cfg)
		err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, c.blk))
		assertConnError(t, err, CodeCompressionError)
		_ = c.name
	}

	// EOS in a Huffman literal is a compression error.
	sc := NewScript(RoleServer, cfg)
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1,
		append([]byte{0x00, 0x84, 0xff, 0xff, 0xff, 0xff}, 0x00))), CodeCompressionError)
}

func TestAttackOversizedHeaderBlock(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxHeaderBlockBytes = 16
	sc := NewScript(RoleServer, cfg)
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, make([]byte, 32))), CodeCompressionError)

	// Reassembled block crossing the limit via CONTINUATIONs.
	sc = NewScript(RoleServer, cfg)
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, 0, 1, make([]byte, 16))); err != nil {
		t.Fatalf("first fragment: %v", err)
	}
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameContinuation, FlagEndHeaders, 1, []byte{0x82})), CodeCompressionError)
}

func TestAttackConcurrencyLimit(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxConcurrentStreams = 2
	sc := NewScript(RoleServer, cfg)
	blk := headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, blk)); err != nil {
		t.Fatalf("stream 1: %v", err)
	}
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 3, blk)); err != nil {
		t.Fatalf("stream 3: %v", err)
	}
	assertStreamError(t, sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 5, blk)), CodeRefusedStream)
	// Bookkeeping stays bounded.
	if got := sc.Session().streamCount; got != 2 {
		t.Fatalf("active streams = %d want 2", got)
	}
}

func TestAttackSettingsExtremes(t *testing.T) {
	cfg := miniCfg()
	cases := []struct {
		name    string
		payload []byte
		want    Code
	}{
		{"initial window over 32-bit", settingsPayload(Setting{SettingInitialWindowSize, maxWindow + 1}), CodeFlowControlError},
		{"max frame size too small", settingsPayload(Setting{SettingMaxFrameSize, 16000}), CodeProtocolError},
		{"max frame size too large", settingsPayload(Setting{SettingMaxFrameSize, maxFrameSizeLimit + 1}), CodeProtocolError},
		{"enable push invalid", settingsPayload(Setting{SettingEnablePush, 2}), CodeProtocolError},
		{"duplicate identifiers", settingsPayload(Setting{SettingInitialWindowSize, 4000}, Setting{SettingInitialWindowSize, 8000}), CodeProtocolError},
	}
	for _, c := range cases {
		sc := NewScript(RoleServer, cfg)
		assertConnError(t, sc.FeedBytes(FrameBytes(FrameSettings, 0, 0, c.payload)), c.want)
		_ = c.name
	}

	// A legal settings frame produces an ACK.
	sc := NewScript(RoleServer, cfg)
	if err := sc.FeedBytes(FrameBytes(FrameSettings, 0, 0, settingsPayload(Setting{SettingMaxFrameSize, 16384}))); err != nil {
		t.Fatalf("legal settings: %v", err)
	}
	out := sc.Out()
	if len(out) != 1 {
		t.Fatalf("expected one ACK, got %d frames", len(out))
	}
	h, _ := ParseHeader(out[0], 1<<20)
	if h.Type != FrameSettings || h.Flags&FlagAck == 0 {
		t.Fatalf("expected SETTINGS ACK, got %s", h)
	}
}

func TestAttackPingAckAndGoAway(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	data := []byte{1, 2, 3, 4, 5, 6, 7, 8}
	if err := sc.FeedBytes(FrameBytes(FramePing, 0, 0, data)); err != nil {
		t.Fatalf("ping: %v", err)
	}
	out := sc.Out()
	if len(out) != 1 {
		t.Fatalf("expected PING ACK")
	}
	h, _ := ParseHeader(out[0], 1<<20)
	if h.Type != FramePing || h.Flags&FlagAck == 0 {
		t.Fatalf("expected PING ACK, got %s", h)
	}
	// PING ACK does not produce another ACK.
	sc = NewScript(RoleServer, miniCfg())
	if err := sc.FeedBytes(FrameBytes(FramePing, FlagAck, 0, data)); err != nil {
		t.Fatalf("ping ack: %v", err)
	}
	if len(sc.Out()) != 0 {
		t.Fatalf("PING ACK produced %d frames", len(sc.Out()))
	}

	// GOAWAY marks the session as draining and fails locally initiated streams
	// above the advertised last id.
	sc = NewScript(RoleClient, miniCfg())
	if _, err := sc.Session().openStream(nil, false); err != nil {
		t.Fatalf("open local stream: %v", err)
	}
	var payload []byte
	payload = append(payload, u32(0)...) // last-stream-id 0
	payload = append(payload, u32(uint32(CodeNoError))...)
	if err := sc.FeedBytes(FrameBytes(FrameGoAway, 0, 0, payload)); err != nil {
		t.Fatalf("goaway: %v", err)
	}
	if !sc.Session().peerWentAway {
		t.Fatal("peerWentAway not set")
	}
}

// TestAttacksNeverPanic runs every attack sample through a fresh script and
// asserts that no call panics and no session exceeds its bounds.
func TestAttacksNeverPanic(t *testing.T) {
	cfg := miniCfg()
	blk := headerBlock(t, []hpack.HeaderField{{Name: ":method", Value: "GET"}})
	samples := [][]byte{
		FrameBytes(FrameData, 0, 1, []byte("x")),
		FrameBytes(FrameHeaders, FlagEndHeaders, 1, blk),
		FrameBytes(FrameRSTStream, 0, 1, u32(3)),
		FrameBytes(FrameSettings, 0, 0, settingsPayload(Setting{SettingInitialWindowSize, 0})),
		FrameBytes(FramePing, 0, 0, make([]byte, 8)),
		FrameBytes(FrameGoAway, 0, 0, append(u32(0), u32(1)...)),
		FrameBytes(FrameWindowUpdate, 0, 1, u32(1)),
		FrameBytes(FrameContinuation, FlagEndHeaders, 1, blk),
		RawFrameBytes(0xffffff, FrameData, 0, 1, nil),
		RawFrameBytes(0, FramePing, FlagAck, 0xffffffff, nil),
	}
	for _, sample := range samples {
		func() {
			defer func() {
				if r := recover(); r != nil {
					t.Fatalf("panic on sample %x: %v", sample, r)
				}
			}()
			sc := NewScript(RoleServer, cfg)
			_ = sc.FeedBytes(sample)
		}()
	}
	// Multiple samples in one stream.
	sc := NewScript(RoleServer, cfg)
	var all []byte
	for _, s := range samples {
		all = append(all, s...)
	}
	_ = sc.FeedBytes(all)
	if sc.Session().streamCount > cfg.MaxConcurrentStreams {
		t.Fatalf("stream count %d exceeds limit", sc.Session().streamCount)
	}
}

// TestPaddedDataDoesNotLeakWindow floods padded DATA and verifies the receive
// window invariant holds: consumed, still-unacknowledged, and credited-but-not-
// yet-flushed always sum to the configured initial window. Padding must be
// credited as consumed data, otherwise it leaks window.
func TestPaddedDataDoesNotLeakWindow(t *testing.T) {
	cfg := miniCfg()
	cfg.InitialWindowSize = 4096
	cfg.ConnWindowSize = 4096
	cfg.MaxFrameSize = 16 * 1024
	sc := NewScript(RoleServer, cfg)
	openStream(t, sc)
	st := sc.Session().streams[1]
	s := sc.Session()

	for i := 0; i < 200; i++ {
		// Pad-length octet 0 plus one data octet: two octets are charged to
		// both windows, but only one is delivered.
		payload := []byte{0, 'd'}
		if err := sc.FeedBytes(FrameBytes(FrameData, FlagPadded, 1, payload)); err != nil {
			t.Fatalf("iter %d: %v", i, err)
		}
		n := st.queue.readTo(make([]byte, 1))
		s.creditConsumed(st, uint32(n))
		streamWU := false
		for _, f := range s.takeFlowControlFrames() {
			h, _ := ParseHeader(f, 1<<20)
			if h.StreamID == 1 {
				streamWU = true
			}
		}
		_ = streamWU
		if got := st.recvWin + int64(st.winUnacked) + int64(st.winCredited); got != int64(cfg.InitialWindowSize) {
			t.Fatalf("iter %d: stream invariant broken: sum=%d want %d", i, got, cfg.InitialWindowSize)
		}
		if got := s.connRecvWin + s.connConsumed; got != int64(cfg.ConnWindowSize) {
			t.Fatalf("iter %d: connection invariant broken: sum=%d want %d", i, got, cfg.ConnWindowSize)
		}
	}
	if st.recvWin < int64(cfg.InitialWindowSize)/2 {
		t.Fatalf("stream window permanently shrunk: %d", st.recvWin)
	}
}

func TestWindowUpdateReservedBitIgnored(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	openStream(t, sc)
	payload := make([]byte, 4)
	binary.BigEndian.PutUint32(payload, 0x80000001) // reserved bit + increment 1
	if err := sc.FeedBytes(FrameBytes(FrameWindowUpdate, 0, 1, payload)); err != nil {
		t.Fatalf("reserved bit: %v", err)
	}
}
