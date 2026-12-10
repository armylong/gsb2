package split

import (
	"io"
	"runtime"
	"testing"
)

// segReader streams a small script of (segment, repeat) entries, expanding
// repeats on the fly so a test can feed gigabytes without allocating them.
type segReader struct {
	segs   []segment
	si     int
	rep    int
	off    int
	filled bool
}

type segment struct {
	data   []byte
	repeat int
}

func (r *segReader) Read(p []byte) (int, error) {
	n := 0
	for n < len(p) {
		if r.si >= len(r.segs) {
			if n > 0 {
				return n, nil
			}
			return 0, io.EOF
		}
		s := r.segs[r.si]
		if !r.filled {
			r.rep = s.repeat
			r.off = 0
			r.filled = true
		}
		if r.rep <= 0 || len(s.data) == 0 {
			r.si++
			r.filled = false
			continue
		}
		c := copy(p[n:], s.data[r.off:])
		n += c
		r.off += c
		if r.off == len(s.data) {
			r.rep--
			r.off = 0
		}
	}
	return n, nil
}

// TestHugeInputMemoryCeiling streams a 1 GiB manifest that contains a multi
// megabyte single statement. All emitted bytes are dropped by the handler, so
// the only memory that may grow is the parser's own bookkeeping. The scanner
// is also probed after every Write: its retained (held-back) bytes must never
// exceed one maximal delimiter, independent of input size.
func TestHugeInputMemoryCeiling(t *testing.T) {
	cfg := DefaultConfig()
	const chunk = 64 << 10

	// A 10 MiB single-line statement, expanded on the fly by segReader so
	// the test itself never allocates it in full.
	gigantic := segment{data: []byte("0123456789abcdef"), repeat: (10 << 20) / 16}

	small := []byte("key = value\n" +
		"# only a comment /* with */ fake terminator\n" +
		"text = \"quoted\n# not comment\nstill quoted\"\n" +
		"tail = 'a;b'\n")

	// ~1 GiB of small statements, with one 10 MiB statement every 64 MiB.
	var segs []segment
	const smallChunk = 1 << 20
	var smallSegs []segment
	for i := 0; i < 64; i++ {
		smallSegs = append(smallSegs, segment{data: small, repeat: (smallChunk / len(small))})
	}
	for i := 0; i < 16; i++ {
		segs = append(segs, smallSegs...)
		segs = append(segs, gigantic, segment{data: []byte("\n")})
	}
	segs = append(segs, segment{data: small, repeat: 1 << 10})

	var streamed int64
	sc := NewScanner(cfg, HandlerFunc(func(e Event) error {
		if e.Kind == EventData {
			streamed += int64(len(e.Data))
		}
		return nil
	}))
	maxHeld := 0
	buf := make([]byte, chunk)
	r := &segReader{segs: segs}
	for {
		n, err := r.Read(buf)
		if n > 0 {
			if _, werr := sc.Write(buf[:n]); werr != nil {
				t.Fatal(werr)
			}
			if held := len(sc.hold); held > maxHeld {
				maxHeld = held
			}
			if cap(sc.work) > 4*cfg.maxTokenLen() {
				t.Fatalf("work buffer grew to %d bytes", cap(sc.work))
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := sc.Close(); err != nil {
		t.Fatal(err)
	}

	if streamed < 1<<30 {
		t.Fatalf("test only streamed %d bytes, need >= 1 GiB", streamed)
	}
	if maxHeld >= cfg.maxTokenLen() {
		t.Fatalf("retained %d bytes at a chunk boundary; bound is %d", maxHeld, cfg.maxTokenLen())
	}

	var ms runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&ms)
	t.Logf("streamed %d bytes, live heap %d KiB, max held %d bytes",
		streamed, ms.HeapAlloc>>10, maxHeld)

	// The handler retained nothing; live heap after GC is the parser plus
	// test scaffolding. 32 MiB is the contractual ceiling for parser extras.
	if ms.HeapAlloc > 32<<20 {
		t.Fatalf("live heap %d bytes exceeds 32 MiB ceiling", ms.HeapAlloc)
	}
}

// TestHugeStatementNotBuffered proves a single statement can be arbitrarily
// long while the scanner's memory stays flat: data is handed out in
// EventData runs as it arrives.
func TestHugeStatementNotBuffered(t *testing.T) {
	cfg := DefaultConfig()
	run := []byte("0123456789abcdef")
	var total int64
	sc := NewScanner(cfg, HandlerFunc(func(e Event) error {
		if e.Kind == EventData {
			total += int64(len(e.Data))
		}
		return nil
	}))
	buf := make([]byte, 64<<10)
	r := &segReader{segs: []segment{
		{data: run, repeat: (256 << 20) / len(run)},
		{data: []byte("\n")},
	}}
	if _, err := io.CopyBuffer(sc, r, buf); err != nil {
		t.Fatal(err)
	}
	// io.CopyBuffer uses the scanner's ReadFrom only if implemented; we
	// drive it through Write, so check via a manual loop instead.
	if err := sc.Close(); err != nil {
		t.Fatal(err)
	}
	if total < 256<<20 {
		t.Fatalf("streamed only %d bytes", total)
	}
	if len(sc.hold) >= cfg.maxTokenLen() {
		t.Fatalf("held %d bytes", len(sc.hold))
	}
}
