package lamp

import (
	"bytes"
	"fmt"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding"
	"golang.org/x/text/encoding/charmap"
	"golang.org/x/text/encoding/japanese"
	"golang.org/x/text/encoding/korean"
	"golang.org/x/text/encoding/simplifiedchinese"
	"golang.org/x/text/encoding/traditionalchinese"
	"golang.org/x/text/encoding/unicode"
	"golang.org/x/text/transform"
)

// Field roles understood in a column declaration. A batch must declare at
// least these three roles; additional columns are allowed and are passed
// through in Field positions.
const (
	RoleLamp   = "lamp"
	RoleQty    = "qty"
	RoleRemark = "remark"
	RoleOther  = "other"
)

var roleNames = map[string]string{
	"lamp": RoleLamp, "lampno": RoleLamp, "lamp_no": RoleLamp,
	"code": RoleLamp, "item": RoleLamp, "sku": RoleLamp,
	"灯号": RoleLamp, "灯具编号": RoleLamp, "灯具号": RoleLamp, "编号": RoleLamp,
	"qty": RoleQty, "quantity": RoleQty, "count": RoleQty, "amount": RoleQty,
	"数量": RoleQty, "件数": RoleQty, "台数": RoleQty,
	"remark": RoleRemark, "remarks": RoleRemark, "note": RoleRemark,
	"notes": RoleRemark, "comment": RoleRemark, "description": RoleRemark,
	"备注": RoleRemark, "说明": RoleRemark, "描述": RoleRemark,
}

func roleOf(name string) string {
	key := strings.ToLower(strings.TrimSpace(name))
	key = strings.ReplaceAll(key, "-", "_")
	key = strings.ReplaceAll(key, " ", "_")
	if r, ok := roleNames[key]; ok {
		return r
	}
	return RoleOther
}

// Dialect is one batch's declaration. Every batch carries its own; a later
// batch may use a completely different encoding, column order and syntax.
type Dialect struct {
	// Batch and Source identify the delivery and the copy of the delivery.
	// Source defaults to Batch. Two sources may carry the same business items
	// (for example a truncated upload and a complete retransmission).
	Batch  string `json:"batch"`
	Source string `json:"source,omitempty"`

	// Encoding is the character set of the bytes. Empty means UTF-8.
	Encoding string `json:"encoding,omitempty"`

	// Columns is the declared column order, by name. The roles lamp, qty and
	// remark must each be declared exactly once; other names are extra.
	Columns []string `json:"columns"`

	// Syntax. Delimiter defaults to "," and Quote to "\"". Set NoQuote to
	// disable quoting entirely. Escape is optional (for example "\\"); a
	// doubled quote is always accepted inside a quoted field.
	Delimiter string `json:"delimiter,omitempty"`
	Quote     string `json:"quote,omitempty"`
	Escape    string `json:"escape,omitempty"`
	NoQuote   bool   `json:"no_quote,omitempty"`

	// Newline is auto (default), lf, crlf or cr. "auto" accepts all three.
	Newline string `json:"newline,omitempty"`

	// HasHeader says the first record is a column-name row. It is validated
	// against Columns; a mismatch is reported at the header's position.
	HasHeader bool `json:"has_header,omitempty"`

	// SkipBlank drops empty lines. It defaults to true.
	SkipBlank *bool `json:"skip_blank,omitempty"`

	// TrimSpace trims surrounding spaces from lamp and quantity values (not
	// from the remark). Defaults to true for those two roles.
	TrimSpace *bool `json:"trim_space,omitempty"`

	// KeyColumns overrides the business key. Defaults to the lamp column.
	KeyColumns []string `json:"key_columns,omitempty"`
}

// DialectError is returned by BeginBatch when a declaration cannot be used.
// It always carries the batch id so a caller can attribute the failure even
// when many batches share the same entry point.
type DialectError struct {
	Batch   string
	Source  string
	Field   string
	Message string
}

func (e *DialectError) Error() string {
	return fmt.Sprintf("batch %s: declaration: %s: %s", quoteBatch(e.Batch), e.Field, e.Message)
}

