package protocol

import (
	"encoding/binary"
	"fmt"
)

// Frame types.
const (
	FrameData         uint8 = 0x0
	FrameHeaders      uint8 = 0x1
	FrameRSTStream    uint8 = 0x3
	FrameSettings     uint8 = 0x4
	FramePing         uint8 = 0x6
	FrameGoAway       uint8 = 0x7
	FrameWindowUpdate uint8 = 0x8
	FrameContinuation uint8 = 0x9
)

// Frame flags.
const (
	FlagAck        uint8 = 0x1
	FlagEndStream  uint8 = 0x1
	FlagEndHeaders uint8 = 0x4
	FlagPadded     uint8 = 0x8
)

// Settings identifiers.
const (
	SettingHeaderTableSize   uint16 = 0x1
	SettingEnablePush        uint16 = 0x2
	SettingMaxConcurrent     uint16 = 0x3
	SettingInitialWindowSize uint16 = 0x4
	SettingMaxFrameSize      uint16 = 0x5
	SettingMaxHeaderListSize uint16 = 0x6
)

// HeaderSize is the fixed frame header length.
const HeaderSize = 9

// FrameHeader is the fixed nine-octet frame prefix.
type FrameHeader struct {
	Length   uint32
	Type     uint8
	Flags    uint8
	StreamID uint32
}

func (h FrameHeader) String() string {
	return fmt.Sprintf("frame{len=%d type=0x%x flags=0x%x stream=%d}", h.Length, h.Type, h.Flags, h.StreamID)
}

// EncodeHeader serialises the frame header into a fixed array.
func EncodeHeader(h FrameHeader) [HeaderSize]byte {
	var b [HeaderSize]byte
	b[0] = byte(h.Length >> 16)
	b[1] = byte(h.Length >> 8)
	b[2] = byte(h.Length)
	b[3] = h.Type
	b[4] = h.Flags
	binary.BigEndian.PutUint32(b[5:], h.StreamID&0x7fffffff)
	return b
}

// ParseHeader validates and decodes a nine-octet frame header. The caller must
// supply maxFrameSize, which is checked before any payload is buffered.
func ParseHeader(b []byte, maxFrameSize uint32) (FrameHeader, *ProtocolError) {
	if len(b) < HeaderSize {
		return FrameHeader{}, protoErr(CodeProtocolError, 0, "short frame header (%d octets)", len(b))
	}
	h := FrameHeader{
		Length:   uint32(b[0])<<16 | uint32(b[1])<<8 | uint32(b[2]),
		Type:     b[3],
		Flags:    b[4],
		StreamID: binary.BigEndian.Uint32(b[5:]) & 0x7fffffff,
	}
	if b[5]&0x80 != 0 {
		return FrameHeader{}, protoErr(CodeProtocolError, 0, "reserved stream-id bit set")
	}
	if h.Length > maxFrameSize {
		return FrameHeader{}, protoErr(CodeFrameSizeError, h.StreamID, "frame length %d exceeds maximum %d", h.Length, maxFrameSize)
	}
	return h, nil
}

// BuildFrame assembles a complete frame from a header and payload. It is used
// by peer implementations and by the adversarial test suite.
func BuildFrame(h FrameHeader, payload []byte) []byte {
	h.Length = uint32(len(payload))
	hb := EncodeHeader(h)
	out := make([]byte, 0, HeaderSize+len(payload))
	out = append(out, hb[:]...)
	out = append(out, payload...)
	return out
}

// stripPadding removes the pad-length octet and trailing padding from a
// DATA or HEADERS payload. Flow control must use the *original* payload
// length, so callers keep that value separately.
func stripPadding(payload []byte, padded bool, typ uint8, sid uint32) ([]byte, *ProtocolError) {
	if !padded {
		return payload, nil
	}
	if len(payload) == 0 {
		return nil, protoErr(CodeProtocolError, sid, "padded frame with empty payload")
	}
	pad := int(payload[0])
	if pad >= len(payload) {
		return nil, protoErr(CodeProtocolError, sid, "pad length %d exceeds payload %d", pad, len(payload))
	}
	return payload[1 : len(payload)-pad], nil
}

// SettingsFrame is one parsed SETTINGS frame.
type SettingsFrame struct {
	Ack      bool
	Settings []Setting
}

