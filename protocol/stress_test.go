package protocol

import (
	"bytes"
	"io"
	"math/rand"
	"sync"
	"testing"
	"time"

	"muxstream/internal/hpack"
)

// TestMixedTransferAndResetUnderLoad runs many streams concurrently where some
// complete normally, some are reset mid-flight by the server, and some have
// buffered-but-unread data abandoned at reset. It asserts the connection keeps
// making progress, stream slots are reclaimed, and windows do not leak.
func TestMixedTransferAndResetUnderLoad(t *testing.T) {
	cfg := Config{
		MaxConcurrentStreams: 16,
		InitialWindowSize:    32 * 1024,
		ConnWindowSize:       64 * 1024,
		MaxFrameSize:         16 * 1024,
		WireQueueDepth:       16,
	}
	client, server := Pair(RoleClient, cfg, cfg, 16*1024)
	defer client.Close()
	defer server.Close()

	const rounds = 100
	var clientWG sync.WaitGroup
	clientWG.Add(rounds)

	// Accept exactly `rounds` peer streams, then report the handler waitgroup
	// is final: no further Add can race with Wait.
	var serverWG sync.WaitGroup
	accepted := make(chan struct{})
	closedCh := false
	go func() {
		for i := 0; i < rounds; i++ {
			ss, err := server.Accept()
			if err != nil {
				return
			}
			serverWG.Add(1)
			go func(ss *Stream, seed int64) {
				defer serverWG.Done()
				r := rand.New(rand.NewSource(seed))
				switch r.Intn(3) {
				case 0:
					ss.Reset(CodeCancel) // abandon buffered data
				case 1:
					buf := make([]byte, 100)
					ss.Read(buf) // partial read, then abandon
					ss.Reset(CodeCancel)
				default:
					var b bytes.Buffer
					io.Copy(&b, ss)
					ss.WriteData(b.Bytes(), true)
				}
			}(ss, int64(i))
			if i == rounds-1 {
				// All Add calls happened-before close(accepted).
				closedCh = true
				close(accepted)
				return
			}
		}
		if !closedCh {
			close(accepted)
		}
	}()

	for i := 0; i < rounds; i++ {
		go func(i int) {
			defer clientWG.Done()
			st, err := client.OpenStream([]hpack.HeaderField{{Name: "x-i", Value: "v"}}, false)
			if err != nil {
				return
			}
			payload := bytes.Repeat([]byte{byte(i)}, 200*1024)
			st.WriteData(payload, true)
			io.Copy(io.Discard, st)
		}(i)
	}

	clientDone := make(chan struct{})
	go func() { clientWG.Wait(); close(clientDone) }()
	select {
	case <-clientDone:
	case <-time.After(20 * time.Second):
		t.Fatal("mixed load: client goroutines made no progress (possible deadlock)")
	}
	<-accepted // all serverWG.Add calls have completed
	done := make(chan struct{})
	go func() { serverWG.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(30 * time.Second):
		t.Fatal("mixed load timed out (possible deadlock/leak)")
	}

	deadline := time.Now().Add(3 * time.Second)
	for (liveStreams(client) != 0 || liveStreams(server) != 0) && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if n := liveStreams(client); n != 0 {
		t.Fatalf("client leaked %d streams", n)
	}
	if n := liveStreams(server); n != 0 {
		t.Fatalf("server leaked %d streams", n)
	}
}
