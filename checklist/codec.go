package checklist

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"math"
	"time"
)

// Frame layout (all integers little-endian):
//
//	offset  size  field
//	0       4     magic "ASTC"
//	4       1     format version (1)
//	5       1     frame kind
//	6       8     sequence (data seq for data frames; 0 for ledger frames)
//	14      4     payload length N
//	18      N     payload
//	18+N    4     CRC32-IEEE over bytes [0, 18+N)
const (
	frameMagic0          = 'A'
	frameMagic1          = 'S'
	frameMagic2          = 'T'
	frameMagic3          = 'C'
	frameVersion    byte = 1
	frameHeaderLen       = 18
	frameCRCLen          = 4
	maxFramePayload      = 512 << 20
)

const (
	frameKindData     byte = 1
	frameKindReceipt  byte = 2
	frameKindVersion  byte = 3
	frameKindSignOff  byte = 4
	frameKindPosition byte = 5
	frameKindManifest byte = 6
)

func frameMagic() [4]byte { return [4]byte{frameMagic0, frameMagic1, frameMagic2, frameMagic3} }

func encodeFrame(kind byte, seq uint64, payload []byte) []byte {
	total := frameHeaderLen + len(payload) + frameCRCLen
	buf := make([]byte, 0, total)
	hdr := make([]byte, frameHeaderLen)
	m := frameMagic()
	copy(hdr[0:4], m[:])
	hdr[4] = frameVersion
	hdr[5] = kind
	binary.LittleEndian.PutUint64(hdr[6:14], seq)
	binary.LittleEndian.PutUint32(hdr[14:18], uint32(len(payload)))
	crc := crc32.NewIEEE()
	crc.Write(hdr)
	crc.Write(payload)
	buf = append(buf, hdr...)
	buf = append(buf, payload...)
	var crcBuf [4]byte
	binary.LittleEndian.PutUint32(crcBuf[:], crc.Sum32())
	buf = append(buf, crcBuf[:]...)
	return buf
}

type decodedFrame struct {
	kind    byte
	seq     uint64
	payload []byte
	offset  int64
	end     int64
}

// readFrameAt reads one frame starting at off from f. A clean EOF with no bytes
// returns io.EOF. A truncated header/payload or bad checksum returns an error
// describing the trusted boundary; callers treat the frame at off as the first
// untrusted record.
func readFrameAt(f io.ReaderAt, off int64) (decodedFrame, error) {
	var hdr [frameHeaderLen]byte
	n, err := f.ReadAt(hdr[:], off)
	if err == io.EOF && n == 0 {
		return decodedFrame{}, io.EOF
	}
	if err != nil && err != io.EOF {
		return decodedFrame{}, err
	}
	if n < frameHeaderLen {
		return decodedFrame{}, fmt.Errorf("%w: truncated frame header at offset %d (%d bytes)", ErrCorrupt, off, n)
	}
	m := frameMagic()
	if hdr[0] != m[0] || hdr[1] != m[1] || hdr[2] != m[2] || hdr[3] != m[3] {
		return decodedFrame{}, fmt.Errorf("%w: bad magic at offset %d", ErrCorrupt, off)
	}
	if hdr[4] != frameVersion {
		return decodedFrame{}, fmt.Errorf("%w: unsupported frame version %d at offset %d", ErrCorrupt, hdr[4], off)
	}
	kind := hdr[5]
	seq := binary.LittleEndian.Uint64(hdr[6:14])
	plen := binary.LittleEndian.Uint32(hdr[14:18])
	if uint64(plen) > uint64(maxFramePayload) {
		return decodedFrame{}, fmt.Errorf("%w: implausible payload length %d at offset %d", ErrCorrupt, plen, off)
	}
	body := make([]byte, int(plen)+frameCRCLen)
	n2, err := f.ReadAt(body, off+frameHeaderLen)
	if err != nil && err != io.EOF {
		return decodedFrame{}, err
	}
	if n2 < len(body) {
		return decodedFrame{}, fmt.Errorf("%w: truncated frame payload at offset %d (want %d bytes)", ErrCorrupt, off, len(body))
	}
	payload := body[:plen]
	wantCRC := binary.LittleEndian.Uint32(body[plen:])
	crc := crc32.NewIEEE()
	crc.Write(hdr[:])
	crc.Write(payload)
	if got := crc.Sum32(); got != wantCRC {
		return decodedFrame{}, fmt.Errorf("%w: checksum mismatch at offset %d (seq %d)", ErrCorrupt, off, seq)
	}
	return decodedFrame{
		kind:    kind,
		seq:     seq,
		payload: payload,
		offset:  off,
		end:     off + frameHeaderLen + int64(plen) + frameCRCLen,
	}, nil
}

// scanFrames walks frames from startOff. visit is called for every valid
// frame; returning stopScan halts without treating the position as corruption.
// It returns the offset immediately after the last valid frame.
func scanFrames(f io.ReaderAt, startOff int64, visit func(decodedFrame) error) (goodEnd int64, nextOff int64, scanErr error) {
	off := startOff
	for {
		fr, err := readFrameAt(f, off)
		if err == io.EOF {
			return off, off, nil
		}
		if err != nil {
			return off, off, err
		}
		if err := visit(fr); err != nil {
			if err == errStopScan {
				return fr.end, fr.end, nil
			}
			return off, off, err
		}
		off = fr.end
	}
}

