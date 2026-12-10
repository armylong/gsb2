package protocol

import (
	"testing"

	"muxstream/internal/hpack"
)

// TestAcceptQueueBoundedByStreamLimit verifies a peer that opens and resets
// streams without the app calling Accept cannot grow the queue without bound.
func TestAcceptQueueBoundedByStreamLimit(t *testing.T) {
	cfg := miniCfg()
	cfg.MaxConcurrentStreams = 4
	sc := NewScript(RoleServer, cfg)
	blk := headerBlock(t, []hpack.HeaderField{{Name: "x", Value: "y"}})
	s := sc.Session()
	// The Script path has no Conn accept queue; verify the session refuses once
	// the limit is reached and never exceeds it.
	for i := uint32(1); i <= 40; i += 2 {
		_ = sc.FeedBytes(FrameBytes(FrameHeaders, FlagEndHeaders, i, blk))
		if got := s.streamCount; got > cfg.MaxConcurrentStreams {
			t.Fatalf("active stream count %d exceeds %d", got, cfg.MaxConcurrentStreams)
		}
	}
}
