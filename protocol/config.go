package protocol

// Config holds every hard bound the engine enforces. Zero values select
// conservative defaults; values are clamped so hostile configuration cannot
// trigger unbounded allocation or arithmetic overflow.
type Config struct {
	// MaxFrameSize is the largest frame payload this endpoint accepts. Frames
	// larger than this are rejected before their payload is buffered.
	MaxFrameSize uint32

	// MaxHeaderBlockBytes bounds the encoded size of one header block,
	// including all CONTINUATION fragments, before it is handed to HPACK.
	MaxHeaderBlockBytes int

	// MaxHeaderListBytes bounds the decoded name+value octets of a header block.
	MaxHeaderListBytes int

	// MaxHeaderFields bounds the number of fields in a header block.
	MaxHeaderFields int

	// MaxStringBytes bounds a single decoded header name or value.
	MaxStringBytes int

	// MaxStreamHeaderBytes bounds cumulative decoded header bytes per logical
	// stream. It stops a peer from repeatedly sending headers on one stream.
	MaxStreamHeaderBytes int

	// MaxConcurrentStreams bounds simultaneously active logical streams.
	MaxConcurrentStreams uint32

	// MaxTableSize bounds the HPACK dynamic table this endpoint allocates.
	MaxTableSize uint32

	// InitialWindowSize is the per-stream receive window this endpoint
	// advertises. It also bounds each stream's receive buffer.
	InitialWindowSize uint32

	// ConnWindowSize is the connection-level receive window. Unconsumed data
	// across all streams is bounded by this value.
	ConnWindowSize uint32

	// MaxContinuationFrames bounds CONTINUATION frames per header block. A
	// peer sending empty continuations forever is cut off here.
	MaxContinuationFrames int

	// WireQueueDepth bounds frames in flight between the two in-memory peers.
	WireQueueDepth int

	// MaxEmptyFrames bounds consecutive frames that make no forward progress
	// (zero-length DATA without END_STREAM, empty CONTINUATION fragments...).
	// This stops a peer that spins the state machine without advancing it.
	MaxEmptyFrames int

	// Huffman enables Huffman encoding of outgoing string literals. Decoding
	// always accepts both encodings.
	Huffman bool

	// SensitiveHeaders makes the encoder use never-indexed representations.
	SensitiveHeaders bool
}

const (
	// maxStreamHeaderBudget bounds cumulative decoded header octets per stream.
	maxStreamHeaderBudget     = 1 << 26
	DefaultMaxFrameSize       = 16 * 1024
	DefaultHeaderBlockBytes   = 64 * 1024
	DefaultHeaderListBytes    = 64 * 1024
	DefaultHeaderFields       = 1024
	HardMaxHeaderFields       = 1 << 16
	DefaultStreamHeaderBytes  = 256 * 1024
	DefaultConcurrentStreams  = 32
	DefaultTableSize          = 4096
	DefaultInitialWindowSize  = 64 * 1024
	DefaultConnWindowSize     = 256 * 1024
	DefaultContinuationFrames = 4096
	DefaultWireQueueDepth     = 64
	DefaultMaxEmptyFrames     = 4096
	MaxEmptyFramesLimit       = 1 << 20
	maxWindow                 = 1<<31 - 1
	maxFrameSizeLimit         = 1<<24 - 1
	minFrameSize              = 16384
)

// normalized returns a Config with every unset or out-of-range field replaced
// by a safe value. It never panics and preserves explicit choices within limits.
func (c Config) normalized() Config {
	// MaxFrameSize bounds both what this endpoint accepts and what it
	// advertises. It is clamped to the protocol floor so the advertised value
	// always equals the enforced value: a peer must never believe it may send
	// larger frames than the receiver will accept.
	if c.MaxFrameSize == 0 {
		c.MaxFrameSize = DefaultMaxFrameSize
	}
	if c.MaxFrameSize > maxFrameSizeLimit {
		c.MaxFrameSize = maxFrameSizeLimit
	}
	if c.MaxFrameSize < minFrameSize {
		c.MaxFrameSize = minFrameSize
	}
	// Header budgets are clamped to a hard ceiling too, both to bound memory
	// and to keep the *8 inflation guard below from overflowing.
	const maxHeaderBudget = 1 << 26 // 64 MiB
	if c.MaxHeaderBlockBytes <= 0 {
		c.MaxHeaderBlockBytes = DefaultHeaderBlockBytes
	}
	if c.MaxHeaderBlockBytes > maxHeaderBudget {
		c.MaxHeaderBlockBytes = maxHeaderBudget
	}
	if c.MaxHeaderListBytes <= 0 {
		c.MaxHeaderListBytes = DefaultHeaderListBytes
	}
	if c.MaxHeaderListBytes > c.MaxHeaderBlockBytes*8 {
		c.MaxHeaderListBytes = c.MaxHeaderBlockBytes * 8
	}
	if c.MaxHeaderFields <= 0 {
		c.MaxHeaderFields = DefaultHeaderFields
	}
	if c.MaxHeaderFields > HardMaxHeaderFields {
		c.MaxHeaderFields = HardMaxHeaderFields
	}
	if c.MaxStringBytes <= 0 {
		c.MaxStringBytes = c.MaxHeaderListBytes
	}
	if c.MaxStringBytes > c.MaxHeaderListBytes {
		c.MaxStringBytes = c.MaxHeaderListBytes
	}
	if c.MaxStreamHeaderBytes <= 0 {
		c.MaxStreamHeaderBytes = DefaultStreamHeaderBytes
	}
	if c.MaxStreamHeaderBytes > maxStreamHeaderBudget {
		c.MaxStreamHeaderBytes = maxStreamHeaderBudget
	}
	if c.MaxConcurrentStreams == 0 {
		c.MaxConcurrentStreams = DefaultConcurrentStreams
	}
	if c.MaxConcurrentStreams > 1<<20 {
		c.MaxConcurrentStreams = 1 << 20
	}
	if c.MaxTableSize == 0 {
		c.MaxTableSize = DefaultTableSize
	}
	if c.MaxTableSize > 1<<24 {
		c.MaxTableSize = 1 << 24
	}
	if c.InitialWindowSize == 0 {
		c.InitialWindowSize = DefaultInitialWindowSize
	}
	if c.InitialWindowSize > maxWindow {
		c.InitialWindowSize = maxWindow
	}
	if c.ConnWindowSize == 0 {
		c.ConnWindowSize = DefaultConnWindowSize
	}
	if c.ConnWindowSize > maxWindow {
		c.ConnWindowSize = maxWindow
	}
	if c.ConnWindowSize < c.InitialWindowSize {
		c.ConnWindowSize = c.InitialWindowSize
	}
	if c.MaxContinuationFrames <= 0 {
		c.MaxContinuationFrames = DefaultContinuationFrames
	}
	if c.MaxContinuationFrames > 1<<20 {
		c.MaxContinuationFrames = 1 << 20
	}
	if c.WireQueueDepth <= 0 {
		c.WireQueueDepth = DefaultWireQueueDepth
	}
	if c.WireQueueDepth > 1<<16 {
		c.WireQueueDepth = 1 << 16
	}
	if c.MaxEmptyFrames <= 0 {
		c.MaxEmptyFrames = DefaultMaxEmptyFrames
	}
	if c.MaxEmptyFrames > MaxEmptyFramesLimit {
		c.MaxEmptyFrames = MaxEmptyFramesLimit
	}
	return c
}
