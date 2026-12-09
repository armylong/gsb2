package docstore

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
)

// Frame types on disk. A committed transaction is one or more mutation frames
// followed by an exactly matching commit frame. Anything not covered by a
// commit frame is discarded during recovery, which is what makes a crash at
// any phase (data frames, commit, metadata rename) converge correctly.
const (
	framePut       byte = 1 // upsert document (body + retained tags)
	frameDelete    byte = 2 // delete document
	frameTagAdd    byte = 3 // add tag value to a document
	frameTagRemove byte = 4 // remove tag value from a document
	frameCommit    byte = 5 // transaction boundary: seq + frame count + txn id
	frameCheckpoint byte = 6 // compaction baseline marker: seq, then snapshot frames
)

// On-disk frame layout (all integers little-endian):
//
//	[4 bytes payloadLen][4 bytes crc32(payload)][1 byte type][payload ...]
//
// The header is 9 bytes; frameHdrLen constants above are unused legacy.
const frameHeaderSize = 9

var crcTable = crc32.MakeTable(crc32.Castagnoli)

// walWriter serializes frames into an append-only file. The file is opened
// with O_APPEND so a recovered (truncated) log and concurrent external
// appenders cannot interleave inside our single-writer process.
type walWriter struct {
	f   *os.File
	bw  *bufio.Writer
	sync bool
}

func openWALWriter(path string, sync bool) (*walWriter, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &walWriter{f: f, bw: bufio.NewWriterSize(f, 64*1024), sync: sync}, nil
}

func (w *walWriter) writeFrame(typ byte, payload []byte) error {
	hdr := make([]byte, frameHeaderSize)
	binary.LittleEndian.PutUint32(hdr[0:4], uint32(len(payload)))
	binary.LittleEndian.PutUint32(hdr[4:8], crc32.Checksum(payload, crcTable))
	hdr[8] = typ
	if _, err := w.bw.Write(hdr); err != nil {
		return err
	}
	if len(payload) > 0 {
		if _, err := w.bw.Write(payload); err != nil {
			return err
		}
	}
	return nil
}

// flushAndSync flushes buffered frames and fsyncs. Callers must hold the
// commit mutex: durability ordering between transactions matters.
func (w *walWriter) flushAndSync() error {
	if err := w.bw.Flush(); err != nil {
		return err
	}
	if w.sync {
		return w.f.Sync()
	}
	return nil
}

func (w *walWriter) flush() error { return w.bw.Flush() }

func (w *walWriter) close() error {
	if err := w.bw.Flush(); err != nil {
		_ = w.f.Close()
		return err
	}
	return w.f.Close()
}

func (w *walWriter) size() (int64, error) {
	if err := w.bw.Flush(); err != nil {
		return 0, err
	}
	fi, err := w.f.Stat()
	if err != nil {
		return 0, err
	}
	return fi.Size(), nil
}

// frame is one decoded WAL/segment record.
type frame struct {
	typ     byte
	payload []byte
}

var errFrameTooLarge = errors.New("docstore: frame payload length implausible")

// scanFrames reads framed records from r. A torn/corrupt tail (truncated
// header, bad CRC, short payload) terminates the scan cleanly at that point:
// the bytes beyond the last valid frame are garbage from a crash and must be
// truncated before the log is reused.
func scanFrames(r io.Reader, visit func(frame) error) (int64, error) {
	br, ok := r.(*bufio.Reader)
	if !ok {
		br = bufio.NewReaderSize(r, 64*1024)
	}
	var consumed int64
	hdr := make([]byte, frameHeaderSize)
	for {
		n, err := io.ReadFull(br, hdr)
		consumed += int64(n)
		if err == io.EOF || err == io.ErrUnexpectedEOF {
			return consumed - int64(n), nil // clean end-of-log / torn header
		}
		if err != nil {
			return consumed - int64(n), err
		}
		plen := binary.LittleEndian.Uint32(hdr[0:4])
		crc := binary.LittleEndian.Uint32(hdr[4:8])
		typ := hdr[8]
		if plen > 64*1024*1024 {
			// Implausible frame: the log from this offset on is untrusted.
			// Treat it as the end of valid data rather than a hard error, so
			// recovery truncates and reuses the file.
			return consumed - frameHeaderSize, nil
		}
		payload := make([]byte, plen)
		pn, perr := io.ReadFull(br, payload)
		consumed += int64(pn)
		if perr == io.ErrUnexpectedEOF || perr == io.EOF {
			return consumed - int64(pn), nil // torn payload
		}
		if perr != nil {
			return consumed - int64(pn), perr
		}
		if crc32.Checksum(payload, crcTable) != crc {
			// Corrupt frame: everything from here on is untrusted.
			return consumed - frameHeaderSize - int64(plen), nil
		}
		if err := visit(frame{typ: typ, payload: payload}); err != nil {
			return consumed, err
		}
	}
}

// ---------------------------------------------------------------------------
// Payload codecs
// ---------------------------------------------------------------------------

func appendUvarint(b []byte, x uint64) []byte {
	var buf [binary.MaxVarintLen64]byte
	n := binary.PutUvarint(buf[:], x)
	return append(b, buf[:n]...)
}

func appendString(b []byte, s string) []byte {
	b = appendUvarint(b, uint64(len(s)))
	return append(b, s...)
}

