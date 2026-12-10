// Package streamyaml implements a incremental, streaming YAML configuration
// parser using only the Go standard library.
//
// It consumes byte fragments as they arrive (for example from a network
// socket or an LLM token stream) and emits ordered Events that carry the
// full logical path of every mapping, sequence, scalar and document
// separator. The event sequence produced by feeding the input in arbitrary
// byte chunks is identical to the sequence produced by feeding the whole
// input at once.
//
// The parser is line oriented but keeps only O(longest line + nesting
// depth) state for ordinary documents; large block scalars are delivered as
// a stream of BlockChunk events instead of being accumulated.
package streamyaml

import (
	"strings"
)

// Kind identifies the kind of an Event.
type Kind int

const (
	// DocStart is emitted once before the first event of a document.
	DocStart Kind = iota
	// DocEnd is emitted after the last event of a document.
	DocEnd
	// MapStart marks the beginning of a block or flow mapping.
	MapStart
	// MapEnd marks the end of a mapping.
	MapEnd
	// SeqStart marks the beginning of a block or flow sequence.
	SeqStart
	// SeqEnd marks the end of a sequence.
	SeqEnd
	// Key marks a completed mapping key. Path is the parent container path
	// and Event.Key holds the decoded key.
	Key
	// Value marks a complete scalar value. Path is the full path of the
	// value (including its mapping key or sequence index).
	Value
	// BlockStart marks the start of a literal (|) or folded (>) block
	// scalar. Followed by zero or more BlockChunk events and BlockEnd.
	BlockStart
	// BlockChunk carries a fragment of a block scalar's decoded text.
	// Concatenating all BlockChunk.Value in order equals the scalar value.
	BlockChunk
	// BlockEnd marks the end of a block scalar.
	BlockEnd
	// Error is emitted in ErrorSkip mode when a damaged paragraph is
	// skipped. Event.Err carries the *ParseError.
	Error
)

// String returns a stable textual name of the event kind.
func (k Kind) String() string {
	switch k {
	case DocStart:
		return "doc-start"
	case DocEnd:
		return "doc-end"
	case MapStart:
		return "map-start"
	case MapEnd:
		return "map-end"
	case SeqStart:
		return "seq-start"
	case SeqEnd:
		return "seq-end"
	case Key:
		return "key"
	case Value:
		return "value"
	case BlockStart:
		return "block-start"
	case BlockChunk:
		return "block-chunk"
	case BlockEnd:
		return "block-end"
	case Error:
		return "error"
	default:
		return "unknown"
	}
}

// Style describes the lexical style of a scalar.
type Style uint8

const (
	// Plain is an unquoted scalar.
	Plain Style = iota
	// SingleQuoted is a '...' scalar.
	SingleQuoted
	// DoubleQuoted is a "..." scalar with escape processing.
	DoubleQuoted
	// LiteralBlock is a | block scalar.
	LiteralBlock
	// FoldedBlock is a > block scalar.
	FoldedBlock
)

// String returns the style name.
func (s Style) String() string {
	switch s {
	case Plain:
		return "plain"
	case SingleQuoted:
		return "single-quoted"
	case DoubleQuoted:
		return "double-quoted"
	case LiteralBlock:
		return "literal-block"
	case FoldedBlock:
		return "folded-block"
	default:
		return "unknown"
	}
}

// Seg is one segment of a full path: either a mapping key or a sequence
// index.
type Seg struct {
	// Key is the mapping key when IsIndex is false.
	Key string
	// Index is the sequence index when IsIndex is true.
	Index int
	// IsIndex selects Index over Key.
	IsIndex bool
}

// KeySeg builds a mapping-key path segment.
func KeySeg(key string) Seg { return Seg{Key: key} }

// IndexSeg builds a sequence-index path segment.
func IndexSeg(i int) Seg { return Seg{Index: i, IsIndex: true} }

// Path is the full logical path from the document root to a node.
type Path []Seg