// Setting is one identifier/value pair.
type Setting struct {
	ID    uint16
	Value uint32
}

// ParseSettings validates a SETTINGS payload.
func ParseSettings(payload []byte, flags uint8) (SettingsFrame, *ProtocolError) {
	ack := flags&FlagAck != 0
	if ack && len(payload) != 0 {
		return SettingsFrame{}, protoErr(CodeFrameSizeError, 0, "SETTINGS ACK carries %d octets", len(payload))
	}
	if !ack && len(payload)%6 != 0 {
		return SettingsFrame{}, protoErr(CodeFrameSizeError, 0, "SETTINGS length %d is not a multiple of 6", len(payload))
	}
	if len(payload)/6 > 1<<16 {
		return SettingsFrame{}, protoErr(CodeFrameSizeError, 0, "SETTINGS has too many entries")
	}
	out := SettingsFrame{Ack: ack}
	for i := 0; i+6 <= len(payload); i += 6 {
		id := uint16(payload[i])<<8 | uint16(payload[i+1])
		val := binary.BigEndian.Uint32(payload[i+2:])
		out.Settings = append(out.Settings, Setting{ID: id, Value: val})
	}
	return out, nil
}

// Validate checks a SETTINGS value against the protocol limits.
func (s Setting) Validate() *ProtocolError {
	// Unknown identifiers are ignored by RFC 7540, but must still carry a
	// syntactically valid value; only the identifiers below are interpreted.
	switch s.ID {
	case SettingHeaderTableSize:
		if s.Value > 1<<24 {
			return protoErr(CodeProtocolError, 0, "header table size %d exceeds implementation limit", s.Value)
		}
	case SettingInitialWindowSize:
		if s.Value > maxWindow {
			return protoErr(CodeFlowControlError, 0, "initial window size %d out of range", s.Value)
		}
	case SettingMaxFrameSize:
		if s.Value < minFrameSize || s.Value > maxFrameSizeLimit {
			return protoErr(CodeProtocolError, 0, "max frame size %d out of range", s.Value)
		}
	case SettingEnablePush:
		if s.Value > 1 {
			return protoErr(CodeProtocolError, 0, "enable_push value %d invalid", s.Value)
		}
	case SettingMaxHeaderListSize:
		// Any 32-bit value is syntactically valid; we clamp locally.
	}
	return nil
}

// WindowUpdate increment extraction. The payload is exactly four octets, and
// the reserved bit is ignored as RFC 7540 requires.
func parseWindowUpdate(payload []byte, sid uint32) (uint32, *ProtocolError) {
	if len(payload) != 4 {
		return 0, protoErr(CodeFrameSizeError, sid, "WINDOW_UPDATE length %d", len(payload))
	}
	inc := binary.BigEndian.Uint32(payload) & 0x7fffffff
	if inc == 0 {
		return 0, protoErr(CodeZeroIncrement, sid, "WINDOW_UPDATE increment is zero")
	}
	return inc, nil
}

func parseRST(payload []byte, sid uint32) (Code, *ProtocolError) {
	if len(payload) != 4 {
		return 0, protoErr(CodeFrameSizeError, sid, "RST_STREAM length %d", len(payload))
	}
	return Code(binary.BigEndian.Uint32(payload)), nil
}

func parseGoAway(payload []byte) (last uint32, code Code, debug string, perr *ProtocolError) {
	if len(payload) < 8 {
		return 0, 0, "", protoErr(CodeFrameSizeError, 0, "GOAWAY length %d", len(payload))
	}
	last = binary.BigEndian.Uint32(payload) & 0x7fffffff
	code = Code(binary.BigEndian.Uint32(payload[4:]))
	if len(payload) > 8 {
		debug = string(payload[8:])
	}
	return last, code, debug, nil
}

func parsePing(payload []byte, flags uint8, sid uint32) (ack bool, data []byte, perr *ProtocolError) {
	if sid != 0 {
		return false, nil, protoErr(CodeProtocolError, 0, "PING on non-zero stream %d", sid)
	}
	if len(payload) != 8 {
		return false, nil, protoErr(CodeFrameSizeError, 0, "PING length %d", len(payload))
	}
	return flags&FlagAck != 0, payload, nil
}
