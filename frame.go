package lsm

import (
	"encoding/binary"
	"errors"
	"hash/crc32"
	"io"
	"os"
)

// Frame layout (big endian):
//
//	[u32 payloadLen][u32 crc32IEEE(payload)][payload]
//
// A torn write only ever leaves a partial frame at the tail; a CRC mismatch
// marks the first unreadable frame and scanning stops there.

const maxFramePayload = 64 << 20

var (
	// ErrTornFrame is returned by frame readers when the tail is truncated.
	ErrTornFrame = errors.New("lsm: truncated frame")
	// ErrBadCRC means a frame's checksum does not match.
	ErrBadCRC = errors.New("lsm: frame checksum mismatch")
)

func encodeFrame(payload []byte) []byte {
	out := make([]byte, 8+len(payload))
	binary.BigEndian.PutUint32(out[0:4], uint32(len(payload)))
	binary.BigEndian.PutUint32(out[4:8], crc32.ChecksumIEEE(payload))
	copy(out[8:], payload)
	return out
}

func appendFrame(w io.Writer, payload []byte) error {
	_, err := w.Write(encodeFrame(payload))
	return err
}

// frameScanResult describes a sequential frame scan.
type frameScanResult struct {
	ValidEnd  int64 // offset just past the last intact frame
	BadOffset int64 // offset where scanning stopped (-1 if clean)
	Torn      bool  // stop caused by a partial frame
	Corrupt   bool  // stop caused by length sanity or CRC failure
}

// scanFrames reads all frames from r (which must start at offset 0 of the
// file). fn is called for every intact payload, in order.
func scanFrames(r io.ReaderAt, size int64, fn func(payload []byte) error) (*frameScanResult, error) {
	res := &frameScanResult{ValidEnd: 0, BadOffset: -1}
	var off int64
	hdr := make([]byte, 8)
	for off < size {
		frameStart := off
		n, err := io.ReadFull(io.NewSectionReader(r, off, 8), hdr)
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				res.Torn = true
				res.BadOffset = frameStart
				return res, nil
			}
			return res, err
		}
		_ = n
		plen := binary.BigEndian.Uint32(hdr[0:4])
		crc := binary.BigEndian.Uint32(hdr[4:8])
		if plen > maxFramePayload {
			res.Corrupt = true
			res.BadOffset = frameStart
			return res, nil
		}
		payload := make([]byte, plen)
		_, err = io.ReadFull(io.NewSectionReader(r, off+8, int64(plen)), payload)
		if err != nil {
			res.Torn = true
			res.BadOffset = frameStart
			return res, nil
		}
		if crc32.ChecksumIEEE(payload) != crc {
			res.Corrupt = true
			res.BadOffset = frameStart
			return res, nil
		}
		if fn != nil {
			if err := fn(payload); err != nil {
				return res, err
			}
		}
		off += 8 + int64(plen)
		res.ValidEnd = off
	}
	return res, nil
}

// syncDir fsyncs a directory so that renames / file creation inside it survive
// a power crash (metadata durability).
func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}
