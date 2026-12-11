package filterreg

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"time"
)

const codecVersion byte = 1

// ---- compact binary writer/reader ---------------------------------------

type binEnc struct{ b []byte }

func (e *binEnc) u8(v uint8) { e.b = append(e.b, v) }
func (e *binEnc) u16(v uint16) {
	var x [2]byte
	binary.BigEndian.PutUint16(x[:], v)
	e.b = append(e.b, x[:]...)
}
func (e *binEnc) u32(v uint32) {
	var x [4]byte
	binary.BigEndian.PutUint32(x[:], v)
	e.b = append(e.b, x[:]...)
}
func (e *binEnc) u64(v uint64) {
	var x [8]byte
	binary.BigEndian.PutUint64(x[:], v)
	e.b = append(e.b, x[:]...)
}
func (e *binEnc) i64(v int64) { e.u64(uint64(v)) }
func (e *binEnc) str(s string) {
	e.u32(uint32(len(s)))
	e.b = append(e.b, s...)
}
func (e *binEnc) t(t time.Time) { e.u64(uint64(t.UnixMilli())) }
func (e *binEnc) strings(ss []string) {
	e.u32(uint32(len(ss)))
	for _, s := range ss {
		e.str(s)
	}
}

type binDec struct {
	b   []byte
	off int
}

func newBinDec(b []byte) *binDec { return &binDec{b: b} }

