package protocol

import (
	"errors"
	"fmt"
)

// Code is a protocol-level error code reported to the peer via GOAWAY or a
// per-stream RST_STREAM. It mirrors the class of fault, not the HTTP status.
type Code uint32

const (
	CodeNoError             Code = 0x0
	CodeProtocolError       Code = 0x1
	CodeInternalError       Code = 0x2
	CodeFlowControlError    Code = 0x3
	CodeSettingsTimeout     Code = 0x4
	CodeStreamClosed        Code = 0x5
	CodeFrameSizeError      Code = 0x6
	CodeRefusedStream       Code = 0x7
	CodeCancel              Code = 0x8
	CodeCompressionError    Code = 0x9
	CodeStreamLimitReached  Code = 0xa
	CodeHeaderBudget        Code = 0xb
	CodeInvalidWindowUpdate Code = 0xc
	CodeZeroIncrement       Code = 0xd
)

var codeNames = map[Code]string{
	CodeNoError:             "NO_ERROR",
	CodeProtocolError:       "PROTOCOL_ERROR",
	CodeInternalError:       "INTERNAL_ERROR",
	CodeFlowControlError:    "FLOW_CONTROL_ERROR",
	CodeSettingsTimeout:     "SETTINGS_TIMEOUT",
	CodeStreamClosed:        "STREAM_CLOSED",
	CodeFrameSizeError:      "FRAME_SIZE_ERROR",
	CodeRefusedStream:       "REFUSED_STREAM",
	CodeCancel:              "CANCEL",
	CodeCompressionError:    "COMPRESSION_ERROR",
	CodeStreamLimitReached:  "STREAM_LIMIT_REACHED",
	CodeHeaderBudget:        "HEADER_BUDGET_EXCEEDED",
	CodeInvalidWindowUpdate: "INVALID_WINDOW_UPDATE",
	CodeZeroIncrement:       "ZERO_WINDOW_INCREMENT",
}

func (c Code) String() string {
	if s, ok := codeNames[c]; ok {
		return s
	}
	return fmt.Sprintf("CODE_0x%x", uint32(c))
}

// ProtocolError is the single error type produced by the engine. Every
// rejected frame or header block maps to a Code plus a human detail. The
// connection uses it to decide between a connection-level GOAWAY and a
// stream-level RST_STREAM.
type ProtocolError struct {
	Code   Code
	Stream uint32 // 0 for connection-level faults
	Detail string
}

func (e *ProtocolError) Error() string {
	if e.Stream != 0 {
		return fmt.Sprintf("protocol: %s on stream %d: %s", e.Code, e.Stream, e.Detail)
	}
	return fmt.Sprintf("protocol: %s: %s", e.Code, e.Detail)
}

// Is matches by error code, enabling errors.Is(err, ErrProtocol).
func (e *ProtocolError) Is(target error) bool {
	var t *ProtocolError
	if errors.As(target, &t) {
		return t.Code == e.Code
	}
	return false
}

// Coders usable with errors.Is when only the class matters.
var (
	ErrProtocol      = &ProtocolError{Code: CodeProtocolError}
	ErrFrameSize     = &ProtocolError{Code: CodeFrameSizeError}
	ErrFlowControl   = &ProtocolError{Code: CodeFlowControlError}
	ErrStreamClosed  = &ProtocolError{Code: CodeStreamClosed}
	ErrCompression   = &ProtocolError{Code: CodeCompressionError}
	ErrStreamLimit   = &ProtocolError{Code: CodeStreamLimitReached}
	ErrHeaderBudget  = &ProtocolError{Code: CodeHeaderBudget}
	ErrZeroIncrement = &ProtocolError{Code: CodeZeroIncrement}
	ErrInternal      = &ProtocolError{Code: CodeInternalError}
)

func protoErr(code Code, stream uint32, format string, args ...any) *ProtocolError {
	return &ProtocolError{Code: code, Stream: stream, Detail: fmt.Sprintf(format, args...)}
}

// Application-facing sentinel errors. They are distinct from *ProtocolError so
// callers can tell "the connection ended" from "the peer violated the protocol".
var (
	// ErrConnClosed is returned when an operation touches a connection or
	// stream after the connection ended.
	ErrConnClosed = errors.New("protocol: connection closed")
	// ErrStreamReset is delivered to readers/writers of a stream that was
	// reset by either endpoint; the cause is joined alongside this value.
	ErrStreamReset = errors.New("protocol: stream reset")
)