// ErrorInfo describes one rejected record. RowStart/RowEnd and the optional
// field span are byte offsets in that batch's original bytes.
type ErrorInfo struct {
	Batch      string `json:"batch"`
	Source     string `json:"source"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	RowStart   int64  `json:"row_start"`
	RowEnd     int64  `json:"row_end"`
	FieldIndex int    `json:"field_index,omitempty"`
	FieldStart int64  `json:"field_start,omitempty"`
	FieldEnd   int64  `json:"field_end,omitempty"`
	Line       int    `json:"line,omitempty"`
}

func (e *ErrorInfo) Error() string {
	if e == nil {
		return ""
	}
	return fmt.Sprintf("batch %s %s at byte %d: %s", quoteBatch(e.Batch), e.Code, e.RowStart, e.Message)
}

func quoteBatch(b string) string { return fmt.Sprintf("%q", b) }

// Field is the raw byte span of one field in the source. Start includes an
// opening quote; End is exclusive and follows a closing quote.
type Field struct {
	Index  int    `json:"index"`
	Name   string `json:"name"`
	Start  int64  `json:"start"`
	End    int64  `json:"end"`
	Quoted bool   `json:"quoted"`
}

// Record is the metadata of one completed or rejected record. The remark text
// itself is delivered through FieldData events (or Item when using Collect);
// it is deliberately not retained here, so a record with a very long remark
// costs no parser memory after it has been delivered.
type Record struct {
	Batch       string  `json:"batch"`
	Source      string  `json:"source"`
	Line        int     `json:"line"`
	RowStart    int64   `json:"row_start"`
	RowEnd      int64   `json:"row_end"`
	Fields      []Field `json:"fields"`
	Lamp        string  `json:"lamp,omitempty"`
	Quantity    float64 `json:"quantity,omitempty"`
	QuantityRaw string  `json:"quantity_raw,omitempty"`
	HasQuantity bool    `json:"has_quantity,omitempty"`
	RemarkLen   int64   `json:"remark_bytes"`
	Key         string  `json:"key,omitempty"`
	Complete    bool    `json:"complete"`
	Confirmed   bool    `json:"confirmed"`
	Duplicate   bool    `json:"duplicate,omitempty"`
}

// Observation is a compact provenance entry kept for every accepted or
// partially accepted record. It is what Lookup returns: the same business key
// may have several observations from different sources, but at most one of
// them has Confirmed set.
type Observation struct {
	Batch       string  `json:"batch"`
	Source      string  `json:"source"`
	Line        int     `json:"line"`
	RowStart    int64   `json:"row_start"`
	RowEnd      int64   `json:"row_end"`
	Fields      []Field `json:"fields"`
	Lamp        string  `json:"lamp,omitempty"`
	Quantity    float64 `json:"quantity,omitempty"`
	QuantityRaw string  `json:"quantity_raw,omitempty"`
	HasQuantity bool    `json:"has_quantity,omitempty"`
	RemarkLen   int64   `json:"remark_bytes"`
	Key         string  `json:"key,omitempty"`
	Complete    bool    `json:"complete"`
	Confirmed   bool    `json:"confirmed"`
	ErrCode     string  `json:"error,omitempty"`
}

func obsFromRecord(r *Record) Observation {
	return Observation{
		Batch: r.Batch, Source: r.Source, Line: r.Line,
		RowStart: r.RowStart, RowEnd: r.RowEnd, Fields: append([]Field(nil), r.Fields...),
		Lamp: r.Lamp, Quantity: r.Quantity, QuantityRaw: r.QuantityRaw,
		HasQuantity: r.HasQuantity, RemarkLen: r.RemarkLen, Key: r.Key,
		Complete: r.Complete, Confirmed: r.Confirmed,
	}
}

// codec turns a name into an encoding plus the information the scanner needs
// to work on original bytes.
type codec struct {
	name  string
	enc   encoding.Encoding // nil means UTF-8
	width func(b []byte) int
}

func newCodec(name string) (*codec, error) {
	n := strings.ToLower(strings.TrimSpace(name))
	n = strings.ReplaceAll(n, "_", "-")
	switch n {
	case "", "utf-8", "utf8":
		return &codec{name: "utf-8", width: widthUTF8}, nil
	case "gbk", "cp936", "gb2312":
		return &codec{name: "gbk", enc: simplifiedchinese.GBK, width: widthGBK}, nil
	case "gb18030":
		return &codec{name: "gb18030", enc: simplifiedchinese.GB18030, width: widthGB18030}, nil
	case "big5", "big-5":
		return &codec{name: "big5", enc: traditionalchinese.Big5, width: widthBig5}, nil
	case "shift-jis", "shiftjis", "sjis":
		return &codec{name: "shift_jis", enc: japanese.ShiftJIS, width: widthShiftJIS}, nil
	case "euc-jp", "eucjp":
		return &codec{name: "euc-jp", enc: japanese.EUCJP, width: widthEUCJP}, nil
	case "euc-kr", "euckr":
		return &codec{name: "euc-kr", enc: korean.EUCKR, width: widthEUCKR}, nil
	case "latin1", "iso-8859-1", "iso8859-1":
		return &codec{name: "iso-8859-1", enc: charmap.ISO8859_1, width: widthSingle}, nil
	case "windows-1252", "cp1252":
		return &codec{name: "windows-1252", enc: charmap.Windows1252, width: widthSingle}, nil
	case "utf-16le", "utf16le":
		return &codec{name: "utf-16le", enc: unicode.UTF16(unicode.LittleEndian, unicode.IgnoreBOM), width: widthUTF16LE}, nil
	case "utf-16be", "utf16be":
		return &codec{name: "utf-16be", enc: unicode.UTF16(unicode.BigEndian, unicode.IgnoreBOM), width: widthUTF16BE}, nil
	case "utf-32le", "utf32le", "utf-32be", "utf32be":
		return nil, fmt.Errorf("unsupported encoding %q: use utf-16 or utf-8", name)
	default:
		return nil, fmt.Errorf("unsupported encoding %q", name)
	}
}

func (c *codec) encodeToken(s string) ([]byte, error) {
	if s == "" {
		return nil, nil
	}
	if c.enc == nil {
		return []byte(s), nil
	}
	out, _, err := transform.Bytes(c.enc.NewEncoder(), []byte(s))
	if err != nil {
		return nil, fmt.Errorf("cannot encode %q as %s: %w", s, c.name, err)
	}
	return out, nil
}

// decode converts a run of complete characters into UTF-8. Callers pass runs
// that end on a character boundary, so each call is independent. Malformed
// bytes become U+FFFD.
func (c *codec) decode(src []byte) []byte {
	if len(src) == 0 {
		return nil
	}
	if c.enc == nil {
		if utf8.Valid(src) {
			return src
		}
		return sanitizeUTF8(src)
	}
	out, _, err := transform.Bytes(c.enc.NewDecoder(), src)
	if err != nil {
		return sanitizeUTF8(src)
	}
	return out
}

func widthSingle([]byte) int { return 1 }

func widthUTF8(b []byte) int {
	if len(b) == 0 {
		return 0
	}
	b0 := b[0]
	if b0 < 0x80 {
		return 1
	}
	var need int
	switch {
	case b0 >= 0xC2 && b0 <= 0xDF:
		need = 2
	case b0 >= 0xE0 && b0 <= 0xEF:
		need = 3
	case b0 >= 0xF0 && b0 <= 0xF4:
		need = 4
	default:
		return 1 // invalid lead: consume one byte, decoded as replacement
	}
	if len(b) < need {
		return 0
	}
	for i := 1; i < need; i++ {
		if b[i]&0xC0 != 0x80 {
			return 1 // invalid sequence: resynchronise at the next byte
		}
	}
	return need
}

func widthGBK(b []byte) int {
	if len(b) == 0 {
		return 0
	}
	if b[0] < 0x80 {
		return 1
	}
	if b[0] == 0x80 || b[0] == 0xFF {
		return 1
	}
	if len(b) < 2 {
		return 0
	}
	if b[1] >= 0x40 && b[1] != 0x7F && b[1] <= 0xFE {
		return 2
	}
	return 1
}

func widthGB18030(b []byte) int {
	if len(b) == 0 {
		return 0
	}
	if b[0] < 0x80 {
		return 1
	}
	if b[0] == 0x80 || b[0] == 0xFF {
		return 1
	}
	if len(b) < 2 {
		return 0
	}
	if b[1] >= 0x30 && b[1] <= 0x39 {
		if len(b) < 4 {
			return 0
		}
		return 4
	}
	if b[1] >= 0x40 && b[1] != 0x7F && b[1] <= 0xFE {
		return 2
	}
	return 1
}

func widthBig5(b []byte) int {
	if len(b) == 0 {
		return 0
	}
	if b[0] < 0x80 {
		return 1
	}
	if b[0] < 0x81 || b[0] > 0xFE {
		return 1
	}
	if len(b) < 2 {
		return 0
	}
	if (b[1] >= 0x40 && b[1] <= 0x7E) || (b[1] >= 0xA1 && b[1] <= 0xFE) {
		return 2
	}
	return 1
}

func widthShiftJIS(b []byte) int {
	if len(b) == 0 {
		return 0
	}
	b0 := b[0]
	if b0 <= 0x80 || (b0 >= 0xA1 && b0 <= 0xDF) {
		return 1
	}
	if b0 < 0x81 || b0 > 0xFC {
		return 1
	}
	if len(b) < 2 {
		return 0
	}
	if (b[1] >= 0x40 && b[1] <= 0x7E) || (b[1] >= 0x80 && b[1] <= 0xFC) {
		return 2
	}
	return 1
}

func widthEUCJP(b []byte) int {
	if len(b) == 0 {
		return 0
	}
	switch {
	case b[0] < 0x80:
		return 1
	case b[0] == 0x8E:
		if len(b) < 2 {
			return 0
		}
		return 2
	case b[0] == 0x8F:
		if len(b) < 3 {
			return 0
		}
		return 3
	case b[0] >= 0xA1 && b[0] <= 0xFE:
		if len(b) < 2 {
			return 0
		}
		return 2
	}
	return 1
}

func widthEUCKR(b []byte) int {
	if len(b) == 0 {
		return 0
	}
	if b[0] < 0x80 {
		return 1
	}
	if b[0] < 0xA1 || b[0] > 0xFE {
		return 1
	}
	if len(b) < 2 {
		return 0
	}
	return 2
}

func widthUTF16LE(b []byte) int { return widthUTF16(b, false) }
func widthUTF16BE(b []byte) int { return widthUTF16(b, true) }

func widthUTF16(b []byte, big bool) int {
	if len(b) < 2 {
		return 0
	}
	u := uint16(b[0]) | uint16(b[1])<<8
	if big {
		u = uint16(b[1]) | uint16(b[0])<<8
	}
	if u >= 0xD800 && u <= 0xDBFF {
		if len(b) < 4 {
			return 0
		}
		return 4
	}
	return 2
}

func widthUTF32(b []byte) int {
	if len(b) < 4 {
		return 0
	}
	return 4
}

// sanitizeUTF8 returns valid UTF-8, replacing malformed bytes.
func sanitizeUTF8(b []byte) []byte {
	if utf8.Valid(b) {
		return b
	}
	out := make([]byte, 0, len(b)+8)
	for len(b) > 0 {
		r, size := utf8.DecodeRune(b)
		if r == utf8.RuneError && size == 1 {
			out = append(out, "�"...)
			b = b[1:]
			continue
		}
		out = append(out, b[:size]...)
		b = b[size:]
	}
	return out
}

func bomFor(name string) []byte {
	switch name {
	case "utf-8":
		return []byte{0xEF, 0xBB, 0xBF}
	case "utf-16le":
		return []byte{0xFF, 0xFE}
	case "utf-16be":
		return []byte{0xFE, 0xFF}
	}
	return nil
}

func hasBOM(c *codec, b []byte) int {
	switch c.name {
	case "utf-8":
		if bytes.HasPrefix(b, []byte{0xEF, 0xBB, 0xBF}) {
			return 3
		}
	case "utf-16le":
		if bytes.HasPrefix(b, []byte{0xFF, 0xFE}) {
			return 2
		}
	case "utf-16be":
		if bytes.HasPrefix(b, []byte{0xFE, 0xFF}) {
			return 2
		}
	case "utf-32le":
		if bytes.HasPrefix(b, []byte{0xFF, 0xFE, 0x00, 0x00}) {
			return 4
		}
	case "utf-32be":
		if bytes.HasPrefix(b, []byte{0x00, 0x00, 0xFE, 0xFF}) {
			return 4
		}
	}
	return 0
}
