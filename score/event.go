package score

import "strconv"

// Fraction 是精确的有理数，用于拍数，保证任意分块下求和结果一致。
type Fraction struct {
	Num, Den int64
}

func Frac(n, d int64) Fraction {
	if d < 0 {
		n, d = -n, -d
	}
	if n == 0 {
		return Fraction{0, 1}
	}
	g := gcd(abs64(n), d)
	return Fraction{n / g, d / g}
}

func (f Fraction) Add(g Fraction) Fraction {
	return Frac(f.Num*g.Den+g.Num*f.Den, f.Den*g.Den)
}

func (f Fraction) Eq(g Fraction) bool { return f.Num == g.Num && f.Den == g.Den }

func (f Fraction) String() string {
	if f.Den == 1 {
		return strconv.FormatInt(f.Num, 10)
	}
	return strconv.FormatInt(f.Num, 10) + "/" + strconv.FormatInt(f.Den, 10)
}

func gcd(a, b int64) int64 {
	for b != 0 {
		a, b = b, a%b
	}
	return a
}

func abs64(x int64) int64 {
	if x < 0 {
		return -x
	}
	return x
}

// TimeSig 拍号。Num 是每小节拍数，Den 定义"一拍"的时值单位。
type TimeSig struct {
	Num, Den int
}

// EventKind 事件类型。
type EventKind int

const (
	EvInstrument   EventKind = iota // 乐器声明
	EvSectionStart                  // 段落开始
	EvSectionEnd                    // 段落结束
	EvTimeSig                       // 拍号
	EvKeySig                        // 调号
	EvNote                          // 音符
	EvRest                          // 休止符
	EvSustain                       // 整小节延续（已确认拍数见 Beats）
)

func (k EventKind) String() string {
	switch k {
	case EvInstrument:
		return "Instrument"
	case EvSectionStart:
		return "SectionStart"
	case EvSectionEnd:
		return "SectionEnd"
	case EvTimeSig:
		return "TimeSig"
	case EvKeySig:
		return "KeySig"
	case EvNote:
		return "Note"
	case EvRest:
		return "Rest"
	case EvSustain:
		return "Sustain"
	}
	return "?"
}

// Event 是一条已确认的记谱事件。解析器只在所属小节验证通过后才发出
// EvNote/EvRest/EvSustain，因此 Sink 读到的一切都可直接用于预览。
type Event struct {
	Seq        int64 // 全局序号（按输入顺序）
	Feed       int   // 输入流编号：0 为主流，迟到声部为后续编号
	Kind       EventKind
	Instrument int    // 乐器序号，无则为 -1
	Section    int    // 段落序号，无则为 -1
	Measure    int    // 段内小节序号，无则为 -1
	Offset     int64  // 在所属输入流中的绝对字节偏移
	Length     int    // 原始文本长度（字节）
	Name       string // 乐器/段落 id
	Text       string // 附注内容 / 显示名 / 调号
	TextOffset int64  // 附注原文位置（含引号）
	Pitch      string // 音高，如 c4、f#3、x（鼓）
	Beats      Fraction
	TieOpen    bool // 该音开始一条延音连线
	TieStop    bool // 该音结束一条延音连线
	Num, Den   int  // 拍号（Kind == EvTimeSig）
}

// Sink 接收已确认事件。实现方自行决定存储方式（内存、磁盘、网络）。
type Sink interface {
	Emit(Event)
}

// SinkFunc 让普通函数充当 Sink。
type SinkFunc func(Event)

func (f SinkFunc) Emit(e Event) { f(e) }

// Sustain 描述一条仍未闭合的跨小节延音：预览用它显示"确认到哪一拍"。
type Sustain struct {
	Feed, Instrument int
	Section, Measure int      // 延音起始位置
	Pitch            string   // 延音音高
	ConfirmedBeats   Fraction // 至今已确认的拍数
	Offset           int64
}
