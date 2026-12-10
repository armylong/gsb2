package protocol

import (
	"bytes"
	"runtime"
	"sync"
	"testing"
	"time"

	"muxstream/internal/hpack"
)

// TestMemoryBoundedUnderStreamChurn opens and closes thousands of streams while
// tracking heap growth. The engine stores only bounded per-stream state and
// reclaims it at close, so live heap must not grow roughly with stream count.
func TestMemoryBoundedUnderStreamChurn(t *testing.T) {
	cfg := Config{
		MaxConcurrentStreams: 16,
		InitialWindowSize:    8 * 1024,
		ConnWindowSize:       16 * 1024,
		MaxFrameSize:         16 * 1024,
		WireQueueDepth:       16,
	}
	client, server := Pair(RoleClient, cfg, cfg, 16*1024)
	defer client.Close()
	defer server.Close()

	runtime.GC()
	var ms0, ms1 runtime.MemStats
	runtime.ReadMemStats(&ms0)

	const rounds = 2000
	var wg sync.WaitGroup
	wg.Add(rounds)
	go func() {
		for i := 0; i < rounds; i++ {
			ss, err := server.Accept()
			if err != nil {
				for j := i; j < rounds; j++ {
					wg.Done()
				}
				return
			}
			ss.WriteData(nil, true)
		}
	}()
	for i := 0; i < rounds; i++ {
		go func(i int) {
			defer wg.Done()
			st, err := client.OpenStream([]hpack.HeaderField{{Name: "x-i", Value: "v"}}, true)
			if err != nil {
				t.Errorf("open %d: %v", i, err)
				return
			}
			_ = st
		}(i)
	}
	done := make(chan struct{})
	go func() { wg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("timeout")
	}

	runtime.GC()
	runtime.ReadMemStats(&ms1)
	// Allow generous slack for bookkeeping; the point is that heap does not
	// scale linearly with 4000 stream allocations of large structs.
	growth := int64(ms1.HeapAlloc) - int64(ms0.HeapAlloc)
	if growth > 16<<20 {
		t.Fatalf("heap grew by %d bytes across %d streams", growth, rounds)
	}
	if n := liveStreams(client); n != 0 {
		t.Fatalf("leaked stream entries: client=%d", n)
	}
	if n := liveStreams(server); n != 0 {
		t.Fatalf("leaked stream entries: server=%d", n)
	}
}

// TestDecoderTableBounded under adversarial table churn: the dynamic table
// never grows beyond MaxTableSize regardless of what the peer sends.
func TestDecoderTableBounded(t *testing.T) {
	cfg := fuzzConfig()
	sc := NewScript(RoleServer, cfg)
	enc := hpack.NewEncoder(cfg.MaxTableSize, false, false)
	for i := 0; i < 2000; i++ {
		fields := []hpack.HeaderField{
			{Name: "x-churn", Value: string(bytes.Repeat([]byte{byte(i)}, 40))},
		}
		blk, err := enc.Encode(fields)
		if err != nil {
			break
		}
		_ = sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, 1, blk))
		entries, size := sc.Session().dec.Stats()
		if size > cfg.MaxTableSize {
			t.Fatalf("iteration %d: table size %d > %d", i, size, cfg.MaxTableSize)
		}
		if entries > int(cfg.MaxTableSize)/32+2 {
			t.Fatalf("iteration %d: %d entries", i, entries)
		}
	}
}

// TestGoroutineLeakAfterPairCloses verifies that a connection pair started and
// closed leaves no goroutines behind.
func TestGoroutineLeakAfterPairCloses(t *testing.T) {
	runtime.GC()
	base := runtime.NumGoroutine()
	for i := 0; i < 50; i++ {
		a, b := Pair(RoleClient, Config{}, Config{}, 4096)
		_ = a
		_ = b
		a.Close()
		b.Close()
	}
	deadline := time.Now().Add(5 * time.Second)
	for runtime.NumGoroutine() > base+2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := runtime.NumGoroutine(); got > base+2 {
		t.Fatalf("goroutine leak: base=%d now=%d", base, got)
	}
}

// TestRecvBufferBoundedByWindow checks that unread buffered data never exceeds
// the connection window, even when a peer floods DATA without reading.
func TestRecvBufferBoundedByWindow(t *testing.T) {
	cfg := Config{
		InitialWindowSize:    4096,
		ConnWindowSize:       4096,
		MaxFrameSize:         16 * 1024,
		MaxConcurrentStreams: 2,
	}
	client, server := Pair(RoleClient, cfg, cfg, 8192)
	defer client.Close()
	defer server.Close()

	st, err := client.OpenStream([]hpack.HeaderField{{Name: "x", Value: "y"}}, false)
	if err != nil {
		t.Fatal(err)
	}
	// Write far more than the window without the reader draining it.
	go func() { st.WriteData(bytes.Repeat([]byte("z"), 64*1024), true) }()
	ss, err := server.Accept()
	if err != nil {
		t.Fatal(err)
	}
	_ = ss
	// Give the writer a chance to saturate the window; buffered bytes must
	// stay at or below the connection window.
	time.Sleep(100 * time.Millisecond)
	if got := server.BufferedBytes(); uint32(got) > cfg.ConnWindowSize {
		t.Fatalf("server buffered %d bytes, window is %d", got, cfg.ConnWindowSize)
	}
	_ = st
}
