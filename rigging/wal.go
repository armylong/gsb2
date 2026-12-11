package rigging

import (
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// WAL record payload layout:
//
//	[u8 op][u64 seq][u16 reqLen][reqID][receipt bytes]
//
// Each record on disk: [u32 crc32(payload)][u32 payloadLen][payload].
// The CRC covers the payload only; a torn tail (short read, bad length or
// bad CRC) ends replay and is truncated away.

const (
	opApply  uint8 = 1
	opCancel uint8 = 2
)

type walRecord struct {
	op      uint8
	seq     uint64
	reqID   string
	receipt *Receipt
}

type walWriter struct {
	f   *os.File
	buf []byte // scratch to avoid per-record allocations
}

func walPath(dir string, gen int) string {
	return filepath.Join(dir, fmt.Sprintf("wal-%06d.log", gen))
}

func openWALForAppend(path string) (*walWriter, error) {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &walWriter{f: f}, nil
}

func (w *walWriter) append(op uint8, seq uint64, r *Receipt) error {
	payload := w.buf[:0]
	payload = appendU8(payload, op)
	payload = appendU64(payload, seq)
	payload = appendStr(payload, r.ReqID)
	payload = append(payload, encodeReceipt(r)...)
	rec := make([]byte, 0, 8+len(payload))
	rec = binary.BigEndian.AppendUint32(rec, crc32.ChecksumIEEE(payload))
	rec = binary.BigEndian.AppendUint32(rec, uint32(len(payload)))
	rec = append(rec, payload...)
	if _, err := w.f.Write(rec); err != nil {
		return err
	}
	w.buf = payload[:0]
	return nil
}

func (w *walWriter) sync() error { return w.f.Sync() }
func (w *walWriter) close() error {
	_ = w.f.Sync()
	return w.f.Close()
}

// listWALGenerations returns the sorted generation numbers of all WAL files
// in dir.
func listWALGenerations(dir string) ([]int, error) {
	ents, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	var gens []int
	for _, e := range ents {
		name := e.Name()
		if !strings.HasPrefix(name, "wal-") || !strings.HasSuffix(name, ".log") {
			continue
		}
		n, err := strconv.Atoi(strings.TrimSuffix(strings.TrimPrefix(name, "wal-"), ".log"))
		if err != nil {
			continue
		}
		gens = append(gens, n)
	}
	sort.Ints(gens)
	return gens, nil
}

// replayWAL reads records from the WAL file, stopping (and truncating the
// file) at the first torn or corrupt tail. fn is called for every intact
// record in file order.
func replayWAL(path string, fn func(walRecord) error) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()

	var hdr [8]byte
	var validEnd int64
	for {
		if _, err := io.ReadFull(f, hdr[:]); err != nil {
			break // clean EOF or torn header
		}
		crc := binary.BigEndian.Uint32(hdr[0:])
		n := binary.BigEndian.Uint32(hdr[4:])
		if n == 0 || n > 64<<20 {
			break // implausible length: treat as torn tail
		}
		payload := make([]byte, n)
		if _, err := io.ReadFull(f, payload); err != nil {
			break
		}
		if crc32.ChecksumIEEE(payload) != crc {
			break
		}
		d := &decoder{buf: payload}
		rec := walRecord{op: d.u8(), seq: d.u64()}
		reqID := d.str()
		rest := payload[d.off:]
		if d.err != nil {
			break
		}
		r, err := decodeReceipt(reqID, rec.seq, rest)
		if err != nil {
			break
		}
		rec.reqID = reqID
		rec.receipt = r
		if rec.op != opApply && rec.op != opCancel {
			break
		}
		if err := fn(rec); err != nil {
			return err
		}
		validEnd, _ = f.Seek(0, io.SeekCurrent)
	}
	// Truncate anything past the last intact record so future appends never
	// build on a torn tail.
	size, err := f.Stat()
	if err != nil {
		return err
	}
	if size.Size() != validEnd {
		if err := f.Truncate(validEnd); err != nil {
			return err
		}
		if err := f.Sync(); err != nil {
			return err
		}
	}
	return nil
}
