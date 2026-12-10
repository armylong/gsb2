package streamyaml

import (
	"strings"
	"testing"
)

// TestInternalBufferBounded white-box checks that after processing a large
// stream in small fragments the parser retains only a tiny line buffer and
// no open scalar state, and that a multi-MiB line buffer is released after
// the line is consumed.
func TestInternalBufferBounded(t *testing.T) {
	var b strings.Builder
	b.WriteString("root:\n")
	for i := 0; i < 300_000; i++ {
		b.WriteString("  key_")
		b.WriteString(itoa(i))
		b.WriteString(": value_")
		b.WriteString(itoa(i))
		b.WriteByte('\n')
	}
	data := []byte(b.String())

	p := NewParser(HandlerFunc(func(Event) {}))
	const chunk = 4096
	for off := 0; off < len(data); off += chunk {
		end := off + chunk
		if end > len(data) {
			end = len(data)
		}
		if _, err := p.Write(data[off:end]); err != nil {
			t.Fatal(err)
		}
	}
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.stack) != 0 {
		t.Errorf("stack not drained: %d frames", len(p.stack))
	}
	if p.mode != mNormal || p.plain != nil || p.quote != nil || p.block != nil || p.flow != nil {
		t.Errorf("transient state not cleared: mode=%d", p.mode)
	}
	if cap(p.buf) > 64<<10 {
		t.Errorf("retained buffer capacity %d exceeds 64 KiB", cap(p.buf))
	}
}

// TestInternalHugeLineBufferReleased checks compaction after an over-large
// single physical line.
func TestInternalHugeLineBufferReleased(t *testing.T) {
	huge := "big: " + strings.Repeat("z", 2<<20) + "\n"
	p := NewParser(HandlerFunc(func(Event) {}), WithMaxLineBytes(16<<20))
	for i := 0; i < len(huge); i += 8192 {
		end := i + 8192
		if end > len(huge) {
			end = len(huge)
		}
		if _, err := p.Write([]byte(huge[i:end])); err != nil {
			t.Fatal(err)
		}
	}
	if err := p.Close(); err != nil {
		t.Fatal(err)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	if cap(p.buf) > 1<<16 {
		t.Errorf("huge line backing array retained: cap=%d", cap(p.buf))
	}
}
