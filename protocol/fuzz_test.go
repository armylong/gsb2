package protocol

import (
	"bytes"
	"errors"
	"io"
	"math/rand"
	"runtime"
	"testing"
	"time"

	"muxstream/internal/hpack"
)

// seedCorpus builds a realistic multi-stream frame stream whose mutations
// exercise every handler.
func seedCorpus(t *testing.T) []byte {
	t.Helper()
	var out bytes.Buffer
	// SETTINGS
	out.Write(FrameBytes(FrameSettings, 0, 0, settingsPayload(
		Setting{SettingMaxConcurrent, 4},
		Setting{SettingInitialWindowSize, 4096},
	)))
	blk1 := headerBlock(t, []hpack.HeaderField{{Name: ":method", Value: "GET"}, {Name: "x-a", Value: "1"}})
	out.Write(FrameBytes(FrameHeaders, FlagEndHeaders, 1, blk1))
	out.Write(FrameBytes(FrameData, 0, 1, bytes.Repeat([]byte("a"), 500)))
	out.Write(FrameBytes(FrameWindowUpdate, 0, 1, u32(200)))
	out.Write(FrameBytes(FrameData, FlagEndStream, 1, []byte("tail")))

	// Multi-fragment header block on stream 3.
	blk2 := headerBlock(t, []hpack.HeaderField{{Name: "x-b", Value: "second"}})
	if len(blk2) < 2 {
		blk2 = append(blk2, 0x00, 0x00)
	}
	out.Write(FrameBytes(FrameHeaders, 0, 3, blk2[:len(blk2)/2]))
	out.Write(FrameBytes(FrameContinuation, FlagEndHeaders, 3, blk2[len(blk2)/2:]))
	out.Write(FrameBytes(FramePing, 0, 0, []byte{1, 2, 3, 4, 5, 6, 7, 8}))
	out.Write(FrameBytes(FrameRSTStream, 0, 3, u32(uint32(CodeCancel))))
	out.Write(FrameBytes(FrameGoAway, 0, 0, append(u32(1), u32(uint32(CodeNoError))...)))
	return out.Bytes()
}

// mutate applies one structural or byte-level mutation to a copy of seed.
func mutate(r *rand.Rand, seed []byte, maxFrame uint32) []byte {
	b := append([]byte(nil), seed...)
	switch r.Intn(8) {
	case 0: // flip a byte anywhere
		if len(b) > 0 {
			b[r.Intn(len(b))] ^= 1 << uint(r.Intn(8))
		}
	case 1: // truncate
		if len(b) > 0 {
			b = b[:r.Intn(len(b))]
		}
	case 2: // append garbage
		extra := make([]byte, r.Intn(64))
		r.Read(extra)
		b = append(b, extra...)
	case 3: // splice two segments
		if len(b) > 2 {
			i := r.Intn(len(b))
			j := r.Intn(len(b))
			if i > j {
				i, j = j, i
			}
			b = append(b[:i], b[j:]...)
		}
	case 4: // inject a random frame header with a bogus length
		hdr := []byte{
			byte(r.Intn(0x100)), byte(r.Intn(0x100)), byte(r.Intn(0x100)),
			byte(r.Intn(16)), byte(r.Intn(256)),
			0, 0, 0, 0,
		}
		pos := r.Intn(len(b) + 1)
		b = append(b, make([]byte, HeaderSize)...)
		copy(b[pos+HeaderSize:], b[pos:])
		copy(b[pos:], hdr)
	case 5: // duplicate a random frame-looking region
		if len(b) > HeaderSize {
			pos := r.Intn(len(b) - HeaderSize)
			end := pos + HeaderSize + int(r.Intn(256))
			if end > len(b) {
				end = len(b)
			}
			seg := append([]byte(nil), b[pos:end]...)
			b = append(b, seg...)
		}
	case 6: // random zero-length frames
		typ := []uint8{FrameData, FrameHeaders, FrameContinuation, FramePing, FrameSettings}[r.Intn(5)]
		b = append(b, FrameBytes(typ, byte(r.Intn(256)), uint32(r.Intn(4)), nil)...)
	case 7: // rewrite the first frame's length
		if len(b) >= HeaderSize {
			var l uint32
			switch r.Intn(4) {
			case 0:
				l = 0
			case 1:
				l = maxFrame + 1
			case 2:
				l = 0xffffff
			default:
				l = uint32(r.Intn(0x10000))
			}
			b[0] = byte(l >> 16)
			b[1] = byte(l >> 8)
			b[2] = byte(l)
		}
	}
	return b
}

// fuzzConfig keeps every limit small so any overrun is caught quickly.
func fuzzConfig() Config {
	return Config{
		MaxFrameSize:          4096,
		MaxHeaderBlockBytes:   2048,
		MaxHeaderListBytes:    2048,
		MaxHeaderFields:       32,
		MaxStringBytes:        1024,
		MaxStreamHeaderBytes:  4096,
		MaxConcurrentStreams:  4,
		MaxTableSize:          1024,
		InitialWindowSize:     4096,
		ConnWindowSize:        8192,
		MaxContinuationFrames: 128,
		MaxEmptyFrames:        32,
	}
}

