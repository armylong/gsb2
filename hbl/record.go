package hbl

import (
	"bytes"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"
)

// 错误码：所有缺损都通过错误事件上报，解析本身不因单帧错误而中止。
const (
	ErrCodeTruncated       = "TRUNCATED"        // 流在帧结束前截断
	ErrCodeBadFrame        = "BAD_FRAME"        // 帧结构/CRC/长度问题
	ErrCodeBadRecord       = "BAD_RECORD"       // 记录字段缺失或非法
	ErrCodeBadValue        = "BAD_VALUE"        // 读数/零点超出可表示范围
	ErrCodeStationConflict = "STATION_CONFLICT" // 同一设备单元宣称了不同站号
	ErrCodeGaugeMismatch   = "GAUGE_MISMATCH"   // 更换通告的旧尺与当前尺不符
	ErrCodeDupEpoch        = "DUP_EPOCH"        // 新尺编号此前已在该单元使用
	ErrCodePayloadTooLong  = "PAYLOAD_TOO_LONG"
	ErrCodeGarbageSkipped  = "GARBAGE_SKIPPED" // 重新同步时跳过的垃圾字节
)

// Range 是一条完整记录（含帧首尾）在输入流中的字节范围，左闭右开。
type Range struct {
	From int64
	To   int64
}

// Decimal 保留读数的十进制原文，避免浮点改写现场数据；Level 计算走
// 整数定点运算，仅在位数超出 int64 时退回浮点。
type Decimal struct {
	Text   string
	Val    float64
	Scaled int64 // 无缩放整数部分
	Scale  int   // 小数位数
	Exact  bool  // Scaled 是否精确表示了 Text
}

func parseDecimal(s string) (Decimal, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return Decimal{}, fmt.Errorf("空数值")
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil {
		return Decimal{}, err
	}
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return Decimal{}, fmt.Errorf("数值不能为 NaN/Inf")
	}
	d := Decimal{Text: s, Val: v}
	d.Scaled, d.Scale, d.Exact = tryParseScaled(s)
	return d, nil
}

// tryParseScaled 把十进制文本转成定点整数；位数过多导致溢出时 Exact=false。
func tryParseScaled(s string) (int64, int, bool) {
	neg := false
	if len(s) > 0 && (s[0] == '+' || s[0] == '-') {
		neg = s[0] == '-'
		s = s[1:]
	}
	if s == "" {
		return 0, 0, false
	}
	intPart, fracPart := s, ""
	if i := strings.IndexByte(s, '.'); i >= 0 {
		intPart, fracPart = s[:i], s[i+1:]
	}
	if intPart == "" {
		intPart = "0"
	}
	for _, c := range intPart + fracPart {
		if c < '0' || c > '9' {
			return 0, 0, false // 含科学计数法等，退回浮点
		}
	}
	scale := len(fracPart)
	var n int64
	overflow := false
	for _, c := range intPart + fracPart {
		digit := int64(c - '0')
		if n > (math.MaxInt64-digit)/10 {
			overflow = true
			break
		}
		n = n*10 + digit
	}
	if overflow {
		return 0, scale, false
	}
	if neg {
		n = -n
	}
	return n, scale, true
}

// addDecimal 计算 a+b，优先定点精确结果。
func addDecimal(a, b Decimal) Decimal {
	if a.Exact && b.Exact {
		s := a.Scale
		if b.Scale > s {
			s = b.Scale
		}
		av := rescale(a, s)
		bv := rescale(b, s)
		sum := av + bv
		// 溢出检测
		if (av > 0 && bv > 0 && sum < 0) || (av < 0 && bv < 0 && sum > 0) {
			goto fallback
		}
		return Decimal{
			Text:   formatScaled(sum, s),
			Val:    a.Val + b.Val,
			Scaled: sum,
			Scale:  s,
			Exact:  true,
		}
	}
fallback:
	v := a.Val + b.Val
	return Decimal{Text: strconv.FormatFloat(v, 'f', -1, 64), Val: v, Exact: false}
}

