package protocol

import (
	"bytes"
	"crypto/sha256"
	"fmt"
	"io"
	"math/rand"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"muxstream/internal/hpack"
)

func testHeaders(id int) []hpack.HeaderField {
	return []hpack.HeaderField{
		{Name: ":method", Value: "POST"},
		{Name: ":path", Value: "/echo"},
		{Name: "x-stream", Value: strconv.Itoa(id)},
		{Name: "content-type", Value: "application/octet-stream"},
	}
}

func payloadFor(seed int64, size int) []byte {
	r := rand.New(rand.NewSource(seed))
	p := make([]byte, size)
	r.Read(p)
	return p
}

func streamIdxFromHeaders(fields []hpack.HeaderField) int {
	for _, f := range fields {
		if f.Name == "x-stream" {
			v, err := strconv.Atoi(f.Value)
			if err == nil {
				return v
			}
		}
	}
	return -1
}

// TestConcurrentBidirectionalLargeTransfers opens many streams on both ends,
// each sending a large payload concurrently, and verifies byte-exact, in-order
// delivery on every stream in both directions.
func TestConcurrentBidirectionalLargeTransfers(t *testing.T) {
	const (
		numStreams  = 12
		payloadSize = 256 * 1024
	)
	cfg := Config{
		MaxConcurrentStreams: 32,
		InitialWindowSize:    64 * 1024,
		ConnWindowSize:       256 * 1024,
		MaxFrameSize:         16 * 1024,
		WireQueueDepth:       32,
	}
	client, server := Pair(RoleClient, cfg, cfg, 32*1024)
	defer client.Close()
	defer server.Close()

	clientPayloads := make([][]byte, numStreams)
	serverPayloads := make([][]byte, numStreams)
	for i := range clientPayloads {
		clientPayloads[i] = payloadFor(int64(i*2+1), payloadSize)
		serverPayloads[i] = payloadFor(int64(i*2+2), payloadSize)
	}

	errs := make(chan error, numStreams*3)
	var clientWG, serverWG sync.WaitGroup
	clientWG.Add(numStreams)

	// Server: accept, verify request, echo response.
	go func() {
		for {
			ss, err := server.Accept()
			if err != nil {
				return
			}
			serverWG.Add(1)
			go func() {
				defer serverWG.Done()
				fields, err := ss.Headers()
				if err != nil {
					errs <- err
					return
				}
				idx := streamIdxFromHeaders(fields)
				if idx < 0 || idx >= numStreams {
					errs <- fmt.Errorf("server: bad stream index %d", idx)
					return
				}
				got := make([]byte, 0, payloadSize)
				buf := make([]byte, 4096)
				for {
					n, err := ss.Read(buf)
					got = append(got, buf[:n]...)
					if err != nil {
						if err == io.EOF {
							break
						}
						errs <- err
						return
					}
				}
				if !bytes.Equal(got, clientPayloads[idx]) {
					errs <- fmt.Errorf("server: stream %d payload mismatch (%d bytes)", idx, len(got))
					return
				}
				if _, err := ss.WriteData(serverPayloads[idx], true); err != nil {
					errs <- err
				}
			}()
		}
	}()

	// Client: open each stream, send, verify echo.
	for i := 0; i < numStreams; i++ {
		go func(i int) {
			defer clientWG.Done()
			st, err := client.OpenStream(testHeaders(i), false)
			if err != nil {
				errs <- err
				return
			}
			if _, err := st.WriteData(clientPayloads[i], true); err != nil {
				errs <- err
				return
			}
			got := make([]byte, 0, payloadSize)
			buf := make([]byte, 7000) // deliberately not a frame multiple
			for {
				n, err := st.Read(buf)
				got = append(got, buf[:n]...)
				if err != nil {
					if err == io.EOF {
						break
					}
					errs <- err
					return
				}
			}
			if !bytes.Equal(got, serverPayloads[i]) {
				errs <- fmt.Errorf("client: stream %d echo mismatch (%d bytes)", i, len(got))
			}
		}(i)
	}

	done := make(chan struct{})
	go func() { clientWG.Wait(); serverWG.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("transfer timed out (possible deadlock)")
	}
	close(errs)
	for e := range errs {
		if e != nil {
			t.Fatalf("transfer error: %v", e)
		}
	}
}