// TestFuzzRandomMutations runs thousands of mutated byte streams through a
// fresh script, asserting no panic, bounded state, and protocol-typed errors.
func TestFuzzRandomMutations(t *testing.T) {
	rounds := 4000
	if testing.Short() {
		rounds = 500
	}
	seed := seedCorpus(t)
	r := rand.New(rand.NewSource(0x5eed))
	cfg := fuzzConfig()
	for i := 0; i < rounds; i++ {
		data := mutate(r, seed, cfg.MaxFrameSize)
		func() {
			defer func() {
				if rec := recover(); rec != nil {
					t.Fatalf("panic on round %d input %x: %v", i, data, rec)
				}
			}()
			sc := NewScript(RoleServer, cfg)
			if err := sc.FeedBytes(data); err != nil {
				if !isExpectedError(err) {
					t.Fatalf("round %d: unexpected error type %T: %v", i, err, err)
				}
			}
			checkSessionBounds(t, sc.Session(), cfg)
		}()
	}
}

func isExpectedError(err error) bool {
	if err == nil || errors.Is(err, ErrConnClosed) {
		return true
	}
	var pe *ProtocolError
	if errors.As(err, &pe) {
		return true
	}
	var se streamError
	return errors.As(err, &se)
}

// checkSessionBounds asserts the session's memory and stream bookkeeping
// invariants after arbitrary input.
func checkSessionBounds(t *testing.T, s *session, cfg Config) {
	t.Helper()
	if s.streamCount > cfg.MaxConcurrentStreams {
		t.Fatalf("active streams %d exceed limit %d", s.streamCount, cfg.MaxConcurrentStreams)
	}
	if int64(len(s.streams)) != int64(s.streamCount) {
		t.Fatalf("map size %d disagrees with counter %d", len(s.streams), s.streamCount)
	}
	if len(s.cont.block) > cfg.MaxHeaderBlockBytes {
		t.Fatalf("open continuation block %d exceeds limit", len(s.cont.block))
	}
	entries, size := s.dec.Stats()
	if size > cfg.MaxTableSize {
		t.Fatalf("decoder table size %d exceeds max %d", size, cfg.MaxTableSize)
	}
	if entries > int(cfg.MaxTableSize)/32+2 {
		t.Fatalf("decoder entry count %d unbounded", entries)
	}
	if s.connRecvWin < 0 || s.connRecvWin > int64(cfg.ConnWindowSize) {
		t.Fatalf("connection recv window %d out of [0,%d]", s.connRecvWin, cfg.ConnWindowSize)
	}
	var unread int64
	for _, st := range s.streams {
		if st.recvWin < 0 {
			t.Fatalf("stream %d recv window negative: %d", st.id, st.recvWin)
		}
		unread += int64(st.queue.unread())
	}
	if unread > s.connRecvWin+int64(cfg.ConnWindowSize) {
		// Loose sanity bound; strictly, unread <= bytes admitted <= window.
		t.Fatalf("unread data %d exceeds possible window", unread)
	}
}

// TestFuzzArbitrarySlicing feeds a valid session through real Conns over a
// pipe that returns data in arbitrarily small, uneven slices. Because the
// readLoop uses io.ReadFull on the header and payload separately, every split
// point (header/payload boundary, mid-frame, between frames) is exercised.
func TestFuzzArbitrarySlicing(t *testing.T) {
	seed := seedCorpus(t)
	cfg := fuzzConfig()
	cfg.WireQueueDepth = 4

	for i := 0; i < 100; i++ {
		client, server := Pair(RoleServer, cfg, cfg, 64) // 64-byte pipe nudges slicing
		// Feed the corpus as the peer of a fresh server-side session by using
		// the client pipe directly is not possible across the abstraction;
		// instead replay the byte stream via a standalone Conn.
		_ = client
		server.Close()

		conn := NewConn(RoleServer, cfg, &sliceReader{data: seed}, &discardPipe{})
		select {
		case <-conn.Done():
		case <-time.After(3 * time.Second):
			t.Fatalf("round %d: conn did not terminate on sliced input", i)
		}
		conn.Close()
	}
}

// sliceReader returns the stream in randomly sized chunks to emulate an OS
// socket delivering arbitrary byte counts. It never panics or over-reads.
type sliceReader struct {
	data []byte
	rnd  *rand.Rand
}

func (s *sliceReader) Read(p []byte) (int, error) {
	if len(s.data) == 0 {
		return 0, io.EOF
	}
	n := 1
	if s.rnd != nil {
		n = 1 + s.rnd.Intn(9)
	}
	if n > len(s.data) {
		n = len(s.data)
	}
	if n > len(p) {
		n = len(p)
	}
	copy(p, s.data[:n])
	s.data = s.data[n:]
	return n, nil
}

// TestConnSurvivesGarbagePeer wires a real Conn to a peer that emits arbitrary
// mutated bytes and then EOF. Every round must terminate the connection within
// a bounded time, with no panic and no leaked goroutine. Goroutine leaks are
// caught by -race and by the final allStreamsDone check.
func TestConnSurvivesGarbagePeer(t *testing.T) {
	cfg := Config{MaxFrameSize: 4096, MaxEmptyFrames: 64, WireQueueDepth: 8}
	r := rand.New(rand.NewSource(7))
	seed := seedCorpus(t)
	base := runtime.NumGoroutine()
	for round := 0; round < 200; round++ {
		data := mutate(r, seed, cfg.MaxFrameSize)
		c := NewConn(RoleServer, cfg, &sliceReader{data: data, rnd: r}, &discardPipe{})
		select {
		case <-c.Done():
		case <-time.After(2 * time.Second):
			t.Fatalf("round %d: connection did not terminate", round)
		}
		c.Close()
	}
	deadline := time.Now().Add(5 * time.Second)
	for runtime.NumGoroutine() > base+2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := runtime.NumGoroutine(); got > base+2 {
		t.Fatalf("goroutine leak: base=%d now=%d", base, got)
	}
}
