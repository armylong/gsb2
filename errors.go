package streamyaml

import "fmt"

// ErrorMode controls what the parser does when it encounters damaged input.
type ErrorMode int

const (
	// ErrorAbort is the default: the first error is returned from Write or
	// Close and the parser enters a fatal state.
	ErrorAbort ErrorMode = iota
	// ErrorSkip reports the error through an Event of kind Error (and
	// Parser.Errors) and skips the damaged paragraph, continuing with the
	// next recoverable line/construct. The parser never panics or hangs.
	ErrorSkip
)

// ParseError describes a lexical or structural YAML problem with a precise
// 1-based line and byte column.
type ParseError struct {
	// Line is the 1-based physical line number.
	Line int
	// Column is the 1-based byte column (UTF-8 bytes, not runes).
	Column int
	// Offset is the byte offset in the whole stream where possible (-1 if
	// unavailable).
	Offset int
	// Msg is the human readable description.
	Msg string
}

func (e *ParseError) Error() string {
	if e == nil {
		return "yamlstream: <nil>"
	}
	return fmt.Sprintf("yamlstream:%d:%d: %s", e.Line, e.Column, e.Msg)
}

// Config configures a Parser. Use the With* options rather than constructing
// Config directly.
type Config struct {
	// MaxDepth limits nested mapping/sequence/flow depth. Default 1000.
	MaxDepth int
	// MaxLineBytes limits the length of a single physical line without a
	// newline. A line longer than this is reported as an error. 0 means no
	// limit. Default 64 MiB.
	MaxLineBytes int
	// ErrorMode selects abort or skip-on-error. Default ErrorAbort.
	ErrorMode ErrorMode
}

// DefaultMaxDepth is the default nesting limit.
const DefaultMaxDepth = 1000

// DefaultMaxLineBytes is the default per-line buffer cap (64 MiB).
const DefaultMaxLineBytes = 64 << 20

// Option configures a Parser.
type Option func(*Config)

// WithMaxDepth sets the maximum allowed nesting depth.
func WithMaxDepth(n int) Option {
	return func(c *Config) { c.MaxDepth = n }
}

// WithMaxLineBytes sets the maximum accepted physical line length.
func WithMaxLineBytes(n int) Option {
	return func(c *Config) { c.MaxLineBytes = n }
}

// WithErrorMode selects abort or skip recovery.
func WithErrorMode(m ErrorMode) Option {
	return func(c *Config) { c.ErrorMode = m }
}

// WithSkipErrors is shorthand for WithErrorMode(ErrorSkip).
func WithSkipErrors() Option {
	return WithErrorMode(ErrorSkip)
}

func defaultConfig() Config {
	return Config{
		MaxDepth:     DefaultMaxDepth,
		MaxLineBytes: DefaultMaxLineBytes,
		ErrorMode:    ErrorAbort,
	}
}