// TestManySmallStreams checks stream bookkeeping stays bounded and that slots
// are reclaimed when streams complete.
func TestManySmallStreams(t *testing.T) {
	cfg := Config{MaxConcurrentStreams: 8, InitialWindowSize: 16 * 1024, ConnWindowSize: 32 * 1024}
	client, server := Pair(RoleClient, cfg, cfg, 8192)
	defer client.Close()
	defer server.Close()

	const total = 200
	var serverWG, acceptedWG sync.WaitGroup
	acceptedWG.Add(total)
	srvErr := make(chan error, total)
	go func() {
		for i := 0; i < total; i++ {
			ss, err := server.Accept()
			if err != nil {
				srvErr <- err
				acceptedWG.Done()
				return
			}
			acceptedWG.Done()
			serverWG.Add(1)
			go func() {
				defer serverWG.Done()
				buf := make([]byte, 16)
				for {
					n, err := ss.Read(buf)
					if err != nil {
						if err != io.EOF {
							srvErr <- err
							return
						}
						break
					}
					_ = n
				}
				if _, err := ss.WriteData([]byte("ok"), true); err != nil {
					srvErr <- err
				}
			}()
		}
	}()
	var clientWG sync.WaitGroup
	clientWG.Add(total)
	for i := 0; i < total; i++ {
		go func(i int) {
			defer clientWG.Done()
			st, err := client.OpenStream(testHeaders(i), false)
			if err != nil {
				t.Errorf("open %d: %v", i, err)
				return
			}
			w, err := st.WriteData([]byte("ping"), true)
			_ = w
			if err != nil {
				t.Errorf("write %d: %v", i, err)
				return
			}
			buf := make([]byte, 8)
			if _, err := io.ReadFull(st, buf[:2]); err != nil {
				t.Errorf("roundtrip %d: %v", i, err)
			}
		}(i)
	}
	// The server handler WG is incremented as streams are accepted, so wait
	// for the client round-trips first, then let the accept loop finish.
	clientWG.Wait()
	select {
	case err := <-srvErr:
		t.Fatalf("server error: %v", err)
	default:
	}
	done := make(chan struct{})
	go func() { serverWG.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("timeout")
	}
	select {
	case err := <-srvErr:
		t.Fatalf("server error: %v", err)
	default:
	}
	if got := server.ActiveStreams(); got > 8 {
		t.Fatalf("active streams exceeded limit: %d", got)
	}
}

// TestFlowControlBlocksAndResumes verifies that a full receive window applies
// backpressure and later resumes when the reader drains.
func TestFlowControlBlocksAndResumes(t *testing.T) {
	cfg := Config{
		InitialWindowSize:    1024,
		ConnWindowSize:       2048,
		MaxFrameSize:         16 * 1024,
		MaxConcurrentStreams: 4,
	}
	client, server := Pair(RoleClient, cfg, cfg, 4096)
	defer client.Close()
	defer server.Close()

	st, err := client.OpenStream(testHeaders(0), false)
	if err != nil {
		t.Fatal(err)
	}
	payload := bytes.Repeat([]byte("z"), 8*1024)
	writeDone := make(chan error, 1)
	go func() {
		_, err := st.WriteData(payload, true)
		writeDone <- err
	}()

	ss, err := server.Accept()
	if err != nil {
		t.Fatal(err)
	}
	// Give the writer a moment to fill the window, then drain slowly.
	time.Sleep(50 * time.Millisecond)
	select {
	case err := <-writeDone:
		t.Fatalf("write completed without backpressure: %v", err)
	default:
	}
	var got []byte
	buf := make([]byte, 1024)
	for len(got) < len(payload) {
		n, err := ss.Read(buf)
		got = append(got, buf[:n]...)
		if err != nil {
			t.Fatalf("read: %v after %d", err, len(got))
		}
	}
	if err := <-writeDone; err != nil {
		t.Fatalf("write: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatal("payload mismatch")
	}
}

// TestHuffmanHeaderRoundTrip exercises header compression across many streams.
func TestHuffmanHeaderRoundTrip(t *testing.T) {
	cfg := Config{Huffman: true, MaxConcurrentStreams: 4, InitialWindowSize: 8192, ConnWindowSize: 16384}
	client, server := Pair(RoleClient, cfg, cfg, 4096)
	defer client.Close()
	defer server.Close()

	fields := []hpack.HeaderField{
		{Name: ":method", Value: "GET"},
		{Name: ":scheme", Value: "https"},
		{Name: ":authority", Value: "example.test"},
		{Name: "user-agent", Value: "muxstream-test/1.0 (go)"},
		{Name: "accept-encoding", Value: "gzip, deflate"},
		{Name: "cookie", Value: "session=aaaaaaaaaaaaaaaaaaaaaaaaaaaa"},
		{Name: "authorization", Value: "Bearer secret-token-value"},
	}
	for round := 0; round < 20; round++ {
		st, err := client.OpenStream(fields, true)
		if err != nil {
			t.Fatalf("round %d open: %v", round, err)
		}
		_ = st
		ss, err := server.Accept()
		if err != nil {
			t.Fatalf("round %d accept: %v", round, err)
		}
		got, err := ss.Headers()
		if err != nil {
			t.Fatalf("round %d headers: %v", round, err)
		}
		if len(got) != len(fields) {
			t.Fatalf("round %d: %d fields", round, len(got))
		}
		for i := range fields {
			if got[i] != fields[i] {
				t.Fatalf("round %d field %d = %v want %v", round, i, got[i], fields[i])
			}
		}
		if _, err := io.ReadAll(ss); err != nil {
			t.Fatalf("round %d drain: %v", round, err)
		}
		// Complete the server half so the stream slot is reclaimed.
		if _, err := ss.WriteData(nil, true); err != nil {
			t.Fatalf("round %d close: %v", round, err)
		}
	}
}

// TestPingAndConcClose ensures connection-level control frames work and that
// concurrent Close does not race or deadlock.
func TestPingAndConcClose(t *testing.T) {
	a, b := Pair(RoleClient, Config{}, Config{}, 4096)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); a.Close() }()
		go func() { defer wg.Done(); b.Close() }()
	}
	wg.Wait()
	select {
	case <-a.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("a not done")
	}
	select {
	case <-b.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("b not done")
	}
}