func (d *binDec) need(n int) error {
	if n < 0 || d.off+n > len(d.b) {
		return ErrCorrupt
	}
	return nil
}
func (d *binDec) u8() (uint8, error) {
	if err := d.need(1); err != nil {
		return 0, err
	}
	v := d.b[d.off]
	d.off++
	return v, nil
}
func (d *binDec) u16() (uint16, error) {
	if err := d.need(2); err != nil {
		return 0, err
	}
	v := binary.BigEndian.Uint16(d.b[d.off:])
	d.off += 2
	return v, nil
}
func (d *binDec) u32() (uint32, error) {
	if err := d.need(4); err != nil {
		return 0, err
	}
	v := binary.BigEndian.Uint32(d.b[d.off:])
	d.off += 4
	return v, nil
}
func (d *binDec) u64() (uint64, error) {
	if err := d.need(8); err != nil {
		return 0, err
	}
	v := binary.BigEndian.Uint64(d.b[d.off:])
	d.off += 8
	return v, nil
}
func (d *binDec) i64() (int64, error) {
	v, err := d.u64()
	return int64(v), err
}
func (d *binDec) str() (string, error) {
	n, err := d.u32()
	if err != nil {
		return "", err
	}
	if err := d.need(int(n)); err != nil {
		return "", err
	}
	s := string(d.b[d.off : d.off+int(n)])
	d.off += int(n)
	return s, nil
}
func (d *binDec) t() (time.Time, error) {
	ms, err := d.u64()
	if err != nil {
		return time.Time{}, err
	}
	return time.UnixMilli(int64(ms)), nil
}
func (d *binDec) strings() ([]string, error) {
	n, err := d.u32()
	if err != nil {
		return nil, err
	}
	out := make([]string, 0, n)
	for i := uint32(0); i < n; i++ {
		s, err := d.str()
		if err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, nil
}

func decodeVersion(b []byte) (*binDec, error) {
	d := newBinDec(b)
	v, err := d.u8()
	if err != nil {
		return nil, fmt.Errorf("%w: short record", ErrCorrupt)
	}
	if v != codecVersion {
		return nil, fmt.Errorf("%w: unsupported record version %d", ErrCorrupt, v)
	}
	return d, nil
}

// ---- key layout ----------------------------------------------------------
//
// Keys are byte-sorted with a one-letter family prefix followed by a NUL
// separator, so prefix scans are unambiguous and component boundaries are
// length or NUL delimited. Identifiers must not contain NUL.

func keyFrameByID(id FrameID) []byte {
	return append([]byte("f\x00"), []byte(id)...)
}

func camTimePrefix(cam CameraID) []byte {
	b := make([]byte, 0, 4+len(cam))
	b = append(b, 'c', 0)
	var x [2]byte
	binary.BigEndian.PutUint16(x[:], uint16(len(cam)))
	b = append(b, x[:]...)
	b = append(b, []byte(cam)...)
	return b
}

func keyCamTime(cam CameraID, timeMS int64, id FrameID) []byte {
	b := camTimePrefix(cam)
	var x [8]byte
	binary.BigEndian.PutUint64(x[:], uint64(timeMS))
	b = append(b, x[:]...)
	b = append(b, []byte(id)...)
	return b
}

// parseCamTimeKey parses a key produced by keyCamTime.
func parseCamTimeKey(k []byte) (CameraID, int64, FrameID, bool) {
	if len(k) < 2+2+8 || k[0] != 'c' || k[1] != 0 {
		return "", 0, "", false
	}
	off := 2
	camLen := int(binary.BigEndian.Uint16(k[off : off+2]))
	off += 2
	if off+camLen+8 > len(k) {
		return "", 0, "", false
	}
	cam := CameraID(k[off : off+camLen])
	off += camLen
	tms := int64(binary.BigEndian.Uint64(k[off : off+8]))
	off += 8
	id := FrameID(k[off:])
	return cam, tms, id, true
}

func assocPrefix(frame FrameID) []byte {
	return append(append([]byte("a\x00"), []byte(frame)...), 0)
}

func keyAssoc(frame FrameID, seq uint64) []byte {
	b := assocPrefix(frame)
	var x [8]byte
	binary.BigEndian.PutUint64(x[:], seq)
	return append(b, x[:]...)
}

// assocBound is the seek target for "latest association of frame at or before
// seq": assocPrefix(frame) + big-endian seq.
func assocBound(frame FrameID, seq uint64) []byte {
	return keyAssoc(frame, seq)
}

func keyCal(id uint64) []byte    { return append([]byte("l\x00"), u64Bytes(id)...) }
func keyBatch(id BatchID) []byte { return append([]byte("b\x00"), []byte(id)...) }
func keyReadingSet(id ReadingSetID) []byte {
	return append([]byte("r\x00"), []byte(id)...)
}
func keyInvalidation(id ReadingSetID) []byte {
	return append([]byte("i\x00"), []byte(id)...)
}
func keyRV(id uint64) []byte        { return append([]byte("v\x00"), u64Bytes(id)...) }
func keyRVRelease(id uint64) []byte { return append([]byte("z\x00"), u64Bytes(id)...) }
func keyReceipt(seq uint64) []byte  { return append([]byte("p\x00"), u64Bytes(seq)...) }

func u64Bytes(v uint64) []byte {
	var x [8]byte
	binary.BigEndian.PutUint64(x[:], v)
	return x[:]
}

// ---- cursor ---------------------------------------------------------------

const cursorMagic = "CUR1"

func encodeCursor(rvID uint64, lastKey []byte) string {
	e := binEnc{}
	e.b = append(e.b, cursorMagic...)
	e.u64(rvID)
	e.u32(uint32(len(lastKey)))
	e.b = append(e.b, lastKey...)
	return base64.RawURLEncoding.EncodeToString(e.b)
}

func decodeCursor(s string) (rvID uint64, lastKey []byte, err error) {
	if s == "" {
		return 0, nil, nil
	}
	raw, err := base64.RawURLEncoding.DecodeString(s)
	if err != nil {
		return 0, nil, fmt.Errorf("cursor: %w", err)
	}
	d := newBinDec(raw)
	magic, err := d.strFixed(4)
	if err != nil || magic != cursorMagic {
		return 0, nil, errors.New("cursor: bad magic")
	}
	rvID, err = d.u64()
	if err != nil {
		return 0, nil, err
	}
	n, err := d.u32()
	if err != nil {
		return 0, nil, err
	}
	if err := d.need(int(n)); err != nil {
		return 0, nil, err
	}
	lastKey = append([]byte(nil), d.b[d.off:d.off+int(n)]...)
	return rvID, lastKey, nil
}

func (d *binDec) strFixed(n int) (string, error) {
	if err := d.need(n); err != nil {
		return "", err
	}
	s := string(d.b[d.off : d.off+n])
	d.off += n
	return s, nil
}

// ---- record codecs --------------------------------------------------------

func encodeFrame(f Frame) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.str(string(f.ID))
	e.str(string(f.Batch))
	e.str(string(f.Camera))
	e.u32(f.Seq)
	e.u8(uint8(f.Kind))
	e.i64(f.Time)
	e.str(f.Path)
	e.i64(f.Size)
	e.str(f.SHA256)
	e.u64(f.CalID)
	e.str(f.Note)
	return e.b
}

