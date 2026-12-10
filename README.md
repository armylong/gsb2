# muxstream

A self-contained, binary-safe multiplexed-stream framing engine in Go, with a
complete RFC 7541 (HPACK) header-compression implementation, per-stream and
connection-level flow control, and a full stream state machine.

The engine is exercised entirely in memory: two endpoints (`Conn`) are wired
back to back over bounded byte pipes and speak the real wire format to each
other. Every inbound frame — including frames the peer sent honestly — is
validated by the receiver's state machine exactly as a hostile peer's would be.

## Guarantees

* **Lossless, ordered multiplexing.** Many logical streams carry large payloads
  concurrently, in both directions; each stream's bytes arrive in order and
  byte-exact. Payloads are split across DATA frames by both the peer's maximum
  frame size and the available flow-control credit.
* **Header compression with synchronised state.** `internal/hpack` implements
  the full HPACK codec: static table, bounded dynamic table, variable-length
  integers, strict static Huffman coding, and all four representation forms.
  Both endpoints' dynamic tables evolve in lockstep; every encoded block is
  decoded by a fresh decoder pinned to the same limits.
* **Hard, enforced bounds.** Frame length, header-block bytes, decoded header
  list bytes, field count, per-string length, per-stream cumulative header
  bytes, concurrent active streams, dynamic-table size, per-stream and
  connection receive windows, CONTINUATION count, and no-progress frame streaks
  are all bounded. Nothing a peer sends can grow memory beyond these limits.
* **No panics, no leaks, no races.** All peer input is data, never control flow.
  Malformed input becomes a typed `*ProtocolError` with a protocol error code.
  Every connection runs exactly one reader and one writer goroutine, both of
  which exit on close.

## Layout

```
internal/hpack/   RFC 7541 codec (static/Huffman tables, decoder, encoder)
protocol/         frame wire format, state machine, flow control, concurrency
```

### `internal/hpack`

| File | Contents |
| --- | --- |
| `tables.go` | Static table and Huffman code/length tables (generated from RFC text) |
| `primitives.go` | Integer and string primitives with explicit overflow limits |
| `huffman.go` | Strict Huffman encode/decode (EOS, padding > 7 bits, invalid prefixes rejected) |
| `table.go` | Ring-buffer dynamic table; capacity bounded by max table size |
| `decoder.go` | Full decoder: index space, all representations, size updates |
| `encoder.go` | Encoder: index lookup, incremental/without/never-indexed, Huffman |

### `protocol`

| File | Contents |
| --- | --- |
| `frame.go` | Nine-octet frame header, builder, SETTINGS/PING/RST/GOAWAY/WINDOW_UPDATE parsing |
| `errors.go` | `Code` error codes, `*ProtocolError`, application sentinels |
| `config.go` | Every bound, with defensive normalisation |
| `session.go` | Per-endpoint state machine core (no I/O, no goroutines) |
| `handlers.go` | Frame handling, flow control, header reassembly, outbound split |
| `conn.go` | Concurrent wrapper: reader/writer goroutines, `OpenStream`/`Accept` |
| `stream.go` | `Stream` API: `Read`, `WriteData`, `SendHeaders`, `Reset` |
| `queue.go` | Bounded FIFO queue with independent control-lane capacity |
| `transport.go` | Bounded in-memory pipes with backpressure |
| `harness.go` | `Script` synchronous driver for tests and fuzzing |

## Design notes

* **Frames are never reordered in the queue.** HEADERS and CONTINUATION frames
  are enqueued as one atomic batch; a priority lane would let a control frame
  split a header block, which RFC 7540 forbids.
* **HPACK encoding and the enqueue of its frames share one lock** (`encMu`),
  because the encoder's dynamic table is order-sensitive: the order blocks are
  encoded must equal the order the peer decodes them.
* **Header blocks are always decoded**, even for streams that will be refused
  or are over budget. HPACK state is connection-wide; skipping a block would
  desynchronise the decoder from the peer's encoder.
* **Stream IO is never gated on connection-wide locks.** A stream blocked on
  flow-control credit cannot stall unrelated streams; `Stream` methods use a
  per-stream send lock for frame ordering.
* **Stream slots are reclaimed at close**, not on a timer. Late DATA on a
  locally or peer-closed stream is classified from monotonic ID counters, so
  classification needs no unbounded history.
* **Flow-control credit is owed, not latched.** Reads only increment an owed
  counter; the writer goroutine drains it into WINDOW_UPDATE frames between
  other frames (never inside a HEADERS/CONTINUATION sequence). Emitting
  immediately from the reader would risk dropping credit when the control
  queue is full; a latched "flush me" flag would make the writer spin on the
  session lock. Owning the credit lets the writer block in its queue and drain
  debt on every wakeup, so neither deadlock can occur.
* **Connection-window accounting precedes stream classification.** Every DATA
  frame is charged against the connection receive window before the engine
  decides whether the stream accepts it; discarded frames (closed, refused,
  over-window) return all their octets immediately. A stream that closes with
  unread data hands its uncredited octets to the connection credit exactly
  once, so no open/close loop can ratchet the connection window down.

## Running the tests

```sh
go test ./...             # unit, concurrency, attack, fuzz, memory
go test -race ./...       # required: zero data races
go test -short ./...      # fewer fuzz rounds
```

The suite includes:

* RFC 7541 Appendix C vectors (integers, Huffman encoding, request and
  response header sequences) and exact dynamic-table state checks.
* Concurrent bidirectional large transfers over ~dozens of streams.
* Dozens of hand-built protocol attack samples (bad frame shapes, index attacks,
  header-block reassembly attacks, window over/underflow, stream reuse, SETTINGS
  extremes, no-progress loops).
* Thousands of rounds of random byte mutation and arbitrary slicing fed to
  fresh sessions, plus a real `Conn` reading mutated bytes through an
  adversarial `io.Reader`.
* Memory-bound, decoder-table-bound, and goroutine-leak tests.
