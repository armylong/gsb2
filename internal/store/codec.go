package store

import (
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
)

// WAL frame layout (all integers big-endian):
//
//	offset  size  field
//	0       4     magic "TRNW"
//	4       1     frame version (1)
//	5       4     payload length N
//	9       4     CRC32-IEEE of payload
//	13      N     encoded Record payload
//
// A frame is the atomic unit of the WAL. A crash that leaves a partial frame
// at the tail is detected by the length/CRC checks and truncated during
// recovery; every fully written frame before it is replayed.
const (
	walMagic    = "TRNW"
	walFrameVer = byte(1)
	// walHeaderSize is magic(4) + version(1) + payloadLen(4) + crc(4).
	walHeaderSize = 13
	maxPayload    = 64 << 20
)

var (
	// ErrCorruptWAL is returned when a WAL segment contains an invalid frame
	// outside the repairable tail.
	ErrCorruptWAL = errors.New("store: corrupt WAL frame")
)

// ---- deterministic byte encoders ----

func appendU16(b []byte, v uint16) []byte {
	var buf [2]byte
	binary.BigEndian.PutUint16(buf[:], v)
	return append(b, buf[:]...)
}

func appendU32(b []byte, v uint32) []byte {
	var buf [4]byte
	binary.BigEndian.PutUint32(buf[:], v)
	return append(b, buf[:]...)
}

func appendU64(b []byte, v uint64) []byte {
	var buf [8]byte
	binary.BigEndian.PutUint64(buf[:], v)
	return append(b, buf[:]...)
}

func appendI64(b []byte, v int64) []byte { return appendU64(b, uint64(v)) }

func appendString(b []byte, s string) []byte {
	b = appendU32(b, uint32(len(s)))
	return append(b, s...)
}

// appendVarint encodes a signed int64 as zigzag varint (compact for small
// quantities used in request fingerprints).
func appendVarint(b []byte, v int64) []byte {
	u := uint64(v<<1) ^ uint64(v>>63)
	for u >= 0x80 {
		b = append(b, byte(u)|0x80)
		u >>= 7
	}
	return append(b, byte(u))
}

type decoder struct {
	b   []byte
	off int
}

func (d *decoder) u8() (byte, error) {
	if d.off+1 > len(d.b) {
		return 0, ioEOF()
	}
	v := d.b[d.off]
	d.off++
	return v, nil
}

func (d *decoder) u16() (uint16, error) {
	if d.off+2 > len(d.b) {
		return 0, ioEOF()
	}
	v := binary.BigEndian.Uint16(d.b[d.off:])
	d.off += 2
	return v, nil
}

func (d *decoder) u32() (uint32, error) {
	if d.off+4 > len(d.b) {
		return 0, ioEOF()
	}
	v := binary.BigEndian.Uint32(d.b[d.off:])
	d.off += 4
	return v, nil
}

func (d *decoder) u64() (uint64, error) {
	if d.off+8 > len(d.b) {
		return 0, ioEOF()
	}
	v := binary.BigEndian.Uint64(d.b[d.off:])
	d.off += 8
	return v, nil
}

func (d *decoder) i64() (int64, error) {
	v, err := d.u64()
	return int64(v), err
}

func (d *decoder) str() (string, error) {
	n, err := d.u32()
	if err != nil {
		return "", err
	}
	if uint64(d.off)+uint64(n) > uint64(len(d.b)) {
		return "", ioEOF()
	}
	s := string(d.b[d.off : d.off+int(n)])
	d.off += int(n)
	return s, nil
}

func ioEOF() error { return fmt.Errorf("%w: short read", ErrCorruptWAL) }

// ---- Record payload ----

func encodeRecord(r *Record) []byte {
	b := make([]byte, 0, 128+len(r.BizID)+len(r.RefBizID)+8*len(r.Ops))
	b = appendU64(b, r.Seq)
	b = append(b, byte(r.Kind))
	b = appendString(b, r.BizID)
	b = appendString(b, r.RefBizID)
	b = appendI64(b, r.CreatedAt.UnixNano())
	b = appendU32(b, uint32(len(r.Ops)))
	for _, op := range r.Ops {
		b = appendString(b, op.Loc)
		b = appendI64(b, op.Delta)
	}
	return b
}

func decodeRecord(p []byte) (*Record, error) {
	d := &decoder{b: p}
	seq, err := d.u64()
	if err != nil {
		return nil, err
	}
	k, err := d.u8()
	if err != nil {
		return nil, err
	}
	biz, err := d.str()
	if err != nil {
		return nil, err
	}
	ref, err := d.str()
	if err != nil {
		return nil, err
	}
	created, err := d.i64()
	if err != nil {
		return nil, err
	}
	nops, err := d.u32()
	if err != nil {
		return nil, err
	}
	if nops > 1_000_000 {
		return nil, fmt.Errorf("%w: implausible op count %d", ErrCorruptWAL, nops)
	}
	ops := make([]Op, 0, nops)
	for i := uint32(0); i < nops; i++ {
		loc, err := d.str()
		if err != nil {
			return nil, err
		}
		delta, err := d.i64()
		if err != nil {
			return nil, err
		}
		ops = append(ops, Op{Loc: loc, Delta: delta})
	}
	if d.off != len(p) {
		return nil, fmt.Errorf("%w: %d trailing bytes in record payload", ErrCorruptWAL, len(p)-d.off)
	}
	return &Record{
		Seq:       seq,
		Kind:      Kind(k),
		BizID:     biz,
		RefBizID:  ref,
		CreatedAt: timeFromUnixNano(created),
		Ops:       ops,
	}, nil
}