func decodeFrame(b []byte) (Frame, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return Frame{}, err
	}
	var f Frame
	s, err := d.str()
	if err != nil {
		return f, err
	}
	f.ID = FrameID(s)
	if s, err = d.str(); err != nil {
		return f, err
	}
	f.Batch = BatchID(s)
	if s, err = d.str(); err != nil {
		return f, err
	}
	f.Camera = CameraID(s)
	if f.Seq, err = d.u32(); err != nil {
		return f, err
	}
	k, err := d.u8()
	if err != nil {
		return f, err
	}
	f.Kind = FrameKind(k)
	if f.Time, err = d.i64(); err != nil {
		return f, err
	}
	if f.Path, err = d.str(); err != nil {
		return f, err
	}
	if f.Size, err = d.i64(); err != nil {
		return f, err
	}
	if f.SHA256, err = d.str(); err != nil {
		return f, err
	}
	if f.CalID, err = d.u64(); err != nil {
		return f, err
	}
	if f.Note, err = d.str(); err != nil {
		return f, err
	}
	if d.off != len(d.b) {
		return f, fmt.Errorf("%w: trailing frame bytes", ErrCorrupt)
	}
	return f, nil
}

var _ = FrameID("")

func encodeCalibration(c Calibration) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.u64(c.ID)
	e.str(string(c.Batch))
	e.str(string(c.Camera))
	e.u64(c.Parent)
	e.str(c.Committer)
	e.str(c.Note)
	e.t(c.CreatedAt)
	e.u64(c.Seq)
	e.str(c.PayloadSHA)
	e.i64(c.PayloadSize)
	e.u32(uint32(len(c.Params)))
	keys := make([]string, 0, len(c.Params))
	for k := range c.Params {
		keys = append(keys, k)
	}
	// Deterministic order for digests/verification.
	sortStrings(keys)
	for _, k := range keys {
		e.str(k)
		e.str(c.Params[k])
	}
	e.u32(uint32(len(c.CalFrames)))
	for _, id := range c.CalFrames {
		e.str(string(id))
	}
	return e.b
}

func decodeCalibration(b []byte) (Calibration, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return Calibration{}, err
	}
	var c Calibration
	if c.ID, err = d.u64(); err != nil {
		return c, err
	}
	s, err := d.str()
	if err != nil {
		return c, err
	}
	c.Batch = BatchID(s)
	if s, err = d.str(); err != nil {
		return c, err
	}
	c.Camera = CameraID(s)
	if c.Parent, err = d.u64(); err != nil {
		return c, err
	}
	if c.Committer, err = d.str(); err != nil {
		return c, err
	}
	if c.Note, err = d.str(); err != nil {
		return c, err
	}
	if c.CreatedAt, err = d.t(); err != nil {
		return c, err
	}
	if c.Seq, err = d.u64(); err != nil {
		return c, err
	}
	if c.PayloadSHA, err = d.str(); err != nil {
		return c, err
	}
	if c.PayloadSize, err = d.i64(); err != nil {
		return c, err
	}
	n, err := d.u32()
	if err != nil {
		return c, err
	}
	c.Params = make(map[string]string, n)
	for i := uint32(0); i < n; i++ {
		k, err := d.str()
		if err != nil {
			return c, err
		}
		v, err := d.str()
		if err != nil {
			return c, err
		}
		c.Params[k] = v
	}
	m, err := d.u32()
	if err != nil {
		return c, err
	}
	c.CalFrames = make([]FrameID, 0, m)
	for i := uint32(0); i < m; i++ {
		s, err := d.str()
		if err != nil {
			return c, err
		}
		c.CalFrames = append(c.CalFrames, FrameID(s))
	}
	if d.off != len(d.b) {
		return c, fmt.Errorf("%w: trailing calibration bytes", ErrCorrupt)
	}
	return c, nil
}

func encodeBatch(b BatchInfo) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.str(string(b.ID))
	e.str(b.Committer)
	e.str(b.Note)
	e.t(b.CreatedAt)
	e.u64(b.Seq)
	e.u32(uint32(len(b.Cameras)))
	for _, c := range b.Cameras {
		e.str(string(c))
	}
	e.u32(uint32(len(b.CalIDs)))
	for _, id := range b.CalIDs {
		e.u64(id)
	}
	e.i64(b.FrameCount)
	e.strings(stringSlice(b.Invalidates))
	return e.b
}

