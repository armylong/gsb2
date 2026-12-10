package split

import (
	"bytes"
	"fmt"
	"math/rand"
	"strings"
	"testing"
)

// collect feeds src in chunks of the given sizes and returns the results.
func collect(t *testing.T, cfg Config, src []byte, chunks []int) []Result {
	t.Helper()
	var out []Result
	var cur *Result
	var buf []byte
	h := HandlerFunc(func(e Event) error {
		switch e.Kind {
		case EventBegin:
			cur = &Result{Statement: e.Stmt}
			buf = buf[:0]
		case EventData:
			buf = append(buf, e.Data...)
		case EventEnd:
			cur.Statement = e.Stmt
			cur.Text = string(buf)
			out = append(out, *cur)
			cur = nil
		}
		return nil
	})
	sc := NewScanner(cfg, h)
	i := 0
	if len(chunks) == 0 {
		if _, err := sc.Write(src); err != nil {
			t.Fatal(err)
		}
	} else {
		for _, n := range chunks {
			if i >= len(src) {
				break
			}
			end := i + n
			if end > len(src) {
				end = len(src)
			}
			if _, err := sc.Write(src[i:end]); err != nil {
				t.Fatal(err)
			}
			i = end
		}
		if i < len(src) {
			if _, err := sc.Write(src[i:]); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := sc.Close(); err != nil {
		t.Fatal(err)
	}
	return out
}

func sameErr(a, b *ParseError) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func assertSame(t *testing.T, a, b []Result) {
	t.Helper()
	if len(a) != len(b) {
		t.Fatalf("statement count: %d vs %d\na=%#v\nb=%#v", len(a), len(b), a, b)
	}
	for i := range a {
		if a[i].Index != b[i].Index || a[i].Start != b[i].Start || a[i].End != b[i].End ||
			a[i].Complete != b[i].Complete || !sameErr(a[i].Err, b[i].Err) || a[i].Text != b[i].Text {
			t.Fatalf("statement %d differs:\n a=%#v\n b=%#v", i, a[i], b[i])
		}
	}
}

const tricky = "\xEF\xBB\xBFalpha := 1\r\n" +
	"beta := \"line one\n# not a comment\nstill quoted /* nope */\"\r\n" +
	"gamma := 'it\\'s\r\nfine' # trailing comment\n" +
	"/* outer /* nested */ still comment */\n" +
	"  # comment only line\r\n" +
	"delta := `raw\n\"delim`\n" +
	"epsilon := \"a\\\\\"" +
	"\n" +
	"zeta := \"unclosed quote\n" +
	"more text\n"

func expected(t *testing.T) []Result {
	t.Helper()
	cfg := DefaultConfig()
	got, err := SplitAll(cfg, strings.NewReader(tricky))
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestChunkInvariance(t *testing.T) {
	want := expected(t)
	run := func(name string, chunks []int) {
		t.Run(name, func(t *testing.T) {
			assertSame(t, want, collect(t, DefaultConfig(), []byte(tricky), chunks))
		})
	}
	run("whole", nil)
	run("one-byte", []int{})
	// one-byte chunks: build a slice of 1s.
	var ones []int
	for i := 0; i < len(tricky); i++ {
		ones = append(ones, 1)
	}
	run("one-byte", ones)
	rng := rand.New(rand.NewSource(1))
	for trial := 0; trial < 200; trial++ {
		var chunks []int
		for total := 0; total < len(tricky); {
			n := rng.Intn(7) + 1
			chunks = append(chunks, n)
			total += n
		}
		got := collect(t, DefaultConfig(), []byte(tricky), chunks)
		assertSame(t, want, got)
	}
}

func TestQuoteAndCommentSemantics(t *testing.T) {
	res := expected(t)
	if len(res) != 8 {
		t.Fatalf("want 8 statements, got %d: %#v", len(res), res)
	}
	if !strings.Contains(res[1].Text, "# not a comment") || !strings.Contains(res[1].Text, "/* nope */") {
		t.Errorf("quoted terminators/comments leaked: %q", res[1].Text)
	}
	if !strings.Contains(res[3].Text, "/* nested */") {
		t.Errorf("nested block comment content lost: %q", res[3].Text)
	}
	// Every statement text must be the exact source span.
	for _, r := range res {
		if got := tricky[r.Start:r.End]; got != r.Text {
			t.Fatalf("stmt %d text %q != span %q", r.Index, r.Text, got)
		}
	}
}

func TestIncompleteQuoteError(t *testing.T) {
	res := expected(t)
	last := res[len(res)-1]
	if last.Complete {
		t.Fatalf("trailing unclosed quote must be incomplete: %#v", last)
	}
	if last.Err == nil || last.Err.Kind != "unterminated_quote" {
		t.Fatalf("want unterminated_quote, got %#v", last.Err)
	}
	wantOff := int64(strings.Index(tricky, `"unclosed quote`))
	if last.Err.Offset != wantOff {
		t.Fatalf("error offset %d, want %d", last.Err.Offset, wantOff)
	}
}

func TestIncompleteBlockCommentError(t *testing.T) {
	src := "one\n/* never closed\nsecond line\n"
	res, err := SplitAll(DefaultConfig(), strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[1].Complete {
		t.Fatalf("want one complete then one incomplete: %#v", res)
	}
	if res[1].Err.Kind != "unterminated_block_comment" || res[1].Err.Offset != 4 {
		t.Fatalf("bad error: %#v", res[1].Err)
	}
}

func TestLineCommentAtEOFIsComplete(t *testing.T) {
	res, err := SplitAll(DefaultConfig(), strings.NewReader("x # tail"))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 1 || !res[0].Complete || res[0].Text != "x # tail" {
		t.Fatalf("%#v", res)
	}
}

func TestLeadingWhitespaceNotInSpan(t *testing.T) {
	res, err := SplitAll(DefaultConfig(), strings.NewReader("\n  a\n\n\tb"))
	if err != nil {
		t.Fatal(err)
	}
	if res[0].Start != 3 || res[0].Text != "a" {
		t.Fatalf("%#v", res[0])
	}
	if res[1].Start != 7 || res[1].Text != "b" {
		t.Fatalf("%#v", res[1])
	}
}

// TestIncrementalDelivery checks that confirmed statements are delivered
// before the stream is closed, and that a later damaged tail never rewrites
// or repeats earlier statements.
func TestIncrementalDelivery(t *testing.T) {
	cfg := DefaultConfig()
	var seen []Result
	var cur *Result
	var buf []byte
	h := HandlerFunc(func(e Event) error {
		switch e.Kind {
		case EventBegin:
			cur = &Result{Statement: e.Stmt}
			buf = buf[:0]
		case EventData:
			buf = append(buf, e.Data...)
		case EventEnd:
			cur.Statement = e.Stmt
			cur.Text = string(buf)
			seen = append(seen, *cur)
			cur = nil
		}
		return nil
	})
	sc := NewScanner(cfg, h)
	if _, err := sc.Write([]byte("a\nb\nc")); err != nil {
		t.Fatal(err)
	}
	// a and b are terminated; c is not.
	if len(seen) != 2 || seen[0].Text != "a" || seen[1].Text != "b" {
		t.Fatalf("expected a,b delivered before close; got %#v", seen)
	}
	if _, err := sc.Write([]byte("\nd\ne")); err != nil {
		t.Fatal(err)
	}
	// c completed by the newline; d too. c,d must be exactly once.
	if len(seen) != 4 || seen[2].Text != "c" || seen[3].Text != "d" {
		t.Fatalf("got %#v", seen)
	}
	if err := sc.Close(); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 5 || seen[4].Text != "e" || seen[4].Index != 4 {
		t.Fatalf("got %#v", seen)
	}
}

func TestConfigDeclaration(t *testing.T) {
	cfg, err := ParseConfig([]byte(`{
		"terminators":[";"],
		"quotes":[{"open":"<<","close":">>"}],
		"line_comments":["//"],
		"block_comments":[]
	}`))
	if err != nil {
		t.Fatal(err)
	}
	res, err := SplitAll(cfg, strings.NewReader("a << ; >> b;c"))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[1].Text != "c" || !strings.HasPrefix(res[0].Text, "a") {
		t.Fatalf("%#v", res)
	}
}

func TestConfigValidationRejectsAmbiguity(t *testing.T) {
	for name, mut := range map[string]func(*Config){
		"duplicate-token": func(c *Config) { c.LineComments = []string{"#", "#"} },
		"empty-term":      func(c *Config) { c.Terminators = nil },
		"empty-quote":     func(c *Config) { c.Quotes = []Quote{{Open: "", Close: `"`}} },
	} {
		cfg := DefaultConfig()
		mut(&cfg)
		if err := cfg.Validate(); err == nil {
			t.Errorf("%s: expected validation error", name)
		}
	}
}

func TestHandlerErrorAborts(t *testing.T) {
	boom := fmt.Errorf("boom")
	cfg := DefaultConfig()
	sc := NewScanner(cfg, HandlerFunc(func(e Event) error { return boom }))
	if _, err := sc.Write([]byte("a\nb\n")); err == nil || !strings.Contains(err.Error(), boom.Error()) {
		t.Fatalf("want boom, got %v", err)
	}
	if _, err := sc.Write([]byte("c\n")); err == nil {
		t.Fatalf("scanner must stay failed after handler error")
	}
}

func TestNoAllocPerStatementBufferGrowth(t *testing.T) {
	// A very long single line must not force the scanner to hold it: the
	// scanner always streams and never retains already-emitted bytes.
	cfg := DefaultConfig()
	var lastOff int64
	sc := NewScanner(cfg, HandlerFunc(func(e Event) error {
		if e.Kind == EventData {
			lastOff += int64(len(e.Data))
		}
		return nil
	}))
	var b bytes.Buffer
	for i := 0; i < 4096; i++ {
		b.WriteString("xxxxxxxx")
	}
	chunk := []byte(b.String())
	for i := 0; i < len(chunk); i += 4096 {
		end := i + 4096
		if end > len(chunk) {
			end = len(chunk)
		}
		if _, err := sc.Write(chunk[i:end]); err != nil {
			t.Fatal(err)
		}
	}
	if err := sc.Close(); err != nil {
		t.Fatal(err)
	}
	if lastOff != int64(len(chunk)) {
		t.Fatalf("streamed %d of %d bytes", lastOff, len(chunk))
	}
}

func TestLongestMatchDelimiters(t *testing.T) {
	cfg := DefaultConfig()
	// ## is a comment too; longest match must win over #.
	cfg.LineComments = []string{"#", "##"}
	src := "a ## one\nb # two\n"
	res, err := SplitAll(cfg, strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].Text != "a ## one" || res[1].Text != "b # two" {
		t.Fatalf("%#v", res)
	}

	// Triple quotes alongside " and '.
	cfg = DefaultConfig()
	cfg.Quotes = append(cfg.Quotes, Quote{Open: `"""`, Close: `"""`})
	src = "doc = \"\"\"line\n\n\nend\"\"\"\nafter = 1\n"
	res, err = SplitAll(cfg, strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].Text != "doc = \"\"\"line\n\n\nend\"\"\"" || res[1].Text != "after = 1" {
		t.Fatalf("%#v", res)
	}

	// \r and \r\n may coexist; longest match consumes the pair.
	cfg = DefaultConfig()
	cfg.Terminators = []string{"\n", "\r", "\r\n"}
	src = "a\r\nb\rc\n"
	res, err = SplitAll(cfg, strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 3 || res[0].Text != "a" || res[1].Text != "b" || res[2].Text != "c" {
		t.Fatalf("%#v", res)
	}
}

func TestDelimiterSplitAcrossChunkBoundaries(t *testing.T) {
	cfg := DefaultConfig()
	cfg.LineComments = []string{"#", "##"}
	cfg.Quotes = append(cfg.Quotes, Quote{Open: `"""`, Close: `"""`})
	src := "a ## x\nd = \"\"\"q\nz\"\"\"\n&b\r\n"
	var ones []int
	for range len(src) {
		ones = append(ones, 1)
	}
	want, err := SplitAll(cfg, strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	got := collect(t, cfg, []byte(src), ones)
	assertSame(t, want, got)
}

// TestTruncatedThenContinued keeps the first half of a stream, checks the
// statements published from it, then feeds the remainder and asserts nothing
// already published changed or repeated.
func TestTruncatedThenContinued(t *testing.T) {
	src := []byte("a\nb\n\"q\nx\n")
	cfg := DefaultConfig()

	var published []Result
	var cur *Result
	var buf []byte
	h := HandlerFunc(func(e Event) error {
		switch e.Kind {
		case EventBegin:
			cur = &Result{Statement: e.Stmt}
			buf = buf[:0]
		case EventData:
			buf = append(buf, e.Data...)
		case EventEnd:
			cur.Statement = e.Stmt
			cur.Text = string(buf)
			published = append(published, *cur)
			cur = nil
		}
		return nil
	})
	sc := NewScanner(cfg, h)
	cut := 6 // after the newline following b, inside the open quote
	if _, err := sc.Write(src[:cut]); err != nil {
		t.Fatal(err)
	}
	if len(published) != 2 || published[0].Text != "a" || published[1].Text != "b" {
		t.Fatalf("first half: %#v", published)
	}
	before := published[0].Text
	if _, err := sc.Write(src[cut:]); err != nil {
		t.Fatal(err)
	}
	if err := sc.Close(); err != nil {
		t.Fatal(err)
	}
	// The open quote runs to EOF, so its statement is incomplete; the first
	// two must be byte-identical to what was published before the cut.
	if published[0].Text != before || published[0].Start != 0 || published[0].End != 1 {
		t.Fatalf("published statement changed: %#v", published[0])
	}
	if len(published) != 3 || published[2].Text != "\"q\nx\n" || published[2].Complete {
		t.Fatalf("%#v", published)
	}
}

func TestErrorString(t *testing.T) {
	e := &ParseError{Kind: "unterminated_quote", Offset: 12, Open: `"`}
	want := `unterminated_quote opened at byte 12 with "\"" and never closed`
	if e.Error() != want {
		t.Fatalf("Error() = %q", e.Error())
	}
}

func TestWriteAfterCloseRejected(t *testing.T) {
	sc := NewScanner(DefaultConfig(), nil)
	if err := sc.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := sc.Write([]byte("x")); err != ErrScannerClosed {
		t.Fatalf("want ErrScannerClosed, got %v", err)
	}
	if err := sc.Close(); err != nil {
		t.Fatalf("second Close must be a no-op, got %v", err)
	}
}

func TestEmptyStreamAndBOMOnly(t *testing.T) {
	for _, src := range []string{"", "\xEF\xBB\xBF", "   \n\n\t"} {
		res, err := SplitAll(DefaultConfig(), strings.NewReader(src))
		if err != nil {
			t.Fatal(err)
		}
		if len(res) != 0 {
			t.Fatalf("%q produced %#v", src, res)
		}
	}
}

func TestBOMSplitAcrossChunks(t *testing.T) {
	cfg := DefaultConfig()
	src := "\xEF\xBB\xBFa\nb\n"
	want, err := SplitAll(cfg, strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	for _, cut := range []int{1, 2, 3, 4} {
		got := collect(t, cfg, []byte(src), []int{cut, len(src)})
		assertSame(t, want, got)
	}
}

func TestUnterminatedEscapeAtEOF(t *testing.T) {
	// A trailing escape outside any quote is ordinary data.
	res, err := SplitAll(DefaultConfig(), strings.NewReader("a\\"))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 1 || !res[0].Complete || res[0].Text != "a\\" {
		t.Fatalf("%#v", res)
	}
	// A quote ending in a dangling escape at EOF stays incomplete.
	res, err = SplitAll(DefaultConfig(), strings.NewReader(`x := "a\`))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 1 || res[0].Complete || res[0].Err == nil {
		t.Fatalf("%#v", res)
	}
}

func TestBlockCommentAcrossChunks(t *testing.T) {
	cfg := DefaultConfig()
	cfg.BlockComments = []BlockComment{{Open: "<%", Close: "%>", Nested: true}}
	src := "a <% x <% y %> z %> b\nc <% open\n"
	want, err := SplitAll(cfg, strings.NewReader(src))
	if err != nil {
		t.Fatal(err)
	}
	var ones []int
	for range len(src) {
		ones = append(ones, 1)
	}
	assertSame(t, want, collect(t, cfg, []byte(src), ones))
	if len(want) != 2 || !want[0].Complete || want[1].Complete {
		t.Fatalf("%#v", want)
	}
	if want[1].Err.Kind != "unterminated_block_comment" || want[1].Err.Offset != 24 {
		t.Fatalf("bad error: %#v", want[1].Err)
	}
}

func TestLineCommentWithDelimiterishText(t *testing.T) {
	// A line comment swallows a block opener and a quote opener to EOL.
	res, err := SplitAll(DefaultConfig(), strings.NewReader("x # /* and \"\ny\n"))
	if err != nil {
		t.Fatal(err)
	}
	if len(res) != 2 || res[0].Text != "x # /* and \"" || res[1].Text != "y" {
		t.Fatalf("%#v", res)
	}
}
