package auditlog

import (
	"errors"
	"fmt"
)

// File layout constants.
//
//	[64-byte file header]
//	[column chunks, in row group / column order]
//	[footer body: schema + row group metadata + zone maps]
//	[u32 footer body size][u32 footer crc32][8-byte trailer magic]
//
// The file header carries the magic, format version and a CRC over the header
// so both the very first bytes and the last bytes are independently
// verifiable.  The footer carries the offsets and sizes of every column
// chunk, allowing readers to seek directly to the chunks a query needs and
// to skip row groups whose zone maps cannot match.
var (
	fileMagic    = [8]byte{'A', 'L', 'O', 'G', 0x0D, 0x0A, 0x1A, 0x0A}
	trailerMagic = [8]byte{'A', 'L', 'G', 'F', 0x0D, 0x0A, 0x1A, 0x0A}
)

const (
	// formatVersion is the on-disk format version written by this package.
	formatVersion = 1

	headerSize  = 64
	trailerSize = 16 // u32 footer length, u32 footer CRC, 8-byte magic

	// DefaultRowGroupRows is the default number of rows per row group.
	DefaultRowGroupRows = 8192
	// DefaultRowGroupBytes is the default target number of encoded bytes per
	// row group.  The writer cuts a row group early when it exceeds this.
	DefaultRowGroupBytes = 1 << 20
	// MinRowGroupRows and MaxRowGroupRows bound the configured row group size.
	MinRowGroupRows = 64
	MaxRowGroupRows = 1 << 20

	// Hard resource limits.  A file that claims more than these is rejected
	// before any payload is read.  Together they bound the memory a single
	// open/read can be made to allocate.
	MaxRowGroupsLimit = 1 << 19
	// MaxRowsLimit is chosen so that a table filled with the default row
	// group size still fits within MaxRowGroupsLimit: 8192 * 2^19 == 2^32.
	MaxRowsLimit   = int64(1) << 32
	MaxFieldsLimit = 1 << 14
	MaxNameBytes   = 4096
	// MaxChunkMetas bounds the total number of chunk metadata records parsed
	// from a footer.  Each record costs a fixed amount of memory, so this
	// bounds footer metadata when a hostile footer claims maximal counts.
	// The writer enforces the same limit so it never produces a file its own
	// reader would reject.
	MaxChunkMetas = 1 << 19
	// MaxValueBytes bounds a single decoded string value.
	MaxValueBytes = 1 << 24 // 16 MiB
	// MaxChunkBytes bounds the decoded (uncompressed) size of one column chunk.
	MaxChunkBytes = 1 << 26 // 64 MiB
	// MaxFooterBytes bounds the decoded footer body size.
	MaxFooterBytes = 1 << 25 // 32 MiB
	// maxStringDecodeRatio bounds, for string chunks only, the ratio between
	// the declared decoded size and the stored size.  Integer, float and
	// bool chunks are instead bounded by a strict per-row maximum derived
	// from their type, so a tiny forged file cannot make the reader
	// allocate a huge buffer for them.  DEFLATE's own maximum ratio is
	// about 1030:1, so 1100 leaves margin without allowing unbounded
	// expansion.
	maxStringDecodeRatio = 1100
	// decodeSlack covers fixed per-chunk overhead for small chunks.
	decodeSlack = 64
)

// Error classes.  Every error returned by the package wraps one of these with
// %w, so callers can classify failures with errors.Is.
var (
	ErrCorruptMagic      = errors.New("auditlog: corrupt file magic")
	ErrUnsupported       = errors.New("auditlog: unsupported format version")
	ErrCorruptChecksum   = errors.New("auditlog: checksum mismatch")
	ErrCorruptFooter     = errors.New("auditlog: corrupt footer")
	ErrOffsetOutOfRange  = errors.New("auditlog: offset out of range")
	ErrInvalidIndex      = errors.New("auditlog: invalid index reference")
	ErrNullCountMismatch = errors.New("auditlog: null count mismatch")
	ErrOverlapping       = errors.New("auditlog: overlapping or inconsistent region")
	ErrTooLarge          = errors.New("auditlog: declared size exceeds limit")
	ErrTruncated         = errors.New("auditlog: unexpected end of file")
	ErrInvalidSchema     = errors.New("auditlog: invalid schema")
	ErrInvalidArgument   = errors.New("auditlog: invalid argument")
	ErrInvalidData       = errors.New("auditlog: invalid encoded data")
	ErrQuery             = errors.New("auditlog: invalid query")
	ErrClosed            = errors.New("auditlog: file is closed")
)

// wrapf attaches an error class to a descriptive message.
func wrapf(class error, format string, args ...any) error {
	return fmt.Errorf("%w: %s", class, fmt.Sprintf(format, args...))
}

// Config controls write behaviour.
type Config struct {
	// RowGroupRows is the number of rows per row group.  Zero uses the default.
	RowGroupRows int
	// RowGroupBytes is the soft target encoded size of a row group.  Zero
	// uses the default.
	RowGroupBytes int
	// Compression selects the chunk codec.
	Compression Compression
}

// Compression selects a chunk codec.
type Compression uint8

const (
	// CompressionDefault selects the package default (flate).
	CompressionDefault Compression = iota
	// CompressionFlate is DEFLATE compression from the standard library.
	CompressionFlate
	// CompressionNone stores chunks raw.
	CompressionNone
)

func (c Compression) codec() (byte, error) {
	switch c {
	case CompressionDefault, CompressionFlate:
		return codecFlate, nil
	case CompressionNone:
		return codecRaw, nil
	default:
		return 0, wrapf(ErrInvalidArgument, "unknown compression %d", uint8(c))
	}
}

func (c Config) validate() (Config, error) {
	if c.RowGroupRows == 0 {
		c.RowGroupRows = DefaultRowGroupRows
	}
	if c.RowGroupRows < MinRowGroupRows || c.RowGroupRows > MaxRowGroupRows {
		return c, wrapf(ErrInvalidArgument, "RowGroupRows %d outside [%d,%d]", c.RowGroupRows, MinRowGroupRows, MaxRowGroupRows)
	}
	if c.RowGroupBytes == 0 {
		c.RowGroupBytes = DefaultRowGroupBytes
	}
	if c.RowGroupBytes < 1 || int64(c.RowGroupBytes) > MaxChunkBytes {
		return c, wrapf(ErrInvalidArgument, "RowGroupBytes %d outside [1,%d]", c.RowGroupBytes, MaxChunkBytes)
	}
	if _, err := c.Compression.codec(); err != nil {
		return c, err
	}
	return c, nil
}