// BatchInfo is the persisted batch record.
type BatchInfo struct {
	ID          BatchID
	Committer   string
	Note        string
	CreatedAt   time.Time
	Seq         uint64
	Cameras     []CameraID
	CalIDs      []uint64
	FrameCount  int64
	Invalidates []ReadingSetID
}

func decodeBatch(b []byte) (BatchInfo, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return BatchInfo{}, err
	}
	var bi BatchInfo
	s, err := d.str()
	if err != nil {
		return bi, err
	}
	bi.ID = BatchID(s)
	if bi.Committer, err = d.str(); err != nil {
		return bi, err
	}
	if bi.Note, err = d.str(); err != nil {
		return bi, err
	}
	if bi.CreatedAt, err = d.t(); err != nil {
		return bi, err
	}
	if bi.Seq, err = d.u64(); err != nil {
		return bi, err
	}
	n, err := d.u32()
	if err != nil {
		return bi, err
	}
	bi.Cameras = make([]CameraID, 0, n)
	for i := uint32(0); i < n; i++ {
		s, err := d.str()
		if err != nil {
			return bi, err
		}
		bi.Cameras = append(bi.Cameras, CameraID(s))
	}
	m, err := d.u32()
	if err != nil {
		return bi, err
	}
	bi.CalIDs = make([]uint64, 0, m)
	for i := uint32(0); i < m; i++ {
		v, err := d.u64()
		if err != nil {
			return bi, err
		}
		bi.CalIDs = append(bi.CalIDs, v)
	}
	if bi.FrameCount, err = d.i64(); err != nil {
		return bi, err
	}
	ss, err := d.strings()
	if err != nil {
		return bi, err
	}
	bi.Invalidates = make([]ReadingSetID, len(ss))
	for i, s := range ss {
		bi.Invalidates[i] = ReadingSetID(s)
	}
	if d.off != len(d.b) {
		return bi, fmt.Errorf("%w: trailing batch bytes", ErrCorrupt)
	}
	return bi, nil
}

type readingSetRecord struct {
	ID        ReadingSetID
	Label     string
	Note      string
	CreatedAt time.Time
	Seq       uint64
}

func encodeReadingSet(r readingSetRecord) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.str(string(r.ID))
	e.str(r.Label)
	e.str(r.Note)
	e.t(r.CreatedAt)
	e.u64(r.Seq)
	return e.b
}

func decodeReadingSet(b []byte) (readingSetRecord, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return readingSetRecord{}, err
	}
	var r readingSetRecord
	s, err := d.str()
	if err != nil {
		return r, err
	}
	r.ID = ReadingSetID(s)
	if r.Label, err = d.str(); err != nil {
		return r, err
	}
	if r.Note, err = d.str(); err != nil {
		return r, err
	}
	if r.CreatedAt, err = d.t(); err != nil {
		return r, err
	}
	if r.Seq, err = d.u64(); err != nil {
		return r, err
	}
	return r, nil
}

type invalidationRecord struct {
	SetID   ReadingSetID
	ByBatch BatchID
	Seq     uint64
	At      time.Time
}

func encodeInvalidation(r invalidationRecord) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.str(string(r.SetID))
	e.str(string(r.ByBatch))
	e.u64(r.Seq)
	e.t(r.At)
	return e.b
}

func decodeInvalidation(b []byte) (invalidationRecord, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return invalidationRecord{}, err
	}
	var r invalidationRecord
	s, err := d.str()
	if err != nil {
		return r, err
	}
	r.SetID = ReadingSetID(s)
	if s, err = d.str(); err != nil {
		return r, err
	}
	r.ByBatch = BatchID(s)
	if r.Seq, err = d.u64(); err != nil {
		return r, err
	}
	if r.At, err = d.t(); err != nil {
		return r, err
	}
	return r, nil
}

func encodeRV(r ReadVersion) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.u64(r.ID)
	e.str(r.Name)
	e.str(r.Signer)
	e.str(r.Note)
	e.u64(r.AsOfSeq)
	e.t(r.CreatedAt)
	e.u32(uint32(len(r.CalRefs)))
	for _, id := range r.CalRefs {
		e.u64(id)
	}
	return e.b
}

