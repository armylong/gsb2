package hpack

import "fmt"

// ErrorKind classifies every way a header block can be rejected.
type ErrorKind int

const (
	KindTruncated ErrorKind = iota + 1
	KindIntegerOverflow
	KindIntegerTooLong
	KindInvalidRepresentation
	KindInvalidIndex
	KindHuffmanInvalid
	KindHuffmanEOS
	KindStringTooLong
	KindBlockTooLarge
	KindTooManyFields
	KindHeaderListTooLarge
	KindTableUpdateMisplaced
	KindTableUpdateTooLarge
	KindNilDecoder
	KindClosed
	KindInternal
	KindInvalidField
)

var kindNames = map[ErrorKind]string{
	KindTruncated:             "truncated header block",
	KindIntegerOverflow:       "integer overflow",
	KindIntegerTooLong:        "integer encoding too long",
	KindInvalidRepresentation: "invalid header field representation",
	KindInvalidIndex:          "invalid header table index",
	KindHuffmanInvalid:        "invalid huffman encoding",
	KindHuffmanEOS:            "huffman EOS symbol inside string literal",
	KindStringTooLong:         "string literal too long",
	KindBlockTooLarge:         "header block too large",
	KindTooManyFields:         "too many header fields",
	KindHeaderListTooLarge:    "header list over byte budget",
	KindTableUpdateMisplaced:  "dynamic table size update after header field",
	KindTableUpdateTooLarge:   "dynamic table size update exceeds allowed size",
	KindNilDecoder:            "nil decoder",
	KindClosed:                "decoder closed",
	KindInternal:              "internal decoder fault",
	KindInvalidField:          "invalid header field",
}

// ProtocolError is returned for every rejected header block. Never panic.
type ProtocolError struct {
	Kind   ErrorKind
	Detail string
	Offset int // byte offset in the header block where the fault was detected.
}

func (e *ProtocolError) Error() string {
	name, ok := kindNames[e.Kind]
	if !ok {
		name = "unknown hpack error"
	}
	if e.Detail == "" {
		return fmt.Sprintf("hpack: %s at offset %d", name, e.Offset)
	}
	return fmt.Sprintf("hpack: %s at offset %d: %s", name, e.Offset, e.Detail)
}

// Is lets callers match sentinel errors with errors.Is.
func (e *ProtocolError) Is(target error) bool {
	t, ok := target.(*ProtocolError)
	if !ok {
		return false
	}
	return t.Kind == e.Kind && t.Detail == ""
}

func (k ErrorKind) sentinel() error { return &ProtocolError{Kind: k} }

// Sentinels usable with errors.Is.
var (
	ErrTruncated             = KindTruncated.sentinel()
	ErrIntegerOverflow       = KindIntegerOverflow.sentinel()
	ErrIntegerTooLong        = KindIntegerTooLong.sentinel()
	ErrInvalidRepresentation = KindInvalidRepresentation.sentinel()
	ErrInvalidIndex          = KindInvalidIndex.sentinel()
	ErrHuffmanInvalid        = KindHuffmanInvalid.sentinel()
	ErrHuffmanEOS            = KindHuffmanEOS.sentinel()
	ErrStringTooLong         = KindStringTooLong.sentinel()
	ErrBlockTooLarge         = KindBlockTooLarge.sentinel()
	ErrTooManyFields         = KindTooManyFields.sentinel()
	ErrHeaderListTooLarge    = KindHeaderListTooLarge.sentinel()
	ErrTableUpdateMisplaced  = KindTableUpdateMisplaced.sentinel()
	ErrTableUpdateTooLarge   = KindTableUpdateTooLarge.sentinel()
	ErrNilDecoder            = KindNilDecoder.sentinel()
	ErrClosed                = KindClosed.sentinel()
	ErrInternal              = KindInternal.sentinel()
	ErrInvalidField          = KindInvalidField.sentinel()
)

func errorAt(kind ErrorKind, offset int, format string, args ...any) *ProtocolError {
	return &ProtocolError{Kind: kind, Offset: offset, Detail: fmt.Sprintf(format, args...)}
}