func appendBytes(b, v []byte) []byte {
	b = appendUvarint(b, uint64(len(v)))
	return append(b, v...)
}

// uReader is a cursor over an encoded payload.
type uReader struct {
	b   []byte
	pos int
}

func (r *uReader) u64() (uint64, error) {
	v, n := binary.Uvarint(r.b[r.pos:])
	if n <= 0 {
		return 0, io.ErrUnexpectedEOF
	}
	r.pos += n
	return v, nil
}

func (r *uReader) str() (string, error) {
	v, err := r.bytes()
	return string(v), err
}

func (r *uReader) bytes() ([]byte, error) {
	n, err := r.u64()
	if err != nil {
		return nil, err
	}
	if r.pos+int(n) > len(r.b) {
		return nil, io.ErrUnexpectedEOF
	}
	v := r.b[r.pos : r.pos+int(n)]
	r.pos += int(n)
	return v, nil
}

// encodePut: key, body, tags (uvarint count then length-prefixed strings).
func encodePut(key string, body []byte, tags []string) []byte {
	b := appendString(nil, key)
	b = appendBytes(b, body)
	b = appendUvarint(b, uint64(len(tags)))
	for _, t := range tags {
		b = appendString(b, t)
	}
	return b
}

func decodePut(p []byte) (key string, body []byte, tags []string, err error) {
	r := uReader{b: p}
	if key, err = r.str(); err != nil {
		return
	}
	if body, err = r.bytes(); err != nil {
		return
	}
	n, err := r.u64()
	if err != nil {
		return "", nil, nil, err
	}
	tags = make([]string, n)
	for i := range tags {
		if tags[i], err = r.str(); err != nil {
			return
		}
	}
	return key, body, tags, nil
}

func encodeKey(key string) []byte { return appendString(nil, key) }

func decodeKey(p []byte) (string, error) {
	r := uReader{b: p}
	return r.str()
}

func encodeTag(key, tag string) []byte {
	b := appendString(nil, key)
	return appendString(b, tag)
}

func decodeTag(p []byte) (key, tag string, err error) {
	r := uReader{b: p}
	if key, err = r.str(); err != nil {
		return
	}
	tag, err = r.str()
	return
}

// encodeCommit: txn id, seq, frame count.
func encodeCommit(txid uint64, seq uint64, frames uint32) []byte {
	b := appendUvarint(nil, txid)
	b = appendUvarint(b, seq)
	var lb [4]byte
	binary.LittleEndian.PutUint32(lb[:], frames)
	return append(b, lb[:]...)
}

func decodeCommit(p []byte) (txid, seq uint64, frames uint32, err error) {
	r := uReader{b: p}
	if txid, err = r.u64(); err != nil {
		return
	}
	if seq, err = r.u64(); err != nil {
		return
	}
	if r.pos+4 > len(p) {
		err = io.ErrUnexpectedEOF
		return
	}
	frames = binary.LittleEndian.Uint32(p[r.pos:])
	return
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

const manifestName = "MANIFEST"
const manifestTmpName = "MANIFEST.tmp"

// manifest is the single metadata root. Its ordered files list defines replay
// order; the active WAL is always last. Writing it is tmp-write + fsync +
// rename + fsync(dir), so it is either the old or the new version, never half
// of either.
type manifest struct {
	Files     []string // replay order; last entry is the active appendable WAL
	ActiveSeq uint64   // last committed transaction sequence
	NextID    uint64   // next file id to allocate
}

func (m *manifest) encode() []byte {
	b := []byte("DOCSTORE-MANIFEST-1\n")
	b = appendUvarint(b, m.ActiveSeq)
	b = appendUvarint(b, m.NextID)
	b = appendUvarint(b, uint64(len(m.Files)))
	for _, f := range m.Files {
		b = appendString(b, f)
	}
	return b
}

func decodeManifest(p []byte) (*manifest, error) {
	const magic = "DOCSTORE-MANIFEST-1\n"
	if len(p) < len(magic) || string(p[:len(magic)]) != magic {
		return nil, errors.New("docstore: bad manifest magic")
	}
	r := uReader{b: p, pos: len(magic)}
	m := &manifest{}
	var err error
	if m.ActiveSeq, err = r.u64(); err != nil {
		return nil, err
	}
	if m.NextID, err = r.u64(); err != nil {
		return nil, err
	}
	n, err := r.u64()
	if err != nil {
		return nil, err
	}
	m.Files = make([]string, 0, n)
	for i := uint64(0); i < n; i++ {
		s, err := r.str()
		if err != nil {
			return nil, err
		}
		m.Files = append(m.Files, s)
	}
	return m, nil
}

// writeManifest atomically replaces the manifest in dir.
func writeManifest(dir string, m *manifest) error {
	tmp := filepath.Join(dir, manifestTmpName)
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	data := m.encode()
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(dir, manifestName)); err != nil {
		return err
	}
	return syncDir(dir)
}

func readManifest(dir string) (*manifest, error) {
	data, err := os.ReadFile(filepath.Join(dir, manifestName))
	if err != nil {
		return nil, err
	}
	return decodeManifest(data)
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return fmt.Errorf("docstore: open dir for sync: %w", err)
	}
	defer d.Close()
	return d.Sync()
}
