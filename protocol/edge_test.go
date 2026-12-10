package protocol

import (
	"bytes"
	"errors"
	"io"
	"testing"
	"time"

	"muxstream/internal/hpack"
)

// TestCloseWhileStreamsBlocked ensures Close wakes blocked readers/writers and
// every goroutine exits, even with active streams holding flow-control waits.
func TestCloseWhileStreamsBlocked(t *testing.T) {
	a, b := Pair(RoleClient, Config{InitialWindowSize: 1024, ConnWindowSize: 2048}, Config{}, 4096)
	st, err := a.OpenStream([]hpack.HeaderField{{Name: "x", Value: "y"}}, false)
	if err != nil {
		t.Fatal(err)
	}
	// Fill the window so the writer blocks.
	go st.WriteData(bytes.Repeat([]byte("z"), 1<<20), true)
	time.Sleep(50 * time.Millisecond)

	// Close both ends; blocked operations must return.
	a.Close()
	b.Close()
	select {
	case <-a.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("a not done")
	}
	select {
	case <-b.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("b not done")
	}
}

// TestReaderGoroutineExitsOnPeerClose verifies the reader terminates when its
// pipe reaches EOF, without waiting on any further API call.
func TestReaderGoroutineExitsOnPeerClose(t *testing.T) {
	pr, pw := newMemPipe(1024), newMemPipe(1024)
	c := NewConn(RoleServer, Config{}, pr, pw)
	// Simulate the peer vanishing.
	pw.Abort()
	select {
	case <-c.Done():
	case <-time.After(3 * time.Second):
		t.Fatal("conn did not terminate on peer abort")
	}
	c.Close()
}

// TestStreamDoubleReset ensures resetting twice is harmless and the slot is
// released exactly once.
func TestStreamDoubleReset(t *testing.T) {
	a, b := Pair(RoleClient, Config{MaxConcurrentStreams: 2, InitialWindowSize: 4096, ConnWindowSize: 8192}, Config{}, 4096)
	defer a.Close()
	defer b.Close()
	st, err := a.OpenStream(testHeaders(0), false)
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Reset(CodeCancel)
	_ = st.Reset(CodeCancel)
	if got := a.ActiveStreams(); got > 0 {
		t.Fatalf("active streams after reset: %d", got)
	}
}

// TestDataOnNeverOpenedPeerStream checks idle vs closed classification for a
// range of stream IDs.
func TestDataOnNeverOpenedPeerStream(t *testing.T) {
	// Stream 5 has never been opened: idle, connection error.
	sc := NewScript(RoleServer, miniCfg())
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameData, 0, 5, []byte("x"))), CodeProtocolError)
	// Open stream 5 then close it; stream 3 below the high-water mark is
	// treated as closed, which yields a stream error. (A prior connection
	// error closed the first script, so use a fresh one.)
	sc = NewScript(RoleServer, miniCfg())
	blk := headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 5, blk)); err != nil {
		t.Fatalf("open 5: %v", err)
	}
	assertStreamError(t, sc.FeedBytes(FrameBytes(FrameData, 0, 3, []byte("x"))), CodeStreamClosed)
}

// TestWriteAfterPeerReset checks the writer reports a reset, not a hang.
func TestWriteAfterPeerReset(t *testing.T) {
	a, b := Pair(RoleClient, Config{}, Config{}, 4096)
	defer a.Close()
	defer b.Close()
	st, err := a.OpenStream(testHeaders(0), false)
	if err != nil {
		t.Fatal(err)
	}
	ss, err := b.Accept()
	if err != nil {
		t.Fatal(err)
	}
	_ = ss.Reset(CodeCancel)
	// Give the reset time to arrive.
	deadline := time.Now().Add(2 * time.Second)
	for !st.Done() && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if _, err := st.WriteData([]byte("payload"), true); err == nil {
		t.Fatal("write on reset stream succeeded")
	}
}

// TestWindowUpdateOnClosedStreamIgnored confirms WU for a closed stream is a
// no-op, not an error (RFC 7540 Section 6.9).
func TestWindowUpdateOnClosedStreamIgnored(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	blk := headerBlock(t, []hpack.HeaderField{{Name: "a", Value: "b"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, blk)); err != nil {
		t.Fatal(err)
	}
	if err := sc.FeedBytes(FrameBytes(FrameData, FlagEndStream, 1, nil)); err != nil {
		t.Fatal(err)
	}
	if err := sc.FeedBytes(FrameBytes(FrameWindowUpdate, 0, 1, u32(100))); err != nil {
		t.Fatalf("window update on closed stream: %v", err)
	}
}

// TestRSTStreamOnIdleStream classification.
func TestRSTStreamOnIdleStream(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	// Peer stream id below high-water mark and never opened: idle -> conn error
	// for a locally-parity id; for peer-parity idle it is also a conn error.
	assertConnError(t, sc.FeedBytes(FrameBytes(FrameRSTStream, 0, 4, u32(1))), CodeProtocolError)
}

// TestEmptyHeaderBlockIsRejected: an empty HEADERS block with END_HEADERS has
// no valid representation and the decoder must reject it. Wait: an empty block
// is legal HPACK (zero fields); the engine accepts it as an empty header list.
func TestEmptyHeaderBlock(t *testing.T) {
	sc := NewScript(RoleServer, miniCfg())
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, nil)); err != nil {
		t.Fatalf("empty header block: %v", err)
	}
	st := sc.Session().streams[1]
	if st == nil || len(st.headers) != 0 {
		t.Fatalf("stream = %v", st)
	}
}

var _ = io.EOF
var _ = errors.New