func decodeRV(b []byte) (ReadVersion, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return ReadVersion{}, err
	}
	var r ReadVersion
	if r.ID, err = d.u64(); err != nil {
		return r, err
	}
	if r.Name, err = d.str(); err != nil {
		return r, err
	}
	if r.Signer, err = d.str(); err != nil {
		return r, err
	}
	if r.Note, err = d.str(); err != nil {
		return r, err
	}
	if r.AsOfSeq, err = d.u64(); err != nil {
		return r, err
	}
	if r.CreatedAt, err = d.t(); err != nil {
		return r, err
	}
	n, err := d.u32()
	if err != nil {
		return r, err
	}
	r.CalRefs = make([]uint64, 0, n)
	for i := uint32(0); i < n; i++ {
		v, err := d.u64()
		if err != nil {
			return r, err
		}
		r.CalRefs = append(r.CalRefs, v)
	}
	if d.off != len(d.b) {
		return r, fmt.Errorf("%w: trailing rv bytes", ErrCorrupt)
	}
	return r, nil
}

type releaseRecord struct {
	RVID       uint64
	Seq        uint64
	ReleasedAt time.Time
}

func encodeRelease(r releaseRecord) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.u64(r.RVID)
	e.u64(r.Seq)
	e.t(r.ReleasedAt)
	return e.b
}

func decodeRelease(b []byte) (releaseRecord, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return releaseRecord{}, err
	}
	var r releaseRecord
	if r.RVID, err = d.u64(); err != nil {
		return r, err
	}
	if r.Seq, err = d.u64(); err != nil {
		return r, err
	}
	if r.ReleasedAt, err = d.t(); err != nil {
		return r, err
	}
	return r, nil
}

func encodeReceipt(r Receipt) []byte {
	e := binEnc{}
	e.u8(codecVersion)
	e.u64(r.Seq)
	e.str(r.TxID)
	e.str(r.Kind)
	e.str(string(r.BatchID))
	e.str(r.Committer)
	e.t(r.CommittedAt)
	e.str(r.Hash)
	e.u32(uint32(len(r.CalIDs)))
	for _, id := range r.CalIDs {
		e.u64(id)
	}
	e.u64(r.CalID)
	e.u64(r.Parent)
	e.u8(boolByte(r.Head))
	return e.b
}

func decodeReceipt(b []byte) (Receipt, error) {
	d, err := decodeVersion(b)
	if err != nil {
		return Receipt{}, err
	}
	var r Receipt
	if r.Seq, err = d.u64(); err != nil {
		return r, err
	}
	if r.TxID, err = d.str(); err != nil {
		return r, err
	}
	if r.Kind, err = d.str(); err != nil {
		return r, err
	}
	s, err := d.str()
	if err != nil {
		return r, err
	}
	r.BatchID = BatchID(s)
	if r.Committer, err = d.str(); err != nil {
		return r, err
	}
	if r.CommittedAt, err = d.t(); err != nil {
		return r, err
	}
	if r.Hash, err = d.str(); err != nil {
		return r, err
	}
	n, err := d.u32()
	if err != nil {
		return r, err
	}
	r.CalIDs = make([]uint64, 0, n)
	for i := uint32(0); i < n; i++ {
		v, err := d.u64()
		if err != nil {
			return r, err
		}
		r.CalIDs = append(r.CalIDs, v)
	}
	if r.CalID, err = d.u64(); err != nil {
		return r, err
	}
	if r.Parent, err = d.u64(); err != nil {
		return r, err
	}
	hb, err := d.u8()
	if err != nil {
		return r, err
	}
	r.Head = hb == 1
	if d.off != len(d.b) {
		return r, fmt.Errorf("%w: trailing receipt bytes", ErrCorrupt)
	}
	return r, nil
}

func boolByte(b bool) uint8 {
	if b {
		return 1
	}
	return 0
}

func stringSlice[T ~string](in []T) []string {
	out := make([]string, len(in))
	for i, v := range in {
		out[i] = string(v)
	}
	return out
}

// txnDigest computes the canonical hash of ordered key/value operations.
func txnDigest(ops []kvOp) string {
	h := sha256.New()
	for _, op := range ops {
		var lb [4]byte
		binary.BigEndian.PutUint32(lb[:], uint32(len(op.Key)))
		h.Write(lb[:])
		h.Write(op.Key)
		binary.BigEndian.PutUint32(lb[:], uint32(len(op.Value)))
		h.Write(lb[:])
		h.Write(op.Value)
	}
	return hex.EncodeToString(h.Sum(nil))
}

func sortStrings(s []string) {
	// local sort to keep imports small
	for i := 1; i < len(s); i++ {
		for j := i; j > 0 && s[j-1] > s[j]; j-- {
			s[j-1], s[j] = s[j], s[j-1]
		}
	}
}
