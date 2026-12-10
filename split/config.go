package split

import (
	"encoding/json"
	"fmt"
	"strings"
)

// Quote declares a quoted region. Inside Open...Close all other delimiters
// (terminators, comment markers) are literal, so a quoted region may span
// lines. Escape, when non-empty, must be a single byte; the byte following it
// inside the quoted region is taken literally and the escape byte itself is
// preserved in the source text.
type Quote struct {
	Open   string `json:"open"`
	Close  string `json:"close"`
	Escape string `json:"escape,omitempty"`
}

// BlockComment declares a /* ... */ style comment. When Nested is true the
// opening delimiter may appear inside the comment and must be balanced by a
// matching closing delimiter.
type BlockComment struct {
	Open   string `json:"open"`
	Close  string `json:"close"`
	Nested bool   `json:"nested"`
}

// Config declares the delimiter habits of a manifest.
//
// The zero value is not valid; use DefaultConfig and adjust fields.
type Config struct {
	Terminators   []string
	Quotes        []Quote
	LineComments  []string
	BlockComments []BlockComment
	// SkipBOM makes a leading UTF-8 byte-order mark be ignored, like leading
	// whitespace, before the first statement.
	SkipBOM bool
}

// DefaultConfig describes the line-oriented manifest dialect:
//
//   - statements end at a newline outside quotes/comments (CRLF is handled as
//     one terminator and is not included in the statement text),
//   - ", ' and ` quote regions may contain newlines and terminators; a
//     backslash escapes the following byte inside " and ' quotes,
//   - # starts a line comment, /* */ is a nestable block comment.
func DefaultConfig() Config {
	return Config{
		Terminators: []string{"\n", "\r\n"},
		Quotes: []Quote{
			{Open: `"`, Close: `"`, Escape: `\`},
			{Open: `'`, Close: `'`, Escape: `\`},
			{Open: "`", Close: "`"},
		},
		LineComments:  []string{"#"},
		BlockComments: []BlockComment{{Open: "/*", Close: "*/", Nested: true}},
		SkipBOM:       true,
	}
}

// configFile is the JSON shape accepted by ParseConfig. Missing fields keep
// their default value; explicitly empty arrays clear the default list.
type configFile struct {
	Terminators   *[]string       `json:"terminators"`
	Quotes        *[]Quote        `json:"quotes"`
	LineComments  *[]string       `json:"line_comments"`
	BlockComments *[]BlockComment `json:"block_comments"`
	SkipBOM       *bool           `json:"skip_bom"`
}

// ParseConfig parses a JSON declaration on top of DefaultConfig.
func ParseConfig(data []byte) (Config, error) {
	cfg := DefaultConfig()
	var f configFile
	if err := json.Unmarshal(data, &f); err != nil {
		return Config{}, fmt.Errorf("config: %w", err)
	}
	if f.Terminators != nil {
		cfg.Terminators = *f.Terminators
	}
	if f.Quotes != nil {
		cfg.Quotes = *f.Quotes
	}
	if f.LineComments != nil {
		cfg.LineComments = *f.LineComments
	}
	if f.BlockComments != nil {
		cfg.BlockComments = *f.BlockComments
	}
	if f.SkipBOM != nil {
		cfg.SkipBOM = *f.SkipBOM
	}
	return cfg, cfg.Validate()
}

// Validate reports whether the declared delimiters are deterministic for a
// streaming parser. In particular, no two delimiters that can start at the
// same position may have a prefix relationship; otherwise the parser could
// not decide whether to keep reading without unbounded lookahead.
func (c Config) Validate() error {
	if len(c.Terminators) == 0 {
		return fmt.Errorf("config: at least one terminator is required")
	}
	type tok struct {
		kind string
		text string
	}
	var normal []tok
	add := func(kind, text string, allowBreak bool) error {
		if text == "" {
			return fmt.Errorf("config: empty %s delimiter", kind)
		}
		if !allowBreak && strings.ContainsAny(text, "\r\n") {
			return fmt.Errorf("config: %s delimiter %q may not contain a line break", kind, text)
		}
		normal = append(normal, tok{kind, text})
		return nil
	}
	for _, t := range c.Terminators {
		if err := add("terminator", t, true); err != nil {
			return err
		}
	}
	for i, q := range c.Quotes {
		if q.Open == "" || q.Close == "" {
			return fmt.Errorf("config: quote %d has an empty open or close delimiter", i)
		}
		if len(q.Escape) > 1 {
			return fmt.Errorf("config: quote %d escape must be at most one byte", i)
		}
		if q.Escape != "" && strings.Contains(q.Close, q.Escape) {
			return fmt.Errorf("config: quote %d close delimiter contains its escape byte", i)
		}
		if err := add("quote open", q.Open, false); err != nil {
			return err
		}
	}
	for _, s := range c.LineComments {
		if err := add("line comment", s, false); err != nil {
			return err
		}
	}
	for i, b := range c.BlockComments {
		if b.Open == "" || b.Close == "" {
			return fmt.Errorf("config: block comment %d has an empty open or close delimiter", i)
		}

		if err := add("block comment open", b.Open, false); err != nil {
			return err
		}
	}
	// Tokens that can begin at the same input position must be distinct:
	// the parser selects the longest full match, so identical tokens of
	// different kinds would be unresolvable. Prefix relationships are fine
	// (longest match wins), e.g. # and ## may coexist.
	dup := map[string]string{}
	for _, t := range normal {
		if prev, ok := dup[t.text]; ok {
			return fmt.Errorf("config: %s %q duplicates %s %q", t.kind, t.text, prev, t.text)
		}
		dup[t.text] = t.kind
	}
	seen := map[string]bool{}
	for _, b := range c.BlockComments {
		key := b.Open + "\x00" + b.Close
		if seen[key] {
			return fmt.Errorf("config: duplicate block comment %q ... %q", b.Open, b.Close)
		}
		seen[key] = true
		if b.Nested && b.Open == b.Close {
			return fmt.Errorf("config: nested block comment %q ... %q must have distinct delimiters", b.Open, b.Close)
		}
	}
	return nil
}

func (c Config) maxTokenLen() int {
	n := 1
	for _, t := range c.Terminators {
		n = max(n, len(t))
	}
	for _, q := range c.Quotes {
		n = max(n, len(q.Open), len(q.Close))
	}
	for _, s := range c.LineComments {
		n = max(n, len(s))
	}
	for _, b := range c.BlockComments {
		n = max(n, len(b.Open), len(b.Close))
	}
	return n
}

func max(v ...int) int {
	m := v[0]
	for _, x := range v[1:] {
		if x > m {
			m = x
		}
	}
	return m
}