// encodeFrame wraps an encoded record payload in a CRC-protected WAL frame.
func encodeFrame(payload []byte) []byte {
	frame := make([]byte, 0, walHeaderSize+len(payload))
	frame = append(frame, walMagic...)
	frame = append(frame, walFrameVer)
	frame = appendU32(frame, uint32(len(payload)))
	frame = appendU32(frame, crc32.ChecksumIEEE(payload))
	frame = append(frame, payload...)
	return frame
}

// ---- Checkpoint ----
//
// Checkpoint file layout:
//
//	magic "TRSTCKPT1" (9 bytes), version u8, seq u64, horizon u64,
//	numLocs u32, then per location (sorted by id):
//	  locLen u32, loc bytes, numVersions u32,
//	  per version: seq u64, balance i64
//	trailer: CRC32-IEEE over all preceding bytes (u32).

const checkpointMagic = "TRSTCKPT1"
const checkpointVer = byte(1)

// CheckpointLoc is one location's retained version chain.
type CheckpointLoc struct {
	ID       string
	Versions []Version
}

// CheckpointData is the decoded checkpoint payload. Txns is the complete
// committed business index up to Seq (full records, including operation
// deltas), which lets a reopened store answer GetTxn and resolve reversal
// references even after the covering WAL segments have been reclaimed.
type CheckpointData struct {
	Seq     uint64
	Horizon uint64
	Locs    []CheckpointLoc
	Txns    []*Record
}

func encodeCheckpoint(cp *CheckpointData) []byte {
	b := make([]byte, 0, 4096)
	b = append(b, checkpointMagic...)
	b = append(b, checkpointVer)
	b = appendU64(b, cp.Seq)
	b = appendU64(b, cp.Horizon)
	b = appendU32(b, uint32(len(cp.Locs)))
	for _, loc := range cp.Locs {
		b = appendString(b, loc.ID)
		b = appendU32(b, uint32(len(loc.Versions)))
		for _, v := range loc.Versions {
			b = appendU64(b, v.Seq)
			b = appendI64(b, v.Bal)
		}
	}
	// Complete committed transaction index (length-prefixed records).
	b = appendU32(b, uint32(len(cp.Txns)))
	for _, rec := range cp.Txns {
		rb := encodeRecord(rec)
		b = appendU32(b, uint32(len(rb)))
		b = append(b, rb...)
	}
	crc := crc32.ChecksumIEEE(b)
	b = appendU32(b, crc)
	return b
}

func decodeCheckpoint(raw []byte) (*CheckpointData, error) {
	if len(raw) < len(checkpointMagic)+1+8+8+4+4 {
		return nil, ErrCorruptWAL
	}
	if string(raw[:len(checkpointMagic)]) != checkpointMagic {
		return nil, fmt.Errorf("%w: bad checkpoint magic", ErrCorruptWAL)
	}
	if raw[len(checkpointMagic)] != checkpointVer {
		return nil, fmt.Errorf("%w: unsupported checkpoint version", ErrCorruptWAL)
	}
	payloadEnd := len(raw) - 4
	wantCRC := binary.BigEndian.Uint32(raw[payloadEnd:])
	if crc32.ChecksumIEEE(raw[:payloadEnd]) != wantCRC {
		return nil, fmt.Errorf("%w: checkpoint crc mismatch", ErrCorruptWAL)
	}
	d := &decoder{b: raw[:payloadEnd], off: len(checkpointMagic) + 1}
	seq, err := d.u64()
	if err != nil {
		return nil, err
	}
	horizon, err := d.u64()
	if err != nil {
		return nil, err
	}
	nlocs, err := d.u32()
	if err != nil {
		return nil, err
	}
	if nlocs > 1_000_000 {
		return nil, fmt.Errorf("%w: implausible location count", ErrCorruptWAL)
	}
	cp := &CheckpointData{Seq: seq, Horizon: horizon, Locs: make([]CheckpointLoc, 0, nlocs)}
	for i := uint32(0); i < nlocs; i++ {
		id, err := d.str()
		if err != nil {
			return nil, err
		}
		nv, err := d.u32()
		if err != nil {
			return nil, err
		}
		if nv > 100_000_000 {
			return nil, fmt.Errorf("%w: implausible version count", ErrCorruptWAL)
		}
		vs := make([]Version, 0, nv)
		for j := uint32(0); j < nv; j++ {
			s, err := d.u64()
			if err != nil {
				return nil, err
			}
			bal, err := d.i64()
			if err != nil {
				return nil, err
			}
			vs = append(vs, Version{Seq: s, Bal: bal})
		}
		cp.Locs = append(cp.Locs, CheckpointLoc{ID: id, Versions: vs})
	}
	ntx, err := d.u32()
	if err != nil {
		return nil, err
	}
	if ntx > 10_000_000 {
		return nil, fmt.Errorf("%w: implausible transaction count", ErrCorruptWAL)
	}
	cp.Txns = make([]*Record, 0, ntx)
	for i := uint32(0); i < ntx; i++ {
		ln, err := d.u32()
		if err != nil {
			return nil, err
		}
		if uint64(d.off)+uint64(ln) > uint64(len(d.b)) {
			return nil, ioEOF()
		}
		rec, err := decodeRecord(d.b[d.off : d.off+int(ln)])
		if err != nil {
			return nil, err
		}
		d.off += int(ln)
		cp.Txns = append(cp.Txns, rec)
	}
	if d.off != len(d.b) {
		return nil, fmt.Errorf("%w: %d trailing checkpoint bytes", ErrCorruptWAL, len(d.b)-d.off)
	}
	return cp, nil
}