var errStopScan = errors.New("stop scan")

type timeTime = time.Time

// ---------------------------------------------------------------------------
// Cell codec — one full multi-version state of a frame key.
// ---------------------------------------------------------------------------

const (
	cellFlagVoid  uint8 = 1 << 0
	cellFlagFocus uint8 = 1 << 1
)

// Cell is one committed version of one frame. It is self-contained: the full
// effective status/focus plus per-field winning provenance.
type Cell struct {
	Key       string
	Seq       uint64 // data commit seq that produced this version
	BornSeq   uint64 // data seq of the Add that first created the key
	Op        uint8  // op code: 'a' add, 'v' void, 'c' correct
	Flags     uint8
	Focus     float64
	FState    uint8 // FocusState
	FNote     string
	Reason    string
	StatusSeq uint64
	StatusGrp string
	StatusReq string
	FocusSeq  uint64
	FocusGrp  string
	FocusReq  string
}

func (c Cell) isVoid() bool   { return c.Flags&cellFlagVoid != 0 }
func (c Cell) hasFocus() bool { return c.Flags&cellFlagFocus != 0 }

func opName(op uint8) string {
	switch op {
	case 'a':
		return "add"
	case 'v':
		return "void"
	case 'c':
		return "correct"
	default:
		return "unknown"
	}
}

func opCode(name string) uint8 {
	switch name {
	case "add":
		return 'a'
	case "void":
		return 'v'
	case "correct":
		return 'c'
	default:
		return 0
	}
}

// encodeCell encodes a cell without the outer length prefix.
func encodeCell(c Cell) []byte {
	var b []byte
	b = appendStr16(b, c.Key)
	b = appendU64(b, c.Seq)
	b = appendU64(b, c.BornSeq)
	b = append(b, c.Op, c.Flags)
	b = appendU64(b, math.Float64bits(c.Focus))
	b = append(b, c.FState)
	b = appendStr16(b, c.FNote)
	b = appendStr8(b, c.Reason)
	b = appendU64(b, c.StatusSeq)
	b = appendStr8(b, c.StatusGrp)
	b = appendStr16(b, c.StatusReq)
	b = appendU64(b, c.FocusSeq)
	b = appendStr8(b, c.FocusGrp)
	b = appendStr16(b, c.FocusReq)
	return b
}

type cellReader struct {
	b   []byte
	pos int
}

func decodeCell(b []byte) (Cell, error) {
	r := cellReader{b: b}
	var c Cell
	var err error
	if c.Key, err = r.str16(); err != nil {
		return c, err
	}
	if c.Seq, err = r.u64(); err != nil {
		return c, err
	}
	if c.BornSeq, err = r.u64(); err != nil {
		return c, err
	}
	if c.Op, err = r.u8(); err != nil {
		return c, err
	}
	if c.Flags, err = r.u8(); err != nil {
		return c, err
	}
	fb, err := r.u64()
	if err != nil {
		return c, err
	}
	c.Focus = math.Float64frombits(fb)
	if c.FState, err = r.u8(); err != nil {
		return c, err
	}
	if c.FNote, err = r.str16(); err != nil {
		return c, err
	}
	if c.Reason, err = r.str8(); err != nil {
		return c, err
	}
	if c.StatusSeq, err = r.u64(); err != nil {
		return c, err
	}
	if c.StatusGrp, err = r.str8(); err != nil {
		return c, err
	}
	if c.StatusReq, err = r.str16(); err != nil {
		return c, err
	}
	if c.FocusSeq, err = r.u64(); err != nil {
		return c, err
	}
	if c.FocusGrp, err = r.str8(); err != nil {
		return c, err
	}
	if c.FocusReq, err = r.str16(); err != nil {
		return c, err
	}
	if r.pos != len(r.b) {
		return c, fmt.Errorf("%w: cell has %d trailing bytes", ErrCorrupt, len(r.b)-r.pos)
	}
	return c, nil
}

func (r *cellReader) u8() (uint8, error) {
	if r.pos+1 > len(r.b) {
		return 0, io.ErrUnexpectedEOF
	}
	v := r.b[r.pos]
	r.pos++
	return v, nil
}

func (r *cellReader) u64() (uint64, error) {
	if r.pos+8 > len(r.b) {
		return 0, io.ErrUnexpectedEOF
	}
	v := binary.LittleEndian.Uint64(r.b[r.pos:])
	r.pos += 8
	return v, nil
}

func (r *cellReader) str8() (string, error) {
	n, err := r.u8()
	if err != nil {
		return "", err
	}
	if r.pos+int(n) > len(r.b) {
		return "", io.ErrUnexpectedEOF
	}
	s := string(r.b[r.pos : r.pos+int(n)])
	r.pos += int(n)
	return s, nil
}

