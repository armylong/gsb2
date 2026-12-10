package protocol

import (
	"bytes"
	"errors"
	"io"
	"testing"
	"time"

	"muxstream/internal/hpack"
)

// Finding #1: HPACK must stay in sync when HEADERS arrives on a closed stream.
func TestHpackSyncOnClosedStreamHeaders(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxTableSize = 4096
	sc := NewScript(RoleServer, cfg)
	enc := hpack.NewEncoder(4096, false, false)

	b1, _ := enc.Encode([]hpack.HeaderField{{Name: "x-one", Value: "a"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders|FlagEndStream, 1, b1)); err != nil {
		t.Fatalf("open: %v", err)
	}
	// Stream 1 is now half-closed(remote). A second HEADERS must be decoded for
	// HPACK sync even though it is rejected.
	b2, _ := enc.Encode([]hpack.HeaderField{{Name: "x-inserted", Value: "secret"}})
	err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, b2))
	assertStreamError(t, err, CodeStreamClosed)

	// Stream 3 references the entry inserted by the rejected block.
	b3, _ := enc.Encode([]hpack.HeaderField{{Name: "x-inserted", Value: "secret"}, {Name: "x-three", Value: "c"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 3, b3)); err != nil {
		t.Fatalf("follow-up stream decode desynced: %v", err)
	}
	st := sc.Session().streams[3]
	if st == nil || len(st.headers) != 2 || st.headers[0].Value != "secret" {
		t.Fatalf("stream 3 headers = %v", st)
	}
}

// Finding #4: Read blocked on a stream that the application resets must unblock.
func TestReadUnblocksOnLocalReset(t *testing.T) {
	a, b := Pair(RoleClient, Config{}, Config{}, 4096)
	defer a.Close()
	defer b.Close()
	st, err := a.OpenStream([]hpack.HeaderField{{Name: "x", Value: "y"}}, false)
	if err != nil {
		t.Fatal(err)
	}
	readErr := make(chan error, 1)
	go func() {
		buf := make([]byte, 8)
		_, err := st.Read(buf)
		readErr <- err
	}()
	time.Sleep(20 * time.Millisecond)
	_ = st.Reset(CodeCancel)
	select {
	case err := <-readErr:
		if err == nil {
			t.Fatal("read returned nil after reset")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Read did not unblock after local Reset")
	}
}

// Finding #5: a peer reset surfaces as an error, not clean EOF.
func TestPeerResetIsError(t *testing.T) {
	a, b := Pair(RoleClient, Config{}, Config{}, 4096)
	defer a.Close()
	defer b.Close()
	st, err := a.OpenStream([]hpack.HeaderField{{Name: "x", Value: "y"}}, false)
	if err != nil {
		t.Fatal(err)
	}
	ss, err := b.Accept()
	if err != nil {
		t.Fatal(err)
	}
	_ = ss.Reset(CodeCancel)
	buf := make([]byte, 8)
	_, err = st.Read(buf)
	if err == nil {
		t.Fatal("expected error, got nil")
	}
	if errors.Is(err, io.EOF) {
		t.Fatal("peer reset surfaced as clean EOF")
	}
}

// Finding #3: DATA on a finalized stream must not leak connection window.
func TestDataOnFinalizedStreamCreditsConnWindow(t *testing.T) {
	cfg := miniCfg()
	cfg.ConnWindowSize = 4096
	cfg.InitialWindowSize = 4096
	sc := NewScript(RoleServer, cfg)
	openStream(t, sc)
	// Close stream 1 cleanly.
	if err := sc.FeedBytes(FrameBytes(FrameData, FlagEndStream, 1, []byte("x"))); err != nil {
		t.Fatal(err)
	}
	// Drain by reading via the session (simulating the app).
	st := sc.Session().streams[1]
	if st == nil {
		// already finalized & deleted; find via handle not available here.
	}
	s := sc.Session()
	if st != nil {
		n := st.queue.readTo(make([]byte, 8))
		s.creditConsumed(st, uint32(n))
		sc.out = append(sc.out, s.takeFlowControlFrames()...)
	}
	// Now send DATA on the now-closed stream 1.
	before := s.connRecvWin
	if err := sc.FeedBytes(FrameBytes(FrameData, 0, 1, make([]byte, 500))); err != nil {
		var se streamError
		if !errors.As(err, &se) {
			t.Fatalf("expected stream error, got %v", err)
		}
	}
	// Window must have been charged and credited back (net zero shift in
	// recvWin+consumed invariant).
	if s.connRecvWin+s.connConsumed != int64(cfg.ConnWindowSize) {
		t.Fatalf("conn window invariant broken: %d + %d != %d", s.connRecvWin, s.connConsumed, cfg.ConnWindowSize)
	}
	if s.connRecvWin == before && s.connConsumed == 0 {
		t.Fatal("DATA on finalized stream was not accounted at the connection level")
	}
	_ = bytes.Equal
}

// Finding #7: concurrent first Huffman decode must be race-free (verified by -race).
func TestConcurrentHuffmanInit(t *testing.T) {
	var wg struct{ done chan struct{} }
	wg.done = make(chan struct{})
	errs := make(chan error, 8)
	for i := 0; i < 8; i++ {
		go func() {
			_, err := hpack.HuffDecode([]byte{0xf1, 0xe3, 0xc2, 0xe5, 0xf2, 0x3a, 0x6b, 0xa0, 0xab, 0x90, 0xf4, 0xff}, 64)
			errs <- err
		}()
	}
	for i := 0; i < 8; i++ {
		if err := <-errs; err != nil {
			t.Fatalf("huffman decode: %v", err)
		}
	}
}

// Finding #6: a blocked OpenStream must wake when a stream slot is freed by a
// purely local close on an otherwise idle peer.
func TestOpenStreamUnblocksOnLocalSlotFree(t *testing.T) {
	cfg := Config{MaxConcurrentStreams: 1, InitialWindowSize: 4096, ConnWindowSize: 8192}
	a, b := Pair(RoleClient, cfg, cfg, 4096)
	defer a.Close()
	defer b.Close()

	// One peer-initiated stream occupies the only slot on the server side.
	if _, err := a.OpenStream([]hpack.HeaderField{{Name: "x", Value: "y"}}, true); err != nil {
		t.Fatal(err)
	}
	ss, err := b.Accept()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := io.Copy(io.Discard, ss); err != nil {
		t.Fatal(err)
	}
	// Close the server half locally: this frees the slot without any further
	// inbound frame.
	if err := ss.CloseWrite(); err != nil {
		t.Fatal(err)
	}

	done := make(chan error, 1)
	go func() {
		_, err := b.OpenStream([]hpack.HeaderField{{Name: "z", Value: "w"}}, true)
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("open after slot free: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("OpenStream did not wake after local slot free")
	}
}