func rescale(d Decimal, target int) int64 {
	n := d.Scaled
	for d.Scale < target {
		n *= 10
		d.Scale++
	}
	return n
}

func formatScaled(n int64, scale int) string {
	neg := n < 0
	if neg {
		n = -n
	}
	digits := strconv.FormatInt(n, 10)
	if scale == 0 {
		if neg {
			return "-" + digits
		}
		return digits
	}
	if len(digits) <= scale {
		digits = strings.Repeat("0", scale-len(digits)+1) + digits
	}
	out := digits[:len(digits)-scale] + "." + digits[len(digits)-scale:]
	if neg {
		out = "-" + out
	}
	return out
}

// parseLocalTime 解析记录时间。必须带时区偏移（Z 视为 UTC），拒绝"裸"
// 本地时间——没有偏移的时间无法解释为确定的本地时刻。
// 同时接受 'T' 与空格作为日期时间分隔符。
func parseLocalTime(s string) (time.Time, int, error) {
	s = strings.TrimSpace(s)
	layouts := []string{
		time.RFC3339,
		"2006-01-02 15:04:05Z07:00",
		"2006-01-02 15:04:05-07:00",
		"2006-01-02T15:04:05",
		"2006-01-02 15:04:05",
	}
	var lastErr error
	for _, layout := range layouts {
		t, err := time.Parse(layout, s)
		if err != nil {
			lastErr = err
			continue
		}
		if layout == "2006-01-02T15:04:05" || layout == "2006-01-02 15:04:05" {
			return time.Time{}, 0, fmt.Errorf("时间 %q 缺少时区偏移", s)
		}
		_, off := t.Zone()
		return t, off, nil
	}
	return time.Time{}, 0, fmt.Errorf("时间 %q 无法解析: %v", s, lastErr)
}

// idToken 校验站号/单元号/水尺号：非空、无空白与等号，长度有界。
func idToken(name, v string) error {
	if v == "" {
		return fmt.Errorf("%s 为空", name)
	}
	if len(v) > 64 {
		return fmt.Errorf("%s 超过 64 字节", name)
	}
	if strings.ContainsAny(v, " \t\r\n=") {
		return fmt.Errorf("%s 含非法字符", name)
	}
	return nil
}

// parseKV 把 payload 按行解析为 k=v 映射。重复键、无等号行均为错误；
// 空行允许（维护说明之外的结构化记录也容忍首尾空行）。
func parseKV(payload []byte) (map[string]string, error) {
	out := make(map[string]string, 8)
	for no, raw := range bytes.Split(payload, []byte("\n")) {
		line := string(trimCR(raw))
		if strings.TrimSpace(line) == "" {
			continue
		}
		i := strings.IndexByte(line, '=')
		if i <= 0 {
			return nil, fmt.Errorf("第 %d 行不是 k=v 形式: %q", no+1, line)
		}
		k := strings.TrimSpace(line[:i])
		v := strings.TrimSpace(line[i+1:])
		if _, dup := out[k]; dup {
			return nil, fmt.Errorf("字段 %s 重复出现", k)
		}
		out[k] = v
	}
	return out, nil
}

// maxAbsReading 是读数的物理保护界（米）。超过即视为不可能值，
// 产生 BAD_VALUE 错误事件，但原始读数仍随事件输出。
const maxAbsReading = 100000.0

func trimCR(b []byte) []byte {
	if len(b) > 0 && b[len(b)-1] == '\r' {
		return b[:len(b)-1]
	}
	return b
}

// ParseError 是缺损/不可能数据的结构化定位信息。
type ParseError struct {
	Code      string
	Message   string
	Range     Range
	FrameType FrameType
	// 尽力解析出的首部属性，便于定位是哪个站/单元的问题。
	Attrs map[string]string
}

func (e *ParseError) Error() string {
	return fmt.Sprintf("%s @[%d,%d): %s", e.Code, e.Range.From, e.Range.To, e.Message)
}
