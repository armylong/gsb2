// Package mosaic implements the offline read/write tool for the mosaic
// workshop package format.
//
// A package (".mpk") is a sequence of independently framed images. Each
// image carries a rectangular grid of tile numbers (0 means transparent)
// and an optional ordered list of local recolor ("patch") records. The
// format is little-endian, checksummed at header / row / record / frame
// granularity, and designed to be parsed with bounded memory: huge
// packages are streamed row by row instead of being materialized.
//
// The package also reads the older line-oriented production dialect
// (one row of decimal tile numbers per line, plus later patch lines) and
// can export the canonical text representation.
package mosaic

import (
	"errors"
	"fmt"
)

// ToolVersion is reported by the CLI and written into package headers.
const ToolVersion = "1.0.0"

// Wire markers.
const (
	// PackageMagic prefixes every .mpk package.
	PackageMagic = "MOSAICPK" // 8 bytes
	// FrameMagic prefixes every image frame and is the resynchronization
	// marker used after a damaged frame.
	FrameMagic = "MSIG" // 4 bytes
)

// Fixed header sizes.
const (
	PackageHeaderSize = 32
	FrameHeaderSize   = 56
)

// Format versions understood by the reader. New files are always written
// with FormatV2.
const (
	FormatV1 uint16 = 1 // old binary: frames contain base rows only
	FormatV2 uint16 = 2 // current: frames may contain recolor records
)

// HeaderVersion is the image-header layout version.
const HeaderVersion uint16 = 1

// Cell encodings (byte at FrameHeader[20]).
const (
	// EncUVarint encodes every tile id as an unsigned LEB128 integer
	// (uint32 range). Small ids cost one byte.
	EncUVarint byte = 0
)

// Patch layout markers (byte at FrameHeader[21]).
const (
	// PatchLayoutAbsent means the frame body is exactly Height row blocks
	// followed by the frame trailer (legacy v1 frame).
	PatchLayoutAbsent byte = 0
	// PatchLayoutRecords means rows are followed by length-framed patch
	// records, a u32(0) terminator and the frame trailer.
	PatchLayoutRecords byte = 1
)

// Hard safety limits. Declarations beyond these are rejected at the header
// before any buffer proportional to the declaration is allocated.
const (
	// MaxDimension bounds width and height independently. A row may contain
	// at most MaxDimension cells.
	MaxDimension uint32 = 1_000_000
	// MaxRowBytes bounds one encoded row block payload. A uvarint32 is at
	// most 5 bytes per cell; the slack covers the framing boundary.
	MaxRowBytes = int(MaxDimension)*5 + 16
	// MaxPatchRecordBytes bounds a single patch record payload (fixed
	// x/y plus one uvarint color).
	MaxPatchRecordBytes = 64
	// MaxPatchRecords bounds the number of patch records parsed for one
	// frame. Parsing itself is streaming, but retained overlays are capped.
	MaxPatchRecords = 2_000_000
	// MaxTextLineBytes bounds one line of the text dialect (a full
	// million-cell decimal row can be around 11 MiB).
	MaxTextLineBytes = 64 << 20
	// MaxMaterializedCells bounds the convenience in-memory Image API.
	// The streaming CLI paths do not materialize grids and can handle
	// packages far larger than this.
	MaxMaterializedCells = 32_000_000
)

// ErrorCode is the stable, machine-readable failure class.
type ErrorCode string

const (
	CodeBadMagic       ErrorCode = "bad-magic"
	CodeUnsupportedVer ErrorCode = "unsupported-version"
	CodeBadHeader      ErrorCode = "bad-header"
	CodeHeaderCRC      ErrorCode = "header-crc"
	CodeTruncated      ErrorCode = "truncated"
	CodeRowCRC         ErrorCode = "row-crc"
	CodeRecordCRC      ErrorCode = "patch-record-crc"
	CodeFrameCRC       ErrorCode = "frame-crc"
	CodeEncoding       ErrorCode = "bad-encoding"
	CodeSizeMismatch   ErrorCode = "size-mismatch"
	CodeLimit          ErrorCode = "declared-limit"
	CodeBadPatch       ErrorCode = "bad-patch"
	CodeImageNotFound  ErrorCode = "image-not-found"
	CodeRegion         ErrorCode = "bad-region"
	CodeTextFormat     ErrorCode = "text-format"
	CodeIO             ErrorCode = "io"
)

// Segment names identify the damaged part inside an image. Row and record
// segments carry 1-based ordinal suffixes, e.g. "base-row:5".
const (
	SegPackageHeader = "package-header"
	SegImageHeader   = "image-header"
	SegFrameTrailer  = "frame-trailer"
	SegPatchEnd      = "patch-terminator"

	SegBaseRowPrefix   = "base-row:"
	SegPatchRecordPref = "patch-record:"
	SegTextRowPrefix   = "text-row:"
	SegTextPatchPrefix = "text-patch:"
)

// Error is the structured diagnostic returned for every rejected package
// part. Image is the 1-based image ordinal within the package (0 for
// package-level failures); Segment names the exact section; Offset is the
// best-known absolute byte offset (-1 when unknown).
type Error struct {
	Code    ErrorCode
	Image   int
	Segment string
	Offset  int64
	Message string
	Err     error
}

func (e *Error) Error() string {
	var b []byte
	if e.Image > 0 {
		b = append(b, fmt.Sprintf("第%d幅 ", e.Image)...)
	}
	if e.Segment != "" {
		b = append(b, "["+e.Segment+"] "...)
	}
	b = append(b, e.Message...)
	b = append(b, fmt.Sprintf(" (%s)", e.Code)...)
	if e.Offset >= 0 {
		b = append(b, fmt.Sprintf(" @byte=%d", e.Offset)...)
	}
	if e.Err != nil {
		b = append(b, ": "+e.Err.Error()...)
	}
	return string(b)
}

