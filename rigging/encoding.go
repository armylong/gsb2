package rigging

import (
	"encoding/binary"
	"fmt"
)

// Binary encoding helpers. All integers are big-endian so segment files are
// naturally ordered when compared bytewise where it matters (keys are plain
// strings; seq is only compared within one key).

func appendU8(b []byte, v uint8) []byte   { return append(b, v) }
func appendU16(b []byte, v uint16) []byte { return binary.BigEndian.AppendUint16(b, v) }
func appendU32(b []byte, v uint32) []byte { return binary.BigEndian.AppendUint32(b, v) }
func appendU64(b []byte, v uint64) []byte { return binary.BigEndian.AppendUint64(b, v) }

func appendStr(b []byte, s string) []byte {
	b = appendU16(b, uint16(len(s)))
	return append(b, s...)
}

type decoder struct {
	buf []byte
	off int
	err error
}

func (d *decoder) u8() uint8 {
	if d.err != nil {
		return 0
	}
	if d.off+1 > len(d.buf) {
		d.err = errCorrupt
		return 0
	}
	v := d.buf[d.off]
	d.off++
	return v
}

func (d *decoder) u16() uint16 {
	if d.err != nil {
		return 0
	}
	if d.off+2 > len(d.buf) {
		d.err = errCorrupt
		return 0
	}
	v := binary.BigEndian.Uint16(d.buf[d.off:])
	d.off += 2
	return v
}

func (d *decoder) u32() uint32 {
	if d.err != nil {
		return 0
	}
	if d.off+4 > len(d.buf) {
		d.err = errCorrupt
		return 0
	}
	v := binary.BigEndian.Uint32(d.buf[d.off:])
	d.off += 4
	return v
}

func (d *decoder) u64() uint64 {
	if d.err != nil {
		return 0
	}
	if d.off+8 > len(d.buf) {
		d.err = errCorrupt
		return 0
	}
	v := binary.BigEndian.Uint64(d.buf[d.off:])
	d.off += 8
	return v
}

func (d *decoder) str() string {
	n := int(d.u16())
	if d.err != nil {
		return ""
	}
	if d.off+n > len(d.buf) {
		d.err = errCorrupt
		return ""
	}
	s := string(d.buf[d.off : d.off+n])
	d.off += n
	return s
}

var errCorrupt = fmt.Errorf("rigging: corrupt record")

// encodeReceipt serializes a receipt without its ReqID (the id is the key in
// the receipt index; WAL records carry it separately).
func encodeReceipt(r *Receipt) []byte {
	b := make([]byte, 0, 64)
	b = appendU8(b, uint8(r.Status))
	b = appendU64(b, r.CancelSeq)
	b = appendStr(b, r.Reason)
	b = appendU32(b, uint32(len(r.Positions)))
	for _, p := range r.Positions {
		b = appendStr(b, p.Zone)
		b = appendStr(b, p.Point)
		b = appendU64(b, uint64(p.Start))
		b = appendU64(b, uint64(p.End))
	}
	return b
}

func decodeReceipt(reqID string, seq uint64, buf []byte) (*Receipt, error) {
	d := &decoder{buf: buf}
	r := &Receipt{ReqID: reqID, Seq: seq}
	r.Status = Status(d.u8())
	r.CancelSeq = d.u64()
	r.Reason = d.str()
	n := d.u32()
	if d.err == nil && n > 1<<20 {
		d.err = errCorrupt
	}
	for i := uint32(0); i < n && d.err == nil; i++ {
		p := Position{
			Zone:  d.str(),
			Point: d.str(),
			Start: int64(d.u64()),
			End:   int64(d.u64()),
		}
		r.Positions = append(r.Positions, p)
	}
	if d.err != nil {
		return nil, d.err
	}
	return r, nil
}