// Clone returns a copy that is safe to retain after the parser reuses its
// internal path buffers.
func (p Path) Clone() Path {
	if p == nil {
		return nil
	}
	out := make(Path, len(p))
	copy(out, p)
	return out
}

// Append returns a new path with s appended; the receiver is not modified.
func (p Path) Append(s Seg) Path {
	out := make(Path, 0, len(p)+1)
	out = append(out, p...)
	out = append(out, s)
	return out
}

// Encode returns a stable, unambiguous string key for the path. It is meant
// for map indexing (unlike String which is human oriented).
func (p Path) Encode() string {
	var b strings.Builder
	for _, s := range p {
		if s.IsIndex {
			b.WriteByte(0x1f)
			b.WriteString("i")
			b.WriteString(itoa(s.Index))
		} else {
			b.WriteByte(0x1f)
			b.WriteString("k")
			b.WriteString(strconvQuote(s.Key))
		}
	}
	return b.String()
}

// String renders the path as dotted keys with [i] indices. Keys containing
// dots, brackets or whitespace are quoted.
func (p Path) String() string {
	var b strings.Builder
	for i, s := range p {
		if s.IsIndex {
			b.WriteByte('[')
			b.WriteString(itoa(s.Index))
			b.WriteByte(']')
			continue
		}
		if i > 0 && !p[i-1].IsIndex {
			b.WriteByte('.')
		}
		if needsPathQuote(s.Key) {
			b.WriteByte('"')
			b.WriteString(strings.ReplaceAll(s.Key, `"`, `\"`))
			b.WriteByte('"')
		} else {
			b.WriteString(s.Key)
		}
	}
	return b.String()
}

func needsPathQuote(k string) bool {
	if k == "" {
		return true
	}
	for _, r := range k {
		switch r {
		case '.', '[', ']', ' ', '\t', '"', '\n':
			return true
		}
	}
	return false
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	neg := i < 0
	if neg {
		i = -i
	}
	var buf [24]byte
	pos := len(buf)
	for i > 0 {
		pos--
		buf[pos] = byte('0' + i%10)
		i /= 10
	}
	if neg {
		pos--
		buf[pos] = '-'
	}
	return string(buf[pos:])
}

// strconvQuote escapes a key for use inside Encode's length-free framing by
// doubling backslashes and control bytes are replaced; Encode only needs
// injectivity, and 0x1f separators cannot appear because we escape them.
func strconvQuote(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch r {
		case '\\':
			b.WriteString(`\\`)
		case 0x1f:
			b.WriteString(`\u001f`)
		case '\n':
			b.WriteString(`\n`)
		case '\r':
			b.WriteString(`\r`)
		case '\t':
			b.WriteString(`\t`)
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Event is one incremental parse result. Every Path owned by an Event is a
// fresh copy and may be retained by the caller.
type Event struct {
	// Kind is the event kind.
	Kind Kind
	// Path is the full path of the node the event belongs to. For Key
	// events this is the parent mapping path.
	Path Path
	// Key is the decoded mapping key for Key events.
	Key string
	// Value is the decoded scalar value for Value events and the text
	// fragment for BlockChunk events.
	Value string
	// Style is the scalar style (Value/BlockStart events).
	Style Style
	// Null reports that a plain scalar is an empty/null token.
	Null bool
	// Line is the 1-based physical line where the construct starts.
	Line int
	// Column is the 1-based byte column where the construct starts.
	Column int
	// Doc is the zero-based document index.
	Doc int
	// Err is populated for Kind == Error.
	Err *ParseError
}

// Handler receives Events produced by a Parser. Implementations must be
// safe for concurrent use if the same Handler is shared between Parsers;
// for a single Parser calls are serialized by the Parser mutex.
type Handler interface {
	Handle(Event)
}

// HandlerFunc adapts a function to a Handler.
type HandlerFunc func(Event)

// Handle calls f(e).
func (f HandlerFunc) Handle(e Event) { f(e) }