func (r *cellReader) str16() (string, error) {
	if r.pos+2 > len(r.b) {
		return "", io.ErrUnexpectedEOF
	}
	n := binary.LittleEndian.Uint16(r.b[r.pos:])
	r.pos += 2
	if r.pos+int(n) > len(r.b) {
		return "", io.ErrUnexpectedEOF
	}
	s := string(r.b[r.pos : r.pos+int(n)])
	r.pos += int(n)
	return s, nil
}

func appendU64(b []byte, v uint64) []byte {
	var buf [8]byte
	binary.LittleEndian.PutUint64(buf[:], v)
	return append(b, buf[:]...)
}

func appendStr8(b []byte, s string) []byte {
	if len(s) > 255 {
		panic(fmt.Sprintf("checklist: string %q exceeds u8 length", s))
	}
	b = append(b, byte(len(s)))
	return append(b, s...)
}

func appendStr16(b []byte, s string) []byte {
	if len(s) > 65535 {
		panic(fmt.Sprintf("checklist: string exceeds u16 length"))
	}
	var buf [2]byte
	binary.LittleEndian.PutUint16(buf[:], uint16(len(s)))
	b = append(b, buf[:]...)
	return append(b, s...)
}

// ---------------------------------------------------------------------------
// Data transaction payload
// ---------------------------------------------------------------------------

type dataTxn struct {
	RequestID string
	Group     string
	Kind      uint8 // opCode(...)
	Cells     []Cell
}

func encodeDataTxn(t dataTxn) []byte {
	var b []byte
	b = appendStr16(b, t.RequestID)
	b = appendStr8(b, t.Group)
	b = append(b, t.Kind)
	b = appendU64(b, uint64(len(t.Cells)))
	for i := range t.Cells {
		cb := encodeCell(t.Cells[i])
		b = appendU32(b, uint32(len(cb)))
		b = append(b, cb...)
	}
	return b
}

func decodeDataTxn(p []byte) (dataTxn, error) {
	r := cellReader{b: p}
	var t dataTxn
	var err error
	if t.RequestID, err = r.str16(); err != nil {
		return t, err
	}
	if t.Group, err = r.str8(); err != nil {
		return t, err
	}
	if t.Kind, err = r.u8(); err != nil {
		return t, err
	}
	n64, err := r.u64()
	if err != nil {
		return t, err
	}
	if n64 > 10_000_000 {
		return t, fmt.Errorf("%w: implausible cell count %d", ErrCorrupt, n64)
	}
	t.Cells = make([]Cell, 0, int(n64))
	for i := uint64(0); i < n64; i++ {
		ln, err := r.u32()
		if err != nil {
			return t, err
		}
		if r.pos+int(ln) > len(r.b) {
			return t, io.ErrUnexpectedEOF
		}
		c, err := decodeCell(r.b[r.pos : r.pos+int(ln)])
		if err != nil {
			return t, err
		}
		r.pos += int(ln)
		t.Cells = append(t.Cells, c)
	}
	if r.pos != len(r.b) {
		return t, fmt.Errorf("%w: data txn has %d trailing bytes", ErrCorrupt, len(r.b)-r.pos)
	}
	return t, nil
}

func (r *cellReader) u32() (uint32, error) {
	if r.pos+4 > len(r.b) {
		return 0, io.ErrUnexpectedEOF
	}
	v := binary.LittleEndian.Uint32(r.b[r.pos:])
	r.pos += 4
	return v, nil
}

func appendU32(b []byte, v uint32) []byte {
	var buf [4]byte
	binary.LittleEndian.PutUint32(buf[:], v)
	return append(b, buf[:]...)
}

// ---------------------------------------------------------------------------
// Ledger JSON records
// ---------------------------------------------------------------------------

type receiptRecord struct {
	RequestID string   `json:"request_id"`
	DataSeq   uint64   `json:"data_seq"`
	Kind      string   `json:"kind"`
	Count     int      `json:"count"`
	At        timeTime `json:"at"`
}

type versionEvent struct {
	Type      string   `json:"type"` // open | close | restore | invalidate
	ID        string   `json:"id"`
	AnchorSeq uint64   `json:"anchor_seq"`
	State     int      `json:"state"`
	Reason    string   `json:"reason,omitempty"`
	At        timeTime `json:"at"`
}

type positionRecord struct {
	Reviewer  string   `json:"reviewer"`
	VersionID string   `json:"version_id"`
	Cursor    string   `json:"cursor"`
	At        timeTime `json:"at"`
}

// manifestData is the MANIFEST frame payload.
type manifestData struct {
	Format        int       `json:"format"`
	CheckpointSeq uint64    `json:"checkpoint_seq"`
	Segments      []segMeta `json:"segments"`
	WrittenAt     timeTime  `json:"written_at"`
}

type segMeta struct {
	ID      uint64 `json:"id"`
	File    string `json:"file"`
	MinSeq  uint64 `json:"min_seq"`
	MaxSeq  uint64 `json:"max_seq"`
	Records uint64 `json:"records"`
	Bytes   int64  `json:"bytes"`
}

func marshalJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return b
}
