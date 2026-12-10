// Command demo exercises the multiplexing engine end to end on an in-memory
// connection pair: several concurrent streams each send a payload one way and
// receive an echo the other way, under HPACK header compression and flow
// control.
package main

import (
	"bytes"
	"fmt"
	"io"
	"os"
	"strconv"
	"sync"

	"muxstream/internal/hpack"
	"muxstream/protocol"
)

func main() {
	const (
		streams = 8
		size    = 512 * 1024
	)
	cfg := protocol.Config{
		MaxConcurrentStreams: 16,
		InitialWindowSize:    64 * 1024,
		ConnWindowSize:       256 * 1024,
		MaxFrameSize:         16 * 1024,
		Huffman:              true,
		WireQueueDepth:       32,
	}
	client, server := protocol.Pair(protocol.RoleClient, cfg, cfg, 64*1024)
	defer client.Close()
	defer server.Close()

	// Server: echo every byte back, then close.
	go func() {
		for {
			ss, err := server.Accept()
			if err != nil {
				return
			}
			go func() {
				var buf bytes.Buffer
				io.Copy(&buf, ss)
				ss.WriteData(buf.Bytes(), true)
			}()
		}
	}()

	var wg sync.WaitGroup
	for i := 0; i < streams; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			payload := bytes.Repeat([]byte(strconv.Itoa(i)+","), size/2)
			st, err := client.OpenStream([]hpack.HeaderField{
				{Name: ":method", Value: "POST"},
				{Name: ":path", Value: "/echo"},
				{Name: "x-stream", Value: strconv.Itoa(i)},
			}, false)
			if err != nil {
				fmt.Fprintln(os.Stderr, "open:", err)
				return
			}
			if _, err := st.WriteData(payload, true); err != nil {
				fmt.Fprintln(os.Stderr, "write:", err)
				return
			}
			var got bytes.Buffer
			io.Copy(&got, st)
			if !bytes.Equal(got.Bytes(), payload) {
				fmt.Fprintf(os.Stderr, "stream %d: payload mismatch (%d vs %d bytes)\n", i, got.Len(), len(payload))
				return
			}
			fmt.Printf("stream %d: echoed %d bytes OK\n", i, got.Len())
		}(i)
	}
	wg.Wait()
	fmt.Println("all streams complete")
}