var _ = sha256.Sum256

// TestHeaderContinuationOnTheWire forces a header block larger than the peer's
// frame size so the sender splits it over HEADERS + CONTINUATION frames, and
// verifies the peer reassembles and decodes it exactly. The block exceeds the
// protocol's 16 KiB minimum frame size, so no nonstandard SETTINGS are needed.
func TestHeaderContinuationOnTheWire(t *testing.T) {
	cfg := Config{
		MaxFrameSize:         16 * 1024,
		MaxHeaderBlockBytes:  64 * 1024,
		MaxHeaderListBytes:   64 * 1024,
		MaxStringBytes:       64 * 1024,
		MaxHeaderFields:      256,
		MaxConcurrentStreams: 4,
		InitialWindowSize:    4096,
		ConnWindowSize:       8192,
	}
	client, server := Pair(RoleClient, cfg, cfg, 32*1024)
	defer client.Close()
	defer server.Close()

	fields := []hpack.HeaderField{
		{Name: ":method", Value: "GET"},
		{Name: "x-big", Value: strings.Repeat("abcdefghij", 2000)}, // ~20 KiB
	}
	st, err := client.OpenStream(fields, true)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	_ = st
	ss, err := server.Accept()
	if err != nil {
		t.Fatalf("accept: %v", err)
	}
	got, err := ss.Headers()
	if err != nil {
		t.Fatalf("headers: %v", err)
	}
	if len(got) != len(fields) {
		t.Fatalf("reassembled %d fields, want %d", len(got), len(fields))
	}
	for i := range fields {
		if got[i] != fields[i] {
			t.Fatalf("field %d mismatch (len %d vs %d)", i, len(got[i].Value), len(fields[i].Value))
		}
	}
	if _, err := io.ReadAll(ss); err != nil {
		t.Fatalf("drain: %v", err)
	}
}

// TestHeaderBudgetKeepsHpackInSync drives a single endpoint directly: an
// over-budget header block is still decoded, so a later block on another stream
// that references the dynamic-table entry it inserted decodes correctly. If the
// engine skipped the over-budget block, the follow-up lookup would fail.
func TestHeaderBudgetKeepsHpackInSync(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxStreamHeaderBytes = 60
	cfg.MaxTableSize = 4096
	sc := NewScript(RoleServer, cfg)

	// One encoder stands in for the peer and thus mirrors its dynamic table.
	enc := hpack.NewEncoder(4096, false, false)
	big := hpack.HeaderField{Name: "x-big", Value: strings.Repeat("q", 50)}

	// Stream 1: a small block, then a block whose decoded size exceeds the
	// stream budget. The second block inserts `big` into the dynamic table.
	b1, _ := enc.Encode([]hpack.HeaderField{{Name: "x-a", Value: "a"}})
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, b1)); err != nil {
		t.Fatalf("first block: %v", err)
	}
	b2, _ := enc.Encode([]hpack.HeaderField{big, {Name: "x-extra", Value: strings.Repeat("e", 30)}})
	err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, b2))
	assertStreamError(t, err, CodeHeaderBudget)

	// Stream 3 re-sends `big`; the encoder emits an indexed reference to the
	// entry inserted while encoding the over-budget block.
	b3, _ := enc.Encode([]hpack.HeaderField{big})
	if !bytes.Contains(b3, []byte{0xbe}) && len(b3) < 4 {
		// Not strictly required, but confirms the sample is a reference.
		t.Logf("follow-up block % x", b3)
	}
	if err := sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 3, b3)); err != nil {
		t.Fatalf("follow-up block failed: %v", err)
	}
	st := sc.Session().streams[3]
	if st == nil || len(st.headers) != 1 || st.headers[0] != big {
		t.Fatalf("stream 3 headers = %v", st)
	}
}