// Unwrap exposes the underlying I/O or parsing error.
func (e *Error) Unwrap() error { return e.Err }

// AsError is a convenience that returns *Error when err is one.
func AsError(err error) *Error {
	var pe *Error
	if errors.As(err, &pe) {
		return pe
	}
	return nil
}

func pkgError(code ErrorCode, segment string, offset int64, msg string, err error) *Error {
	return &Error{Code: code, Image: 0, Segment: segment, Offset: offset, Message: msg, Err: err}
}

func frameError(ord int, code ErrorCode, segment string, offset int64, msg string, err error) *Error {
	return &Error{Code: code, Image: ord, Segment: segment, Offset: offset, Message: msg, Err: err}
}

// Warning describes a semantically invalid but structurally intact change
// (for example a patch coordinate outside the image). Such records are
// skipped as "invalid changes"; later valid records still win.
type Warning struct {
	Image   int
	Segment string
	Message string
}

func (w Warning) String() string {
	s := ""
	if w.Image > 0 {
		s = fmt.Sprintf("第%d幅 ", w.Image)
	}
	if w.Segment != "" {
		s += "[" + w.Segment + "] "
	}
	return s + w.Message
}

// Patch is one local recolor record. Coordinates are cell coordinates
// (0-based); Color is a tile id (0 is transparent).
type Patch struct {
	X     uint32
	Y     uint32
	Color uint32
}

// Region is a rectangular sub-area in cell coordinates. Zero-valued fields
// mean "from the origin"; Normalize fills the defaults against an image.
type Region struct {
	X0 int64
	Y0 int64
	W  int64
	H  int64
}

// Normalize validates and defaults the region for an image of w x h. All
// extent arithmetic is overflow-safe for int64 flag values.
func (r Region) Normalize(w, h uint32) (Region, error) {
	if r.X0 < 0 || r.Y0 < 0 || r.W < 0 || r.H < 0 {
		return r, fmt.Errorf("区域坐标不能为负")
	}
	W, H := int64(w), int64(h)
	if r.X0 >= W || r.Y0 >= H {
		return r, fmt.Errorf("区域起点 (%d,%d) 在图面 %dx%d 之外", r.X0, r.Y0, w, h)
	}
	if r.W == 0 {
		r.W = W - r.X0
	}
	if r.H == 0 {
		r.H = H - r.Y0
	}
	if r.W <= 0 || r.H <= 0 {
		return r, fmt.Errorf("区域宽高必须为正")
	}
	// Compare against the remaining span instead of computing X0+W, which
	// could overflow int64 for adversarial CLI values.
	if r.W > W-r.X0 || r.H > H-r.Y0 {
		return r, fmt.Errorf("区域 [%d,%d)+%dx%d 超出图面 %dx%d", r.X0, r.Y0, r.W, r.H, w, h)
	}
	return r, nil
}

// FrameHeader is the validated image header.
type FrameHeader struct {
	Width        uint32
	Height       uint32
	Encoding     byte
	PatchLayout  byte
	DeclaredRows uint32
	Flags        uint16
}

// FrameIndex is one entry of a package scan: either a readable frame or a
// damaged frame with its diagnostic.
type FrameIndex struct {
	Ordinal int
	Offset  int64 // absolute offset of the frame sync marker
	// RowStart is the absolute offset of the first row-block length field.
	RowStart int64
	// PatchStart is the absolute offset of the first patch record (or the
	// terminator for a patchless v2 frame); -1 for legacy frames.
	PatchStart int64

	Header     FrameHeader
	RowCount   int
	PatchCount int

	// Err is non-nil when this frame could not be read.
	Err *Error
}

// Broken reports whether the frame failed.
func (fi *FrameIndex) Broken() bool { return fi.Err != nil }

// ScanReport is the result of walking a whole package with per-frame
// isolation and resynchronization.
type ScanReport struct {
	Path    string
	Version uint16
	Frames  []*FrameIndex
	// Warnings are non-fatal semantic problems (e.g. out-of-range patches).
	Warnings []Warning
}

// OK reports whether every frame was read cleanly.
func (sr *ScanReport) OK() bool {
	for _, f := range sr.Frames {
		if f.Err != nil {
			return false
		}
	}
	return true
}

// GoodFrames returns the readable frame indices in ordinal order.
func (sr *ScanReport) GoodFrames() []*FrameIndex {
	var out []*FrameIndex
	for _, f := range sr.Frames {
		if f.Err == nil {
			out = append(out, f)
		}
	}
	return out
}

// Package is the in-memory, convenience representation of a package. Large
// packages should use the streaming file APIs instead.
type Package struct {
	Version uint16
	Images  []*Image
}

// Image is one materialized pattern. Cells is row-major with
// len(Cells)==Width*Height; Patches is kept in record (overwrite) order.
type Image struct {
	Width   uint32
	Height  uint32
	Patches []Patch
	Cells   []uint32
}

// Cell returns the base tile id at (x,y).
func (im *Image) Cell(x, y uint32) uint32 {
	return im.Cells[int(y)*int(im.Width)+int(x)]
}

// FinalGrid applies all patches in record order and returns the resulting
// grid. Repeated writes to the same cell resolve to the last well-formed
// (valid) record; out-of-range records are ignored.
func (im *Image) FinalGrid() []uint32 {
	out := append([]uint32(nil), im.Cells...)
	for _, p := range im.Patches {
		if p.X < im.Width && p.Y < im.Height {
			out[int(p.Y)*int(im.Width)+int(p.X)] = p.Color
		}
	}
	return out
}
