package sjson

// parser.go 是模块核心：字节驱动的增量 JSON 状态机。
//
// 解析器把词法分析与语法分析合并为一张状态表，任何中间状态都完整
// 保存在 Stream 结构体中，因此输入流可在任意字节边界切分，逐块
// 喂入得到的事件序列与最终结果完全一致。
//
// 内存特征：
//   - 解析器自身只保留容器栈、当前 token 缓冲与捕获缓冲，
//     规模为 O(嵌套深度 + 当前 token 长度)，与总输入大小无关；
//   - 快照树另有独立预算（见 snapshot.go）；
//   - 热路径上若无订阅则零分配。

import (
	"fmt"
	"strings"
	"sync"
	"unicode/utf16"
	"unicode/utf8"
)

// ---------------------------------------------------------------------------
// 事件
// ---------------------------------------------------------------------------

// EventKind 是事件种类的位掩码，用于订阅过滤。
type EventKind uint16

const (
	// EventStringDelta 字符串值的增量片段（已解码 UTF-8），对象键不产生此事件。
	EventStringDelta EventKind = 1 << iota
	// EventStringEnd 字符串值闭合，Value 为完整字符串。
	EventStringEnd
	// EventScalar 完整的基础标量：数字 / true / false / null，Raw 为原始词法。
	EventScalar
	// EventArrayElem 数组中一个元素完整闭合，Raw 为该元素的原始 JSON 文本。
	EventArrayElem
	// EventObjectStart / EventObjectEnd 对象容器生命周期事件。
	EventObjectStart
	EventObjectEnd
	// EventArrayStart / EventArrayEnd 数组容器生命周期事件。
	EventArrayStart
	EventArrayEnd
)

// DefaultEvents 是 Subscribe 默认订阅的事件集合：
// 字符串增量、字符串完成、标量、数组元素。
const DefaultEvents = EventStringDelta | EventStringEnd | EventScalar | EventArrayElem

// AllEvents 包含全部事件种类。
const AllEvents = EventStringDelta | EventStringEnd | EventScalar | EventArrayElem |
	EventObjectStart | EventObjectEnd | EventArrayStart | EventArrayEnd

// String 返回事件种类的可读名称（位掩码可能渲染为组合形式）。
func (k EventKind) String() string {
	if k == 0 {
		return "none"
	}
	names := []struct {
		bit EventKind
		s   string
	}{
		{EventStringDelta, "string_delta"},
		{EventStringEnd, "string_end"},
		{EventScalar, "scalar"},
		{EventArrayElem, "array_elem"},
		{EventObjectStart, "object_start"},
		{EventObjectEnd, "object_end"},
		{EventArrayStart, "array_start"},
		{EventArrayEnd, "array_end"},
	}
	var parts []string
	for _, n := range names {
		if k&n.bit != 0 {
			parts = append(parts, n.s)
		}
	}
	return strings.Join(parts, "|")
}

// Event 是一次订阅回调携带的数据。
//
// 注意：Raw 的底层数组在回调返回后可能被解析器复用，
// 需要长期持有请自行拷贝。Path / Key / Value / Delta 为独立字符串。
type Event struct {
	Kind  EventKind
	Path  string // 规范路径，如 $["users"][0]["name"]；根标量为 "$"
	Key   string // 对象成员名（数组元素与根值为空）
	Index int    // 数组下标，非数组元素为 -1
	Delta string // EventStringDelta 的增量片段
	Value string // EventStringEnd 的完整字符串
	Raw   []byte // EventScalar / EventArrayElem 的原始 JSON 字节

	// segs 是事件发生时刻的路径段，供订阅模式匹配；延迟派发的
	// pending 容器元素依赖它而非解析器当前路径。未导出，外部不可见。
	segs []PathSeg
}

// EventHandler 是事件回调。回调在 Write/Close 的调用栈内同步执行，
// 严禁在回调中再次操作同一个 Stream（会死锁）。
type EventHandler func(Event)

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

// Config 控制解析器行为。零值字段在 New 时会被替换为默认值。
type Config struct {
	// MaxDepth 是允许的容器嵌套深度，默认 10000。
	MaxDepth int
	// MaxToken 是单个词法单元（字符串/数字/字面量）的最大字节数，
	// 默认 4 MiB，用于防御恶意输入导致的无界缓冲。
	MaxToken int
	// SnapshotBudget 是快照树近似保留字节上限，默认 32 MiB；<0 表示不限。
	SnapshotBudget int64
	// MaxStringSnapshot 是快照中单个字符串的保留长度上限，默认 1 MiB；<0 不限。
	MaxStringSnapshot int
	// MaxArrayElements 是快照中单个数组保留的元素条数，默认 100000；<0 不限。
	MaxArrayElements int
}

func (c *Config) withDefaults() {
	if c.MaxDepth <= 0 {
		c.MaxDepth = 10000
	}
	if c.MaxToken <= 0 {
		c.MaxToken = 4 << 20
	}
	if c.SnapshotBudget == 0 {
		c.SnapshotBudget = 32 << 20
	}
	if c.MaxStringSnapshot == 0 {
		c.MaxStringSnapshot = 1 << 20
	}
	if c.MaxArrayElements == 0 {
		c.MaxArrayElements = 100000
	}
}

// ---------------------------------------------------------------------------
// 语法错误
// ---------------------------------------------------------------------------

// SyntaxError 描述一次解析失败。出错后 Stream 进入污染态，后续 Write
// 一律返回同一错误；已产生的事件与快照不受影响。
type SyntaxError struct {
	Offset int64 // 出错字节在整个输入流中的绝对偏移
	Reason string
}

func (e *SyntaxError) Error() string {
	return fmt.Sprintf("sjson: syntax error at byte %d: %s", e.Offset, e.Reason)
}

// Is 支持 errors.Is(err, &SyntaxError{}) 形式的判断。
func (e *SyntaxError) Is(target error) bool {
	_, ok := target.(*SyntaxError)
	return ok
}

// ---------------------------------------------------------------------------
// 内部状态
// ---------------------------------------------------------------------------

type state int

const (
	stRootValue     state = iota // 根：期待值
	stObjectOpen                 // '{' 之后，期待 '}' 或键
	stObjectKey                  // 期待键（逗号之后）
	stColon                      // 键闭合之后，期待 ':'
	stObjectValue                // ':' 之后，期待值
	stArrayOpen                  // '[' 之后，期待 ']' 或值
	stArrayComma                 // 元素之后，期待 ',' 或 ']'
	stObjectComma                // 成员值之后，期待 ',' 或 '}'
	stString                     // 字符串内容
	stStringEscape               // 反斜杠之后
	stStringUnicode              // \u 之后，收集 4 位十六进制
	stNumInt                     // 数字：负号之后，或整数部分中
	stNumInt0                    // 数字：整数部分恰好一个 0（含 -0 的 0）
	stNumFrac0                   // 数字：'.' 之后第一位
	stNumFrac                    // 数字：小数部分
	stNumExpSign                 // 数字：e/E 与可选符号之后
	stNumExp0                    // 数字：指数第一位
	stNumExp                     // 数字：指数部分
	stLit                        // true/false/null 字面量匹配中
	stDone                       // 根值完整闭合
	stError                      // 污染态
)

type frameKind int

const (
	fObject frameKind = iota
	fArray
)

// frame 是一个容器层的解析上下文。
type frame struct {
	kind       frameKind
	index      int    // 数组已开始的元素个数；对象层为 -1
	key        string // 对象层最近解析出的键名
	afterComma bool   // 数组：刚消费过逗号，下一个非空白必须是值或报错
}

// sub 是一条订阅。
type sub struct {
	pat     *Pattern
	kinds   EventKind
	handler EventHandler
}

// capture 是单个数组的元素原始字节捕获器；捕获栈 s.caps 与数组帧嵌套对齐。
//
// 每个被订阅数组拥有独立捕获器。active 标记是否正处于某个元素的字节
// 区间内：元素首字节开始时置 true，元素完整时结账并复位。元素之间的
// 空白与分隔符因 active=false 天然不进缓冲。容器元素通过 depth 跟踪
// 其内部嵌套，闭合归零时立即发出事件。
type capture struct {
	ownerFrame  int       // 拥有该捕获器的数组帧下标
	active      bool      // 是否正在记录一个元素
	depth       int       // 当前元素内部的容器嵌套深度
	buf         []byte    // 当前元素已捕获的原始字节
	segSnapshot []PathSeg // 当前元素开始时的路径段快照（用于事件）
	elemIndex   int       // 当前元素在所属数组中的下标
}

// Stream 是一个流式 JSON 解析器。
//
// 一个 Stream 顺序解析一个 JSON 文档（可用 Reset 复用）；
// 不同 Stream 之间没有任何共享可变状态，可被不同 goroutine 并发使用。
// 同一 Stream 的方法是线程安全的，内部以互斥锁串行化。
type Stream struct {
	mu sync.Mutex

	cfg Config

	// 输入与状态
	state  state
	offset int64 // 已消费的总字节数（绝对偏移）
	frames []frame
	segs   []PathSeg // 当前路径段（与 frames + 当前值对应）

	// 字符串解析
	keyMode  bool      // 当前字符串是对象键还是值
	strBuf   []byte    // 当前字符串已解码内容（值串同时用于完成事件）
	uniHex   []byte    // \uXXXX 的十六进制累积
	hiSurro  rune      // 待配对的高代理项；0 表示无
	snapStr  *snapNode // 当前值串对应的快照节点（nil 表示未保留）
	tokLen   int       // 当前 token 的原始字节计数（上限保护）
	deltaBuf []byte    // 字符串增量事件的复用后备缓冲（每个 rune 切片借用）

	// 数字 / 字面量
	numBuf  []byte
	numSt   state // 数字 FSM 当前状态
	litBuf  []byte
	litWant []byte

	// 不完整 UTF-8 续字节（跨 chunk 拼接）
	pending   []byte
	pendStart int64 // pending 首字节在流中的绝对偏移（用于错误定位）

	// 订阅与全局回调
	subs    []sub
	onEvent EventHandler

	// 快照树
	tree *snapTree

	// 数组元素捕获栈
	caps []capture

	// segPool 复用事件的路径段后备数组：事件在单次 Write 内派发完毕后
	// 归还，避免每个事件一次 make([]PathSeg)。
	segPool [][]PathSeg

	// 完成标记与错误
	done bool
	err  *SyntaxError
}

// New 创建解析器。cfg 为 nil 时使用默认配置。
func New(cfg *Config) *Stream {
	var c Config
	if cfg != nil {
		c = *cfg
	}
	c.withDefaults()
	return &Stream{
		cfg:     c,
		state:   stRootValue,
		tree:    newSnapTree(&c),
		pending: make([]byte, 0, utf8.UTFMax),
	}
}

// OnEvent 设置全局事件回调，接收所有事件种类。必须在首次 Write 前调用。
func (s *Stream) OnEvent(h EventHandler) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.onEvent = h
}

// Subscribe 增加一条路径订阅。可在写入过程中动态增加（对之后的事件生效）。
// kinds 为 0 时使用 DefaultEvents。
func (s *Stream) Subscribe(pat *Pattern, kinds EventKind, h EventHandler) {
	if pat == nil || h == nil {
		panic("sjson: Subscribe requires non-nil pattern and handler")
	}
	if kinds == 0 {
		kinds = DefaultEvents
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.subs = append(s.subs, sub{pat: pat, kinds: kinds, handler: h})
}

// Err 返回解析器当前的语法错误；未出错时为 nil。
func (s *Stream) Err() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err == nil {
		return nil
	}
	return s.err
}

// Done 报告根值是否已完整闭合。
func (s *Stream) Done() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.done
}

// Reset 清空全部解析状态，使 Stream 可用于解析新文档；配置与订阅保留。
func (s *Stream) Reset() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.resetLocked()
}

func (s *Stream) resetLocked() {
	s.state = stRootValue
	s.offset = 0
	s.frames = s.frames[:0]
	s.segs = s.segs[:0]
	s.keyMode = false
	s.strBuf = s.strBuf[:0]
	s.uniHex = s.uniHex[:0]
	s.hiSurro = 0
	s.snapStr = nil
	s.tokLen = 0
	s.numBuf = s.numBuf[:0]
	s.numSt = stRootValue
	s.litBuf = s.litBuf[:0]
	s.litWant = nil
	s.pending = s.pending[:0]
	s.pendStart = 0
	s.caps = s.caps[:0]
	s.segPool = s.segPool[:0]
	s.tree.reset()
	s.done = false
	s.err = nil
}

// ---------------------------------------------------------------------------
// 写入驱动
// ---------------------------------------------------------------------------

// Write 喂入一段输入字节。返回的 n 始终为 len(p)；err 非 nil 时
// 解析器进入污染态，错误中携带绝对字节偏移。
func (s *Stream) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.err != nil {
		return len(p), s.err
	}

	var events []Event
	for i := 0; i < len(p); i++ {
		s.feedByte(p[i], &events)
		if s.err != nil {
			break
		}
	}
	for _, ev := range events {
		s.dispatch(ev)
		s.recycleEventSegs(ev)
	}
	if s.err != nil {
		return len(p), s.err
	}
	return len(p), nil
}

func (s *Stream) fail(off int64, reason string) {
	if s.err == nil {
		s.err = &SyntaxError{Offset: off, Reason: reason}
		s.state = stError
	}
}

// ---------------------------------------------------------------------------
// 事件派发
// ---------------------------------------------------------------------------

func (s *Stream) dispatch(ev Event) {
	if s.onEvent != nil {
		s.onEvent(ev)
	}
	for _, sub := range s.subs {
		if sub.kinds&ev.Kind != 0 && sub.pat.match(ev.segs) {
			sub.handler(ev)
		}
	}
}

// emit 构造路径并登记一个事件。
func (s *Stream) emit(kind EventKind, delta, value string, raw []byte, key string, index int, events *[]Event) {
	s.emitAt(kind, delta, value, raw, key, index, s.segs, events)
}

// hasListeners 报告是否存在任何事件接收方。无接收方时跳过事件构造、
// 路径渲染与切片拷贝，让纯快照解析走零事件分配的快路径。
func (s *Stream) hasListeners() bool {
	return s.onEvent != nil || len(s.subs) > 0
}

// emitAt 使用显式路径段登记事件。segs 会被深拷贝：事件可能在同一次
// Write 中缓存到切片末尾稍后派发，而解析器的 s.segs 后备数组会被后续
// 压栈复用，若直接引用会导致所有事件路径被串改。
func (s *Stream) emitAt(kind EventKind, delta, value string, raw []byte, key string, index int, segs []PathSeg, events *[]Event) {
	if !s.hasListeners() {
		return
	}
	var segsCopy []PathSeg
	if len(segs) > 0 {
		// 从池取一个容量足够的后备数组，降低高频事件的堆分配。
		if n := len(s.segPool); n > 0 {
			segsCopy = s.segPool[n-1][:0]
			s.segPool = s.segPool[:n-1]
		}
		if cap(segsCopy) < len(segs) {
			segsCopy = make([]PathSeg, 0, len(segs))
		}
		segsCopy = append(segsCopy, segs...)
	}
	*events = append(*events, Event{
		Kind:  kind,
		Path:  pathString(segs),
		Key:   key,
		Index: index,
		Delta: delta,
		Value: value,
		Raw:   raw,
		segs:  segsCopy,
	})
}

// recycleEventSegs 在事件派发后归还其路径段后备数组到池。
// 池上限防止异常高频 / 超深路径下无界增长，超出的切片交给 GC。
func (s *Stream) recycleEventSegs(ev Event) {
	if cap(ev.segs) > 0 && len(s.segPool) < 64 {
		s.segPool = append(s.segPool, ev.segs[:0])
	}
}

// ---------------------------------------------------------------------------
// 路径与容器帧
// ---------------------------------------------------------------------------

func (s *Stream) curFrame() *frame {
	if len(s.frames) == 0 {
		return nil
	}
	return &s.frames[len(s.frames)-1]
}

// pushValueSeg 在一个新值开始时压入路径段。
// 根值没有路径段（pathString 对空段列表渲染为 "$"）。
func (s *Stream) pushValueSeg() {
	f := s.curFrame()
	if f == nil {
		return
	}
	// f.index 是“已开始的元素个数”，当前元素下标为 index-1。
	if f.kind == fArray {
		s.segs = append(s.segs, PathSeg{Kind: SegArray, Index: f.index - 1})
	} else {
		s.segs = append(s.segs, PathSeg{Kind: SegObject, Key: f.key})
	}
}

func (s *Stream) popValueSeg() {
	if len(s.segs) > 0 {
		s.segs = s.segs[:len(s.segs)-1]
	}
}

func (s *Stream) curKeyAndIndex() (string, int) {
	f := s.curFrame()
	if f == nil {
		return "", -1
	}
	if f.kind == fArray {
		return "", f.index
	}
	return f.key, -1
}

// ---------------------------------------------------------------------------
// 数组元素捕获
// ---------------------------------------------------------------------------

// wantCapture 判断即将打开的数组是否需要为元素订阅保留原始字节。
func (s *Stream) wantCapture() bool {
	if s.onEvent != nil {
		return true
	}
	for _, sub := range s.subs {
		if sub.kinds&EventArrayElem != 0 && sub.pat.matchPrefix(s.segs) {
			return true
		}
	}
	return false
}

// captureByte 把字节追加到所有处于元素区间（active）的捕获器。
// 嵌套数组各自持有捕获器，因此内层元素的字节会同时进入内层捕获器
// （作为自己的元素）与外层捕获器（作为外层元素文本的一部分）。
func (s *Stream) captureByte(b byte) {
	for i := range s.caps {
		if s.caps[i].active {
			s.caps[i].buf = append(s.caps[i].buf, b)
		}
	}
}

// beginCaptureElement 在数组元素的第一个值字节到来时打开其捕获器的
// 元素区间，并立即记入首字节（它在状态机处理前已到达，否则会丢失）。
// elemIndex 是该元素在所属数组中的下标；路径段快照在 beginValue
// 压入元素段之后由 snapshotCaptureSegs 完成。
func (s *Stream) beginCaptureElement(frameIdx, elemIndex int, first byte) {
	for i := range s.caps {
		if s.caps[i].ownerFrame == frameIdx {
			c := &s.caps[i]
			c.active = true
			c.depth = 0
			c.elemIndex = elemIndex
			c.buf = c.buf[:0]
			c.buf = append(c.buf, first)
			return
		}
	}
}

// snapshotCaptureSegs 在元素路径段就绪后，为对应捕获器保存路径快照。
// 必须分配全新切片：复用旧底层数组会与 s.segs 的后备数组别名，
// 导致后续路径压栈串改已保存的快照。
func (s *Stream) snapshotCaptureSegs(frameIdx int) {
	for i := range s.caps {
		if s.caps[i].ownerFrame == frameIdx && s.caps[i].active {
			snap := make([]PathSeg, len(s.segs))
			copy(snap, s.segs)
			s.caps[i].segSnapshot = snap
			return
		}
	}
}

// ---------------------------------------------------------------------------
// 字节级状态机
// ---------------------------------------------------------------------------

func (s *Stream) feedByte(b byte, events *[]Event) {
	s.offset++
	// 标量元素遇到分隔字节时，先于捕获关闭区间，确保分隔符不进元素缓冲。
	if s.isScalarDelimiter(b) {
		s.suspendScalarCapture(events)
	}
	s.captureByte(b)

	switch s.state {
	case stRootValue:
		s.beginValue(b, events)
	case stObjectOpen, stObjectKey:
		s.feedObjectHead(b, events)
	case stColon:
		if b == ':' {
			s.state = stObjectValue
		} else if !isSpace(b) {
			s.fail(s.offset-1, "expected ':' after object key")
		}
	case stObjectValue:
		s.beginValue(b, events)
	case stArrayOpen:
		s.beginArrayValue(b, events)
	case stObjectComma:
		switch {
		case isSpace(b):
		case b == ',':
			s.state = stObjectKey
		case b == '}':
			s.closeObject(events)
		default:
			s.fail(s.offset-1, "expected ',' or '}' in object")
		}
	case stArrayComma:
		switch {
		case isSpace(b):
		case b == ',':
			if f := s.curFrame(); f != nil {
				f.afterComma = true
			}
			s.state = stArrayOpen
		case b == ']':
			if f := s.curFrame(); f != nil && f.afterComma {
				s.fail(s.offset-1, "trailing comma in array")
				return
			}
			s.closeArray(events)
		default:
			s.fail(s.offset-1, "expected ',' or ']' in array")
		}
	case stString:
		s.feedString(b, events)
	case stStringEscape:
		s.feedEscape(b, events)
	case stStringUnicode:
		s.feedUnicode(b, events)
	case stLit:
		s.feedLiteral(b, events)
	case stNumInt, stNumInt0, stNumFrac0, stNumFrac, stNumExpSign, stNumExp0, stNumExp:
		s.feedNumber(b, events)
	case stDone:
		if !isSpace(b) {
			s.fail(s.offset-1, "unexpected trailing data after root value")
		}
	case stError:
		// 污染态：Write 入口已拦截。
	}
}

func isSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\n' || b == '\r'
}

// beginValue 处理“期待一个值”的位置上的字节。
func (s *Stream) beginValue(b byte, events *[]Event) {
	if isSpace(b) {
		return
	}
	s.pushValueSeg()
	switch {
	case b == '{':
		s.openContainer(fObject, events)
	case b == '[':
		s.openContainer(fArray, events)
	case b == '"':
		s.keyMode = false
		s.startString(events)
	case b == '-' || (b >= '0' && b <= '9'):
		s.startNumber(b)
	case b == 't' || b == 'f' || b == 'n':
		s.startLiteral(b)
	default:
		s.popValueSeg()
		s.fail(s.offset-1, "expected JSON value")
	}
}

// beginArrayValue 是数组开括号之后的首位值处理（含空数组与尾随逗号判断）。
func (s *Stream) beginArrayValue(b byte, events *[]Event) {
	if isSpace(b) {
		return
	}
	f := s.curFrame()
	if b == ']' {
		if f != nil && f.afterComma {
			s.fail(s.offset-1, "trailing comma in array")
			return
		}
		s.closeArray(events)
		return
	}
	// f.index 表示“下一个元素下标”（数组打开时为 0）。取值后自增。
	if f != nil && f.kind == fArray {
		elemIdx := f.index
		f.index++
		f.afterComma = false
		s.beginCaptureElement(len(s.frames)-1, elemIdx, b)
	}
	s.beginValue(b, events)
	// beginValue 已压入元素自身的路径段，此刻快照才包含完整元素路径。
	if f != nil && f.kind == fArray {
		s.snapshotCaptureSegs(len(s.frames) - 1)
	}
}

func (s *Stream) openContainer(kind frameKind, events *[]Event) {
	if len(s.frames) >= s.cfg.MaxDepth {
		s.fail(s.offset-1, "max nesting depth exceeded")
		return
	}
	key, index := s.curKeyAndIndex()
	if kind == fObject {
		s.tree.openObject(key)
		s.emit(EventObjectStart, "", "", nil, key, index, events)
		// 对象在任一已激活的元素区间内打开：这些捕获器的元素深度 +1。
		for i := range s.caps {
			if s.caps[i].active {
				s.caps[i].depth++
			}
		}
	} else {
		s.tree.openArray(key)
		s.emit(EventArrayStart, "", "", nil, key, index, events)
		// 新数组自身若被元素订阅，则建立独立捕获器（无论是否嵌套）。
		if s.wantCapture() {
			s.caps = append(s.caps, capture{ownerFrame: len(s.frames)})
		}
		// 该数组作为外层数组的元素打开：外层激活捕获器深度 +1，
		// 并把 '[' 字节计入其元素缓冲（新捕获器此刻尚非 active）。
		for i := range s.caps {
			c := &s.caps[i]
			if c.ownerFrame != len(s.frames) && c.active {
				c.depth++
			}
		}
	}
	s.frames = append(s.frames, frame{kind: kind, index: -1})
	if kind == fArray {
		s.frames[len(s.frames)-1].index = 0
		s.state = stArrayOpen
	} else {
		s.state = stObjectOpen
	}
	// 容器作为数组元素打开时，其外层数组捕获器在容器压帧前已激活，
	// 但那时元素路径段刚由 pushValueSeg 压入。这里用完整 segs 重拍快照，
	// 确保包含父链（如 $["items"][3] 而非仅 [3]）。
	if parent := s.parentArrayFrameBefore(kind); parent >= 0 {
		s.snapshotCaptureSegs(parent)
	}
}

// parentArrayFrameBefore 返回当前值所属的父数组帧下标（若有），否则 -1。
// 调用时新容器帧已压入，故父帧为倒数第二层且需为数组。
func (s *Stream) parentArrayFrameBefore(kind frameKind) int {
	n := len(s.frames)
	if n < 2 {
		return -1
	}
	parentIdx := n - 2
	if s.frames[parentIdx].kind != fArray {
		return -1
	}
	return parentIdx
}

// feedObjectHead 处理对象内期待键 / 闭合括号的位置。
func (s *Stream) feedObjectHead(b byte, events *[]Event) {
	if isSpace(b) {
		return
	}
	switch b {
	case '}':
		if s.state == stObjectKey {
			s.fail(s.offset-1, "trailing comma in object")
			return
		}
		s.closeObject(events)
	case '"':
		s.keyMode = true
		s.startString(events)
	default:
		s.fail(s.offset-1, "expected object key or '}'")
	}
}

func (s *Stream) closeObject(events *[]Event) {
	if len(s.frames) == 0 || s.frames[len(s.frames)-1].kind != fObject {
		s.fail(s.offset-1, "unexpected '}'")
		return
	}
	key, index := s.curKeyAndIndex()
	// End 事件在弹出帧 / 路径段之前发出，使其携带容器自身的完整路径。
	s.emit(EventObjectEnd, "", "", nil, key, index, events)
	s.frames = s.frames[:len(s.frames)-1]
	s.tree.closeContainer()
	s.popValueSeg()
	// '}' 已计入相关捕获缓冲；对把该对象作为元素的外层捕获器递减深度，
	// 归零时元素完整，立即发出事件。
	s.decCaptureDepth(events)
	s.afterContainerClose(events)
}

func (s *Stream) closeArray(events *[]Event) {
	if len(s.frames) == 0 || s.frames[len(s.frames)-1].kind != fArray {
		s.fail(s.offset-1, "unexpected ']'")
		return
	}
	key, index := s.curKeyAndIndex()
	closingFrameIdx := len(s.frames) - 1
	capIdx := s.findCapture(closingFrameIdx)
	// End 事件在弹出帧 / 路径段之前发出，携带数组自身的完整路径。
	s.emit(EventArrayEnd, "", "", nil, key, index, events)
	s.frames = s.frames[:len(s.frames)-1]
	s.tree.closeContainer()
	s.popValueSeg()
	// 先处理外层捕获（该数组可能是外层数组的一个元素）。
	s.decCaptureDepth(events)
	// 再移除该数组自身的捕获器。
	if capIdx >= 0 {
		s.caps = append(s.caps[:capIdx], s.caps[capIdx+1:]...)
	}
	s.afterContainerClose(events)
}

// findCapture 返回指定数组帧对应的捕获器下标，不存在返回 -1。
func (s *Stream) findCapture(frameIdx int) int {
	for i := range s.caps {
		if s.caps[i].ownerFrame == frameIdx {
			return i
		}
	}
	return -1
}

// decCaptureDepth 对所有“把当前闭合容器作为元素”的激活捕获器递减深度，
// 深度归零表示对应元素完整，立即发出其元素事件。事件按捕获栈由内而外
// 的顺序产生，符合内层元素先于外层元素完成的实际语法顺序。
func (s *Stream) decCaptureDepth(events *[]Event) {
	for i := range s.caps {
		c := &s.caps[i]
		if c.active && c.depth > 0 {
			c.depth--
			if c.depth == 0 {
				s.emitCaptureElement(i, events)
			}
		}
	}
}

// afterContainerClose 处理容器闭合后的语法状态。
func (s *Stream) afterContainerClose(events *[]Event) {
	if len(s.frames) > 0 && s.frames[len(s.frames)-1].kind == fArray {
		s.state = stArrayComma
		return
	}
	if len(s.frames) > 0 {
		s.state = stObjectComma
		return
	}
	s.state = stDone
	s.done = true
}

// suspendScalarCapture 在标量元素的分隔字节进入前，结账所有 depth==0
// 的激活捕获器，使随后的分隔字节（',' / ']' / '}' / 空白）不进入缓冲。
func (s *Stream) suspendScalarCapture(events *[]Event) {
	for i := range s.caps {
		c := &s.caps[i]
		if c.active && c.depth == 0 {
			s.emitCaptureElement(i, events)
		}
	}
}

// isScalarDelimiter 判断字节是否为可终结数字 / 字面量 token 的分隔符。
// 字符串不经过这里：其闭合引号属于元素文本，由 finishString 收口。
func (s *Stream) isScalarDelimiter(b byte) bool {
	switch s.state {
	case stNumInt, stNumInt0, stNumFrac0, stNumFrac, stNumExpSign, stNumExp0, stNumExp, stLit:
		return isSpace(b) || b == ',' || b == ']' || b == '}'
	default:
		return false
	}
}

// emitCaptureElement 发出指定捕获器当前元素的完成事件并复位其元素区间。
// 下标取捕获器记录的 elemIndex；容器元素在其打开瞬间快照，可能尚未含
// 末位元素段，这里用 elemIndex 兜底补齐路径。
func (s *Stream) emitCaptureElement(capIdx int, events *[]Event) {
	c := &s.caps[capIdx]
	if !c.active {
		return
	}
	raw := c.buf
	segs := append([]PathSeg(nil), c.segSnapshot...)
	idx := c.elemIndex
	if idx >= 0 && (len(segs) == 0 || !segs[len(segs)-1].IsIndex()) {
		segs = append(segs, PathSeg{Kind: SegArray, Index: idx})
	}
	c.active = false
	c.depth = 0
	c.buf = nil
	c.segSnapshot = nil
	s.emitAt(EventArrayElem, "", "", raw, "", idx, segs, events)
}

// ---------------------------------------------------------------------------
// 字符串
// ---------------------------------------------------------------------------

func (s *Stream) startString(events *[]Event) {
	s.state = stString
	s.strBuf = s.strBuf[:0]
	s.uniHex = s.uniHex[:0]
	s.hiSurro = 0
	s.tokLen = 1 // 计入引号
	s.snapStr = nil
	if !s.keyMode {
		key, _ := s.curKeyAndIndex()
		s.snapStr = s.tree.beginString(key)
	}
}

func (s *Stream) feedString(b byte, events *[]Event) {
	s.tokLen++
	if s.tokLen > s.cfg.MaxToken {
		s.fail(s.offset-1, "token exceeds MaxToken limit")
		return
	}
	switch {
	case b == '"':
		s.finishString(events)
	case b == '\\':
		s.state = stStringEscape
	case b < 0x20:
		s.fail(s.offset-1, "unescaped control character in string")
	case b < 0x80:
		// 普通字符终结了待配对的高代理项：先按替换字符兜底，保证顺序正确。
		s.flushHighSurrogate(events)
		s.emitRune([]byte{b}, rune(b), events) // ASCII 快速路径
	default:
		// 多字节 UTF-8：收齐整个序列后再发射，天然支持跨 chunk 切分。
		s.flushHighSurrogate(events)
		if len(s.pending) == 0 {
			s.pendStart = s.offset - 1
			want := utf8Len(b)
			if want == 0 {
				s.fail(s.offset-1, "invalid utf-8 leading byte")
				return
			}
			s.pending = append(s.pending[:0], b)
		} else {
			s.feedStringCont(b, events)
		}
	}
}

// flushHighSurrogate 把待配对的高代理项按替换字符输出并清除，
// 在普通字符或字符串闭合打断代理对时调用，保证替换字符出现在正确位置。
func (s *Stream) flushHighSurrogate(events *[]Event) {
	if s.hiSurro != 0 {
		var buf [3]byte
		n := utf8.EncodeRune(buf[:], utf8.RuneError)
		s.emitRune(buf[:n], utf8.RuneError, events)
		s.hiSurro = 0
	}
}

// feedStringCont 收集多字节 UTF-8 的续字节，序列完整后一次性发射。
func (s *Stream) feedStringCont(b byte, events *[]Event) {
	s.pending = append(s.pending, b)
	want := utf8Len(s.pending[0])
	if want == 0 {
		s.fail(s.pendStart, "invalid utf-8 leading byte")
		return
	}
	if len(s.pending) < want {
		return // 等待后续 chunk 的续字节
	}
	r, size := utf8.DecodeRune(s.pending)
	if r == utf8.RuneError && size <= 1 {
		s.fail(s.pendStart, "invalid utf-8 sequence")
		return
	}
	// 复用 pending 的后备数组，避免每个多字节 rune 一次堆分配。
	seq := s.pending[:size]
	s.pending = s.pending[size:]
	s.emitRune(seq, r, events)
}

// hasDeltaListeners 报告是否有人订阅字符串增量事件。没有时跳过逐 rune
// 的事件构造（字符串内容仍完整累积，StringEnd 不受影响）。
func (s *Stream) hasDeltaListeners() bool {
	if s.onEvent != nil {
		return true
	}
	for i := range s.subs {
		if s.subs[i].kinds&EventStringDelta != 0 {
			return true
		}
	}
	return false
}

// emitRune 把一个已解码的完整 rune（以合法 UTF-8 字节表示）追加到
// 当前字符串，并在值串场景下产生增量事件与快照更新。
func (s *Stream) emitRune(seq []byte, r rune, events *[]Event) {
	if s.keyMode {
		s.strBuf = append(s.strBuf, seq...)
		return
	}
	s.strBuf = append(s.strBuf, seq...)
	if s.snapStr != nil {
		s.tree.appendStringDelta(s.snapStr, seq)
	}
	if !s.hasDeltaListeners() {
		return
	}
	// 事件在本次 Write 内同步派发，deltaBuf 可跨 rune 复用：每次只保留
	// 当前 rune 的副本，避免逐 rune 向运行时申请新字符串后备内存。
	s.deltaBuf = append(s.deltaBuf[:0], seq...)
	key, index := s.curKeyAndIndex()
	s.emit(EventStringDelta, string(s.deltaBuf), "", nil, key, index, events)
}

func (s *Stream) finishString(events *[]Event) {
	if len(s.pending) > 0 {
		s.fail(s.pendStart, "invalid utf-8 sequence at end of string")
		return
	}
	// 高代理后直接闭合：按替换字符兜底，保证输出始终是合法 UTF-8。
	s.flushHighSurrogate(events)
	if s.keyMode {
		f := s.curFrame()
		if f == nil || f.kind != fObject {
			s.fail(s.offset-1, "string key outside object")
			return
		}
		f.key = string(s.strBuf)
		s.state = stColon
		return
	}
	key, index := s.curKeyAndIndex()
	s.tree.endString(s.snapStr)
	s.emit(EventStringEnd, "", string(s.strBuf), nil, key, index, events)
	s.afterScalar(events)
}

// feedEscape 处理反斜杠后的一个字节。
func (s *Stream) feedEscape(b byte, events *[]Event) {
	s.tokLen++
	if s.tokLen > s.cfg.MaxToken {
		s.fail(s.offset-1, "token exceeds MaxToken limit")
		return
	}
	switch b {
	case '"':
		s.emitRune([]byte{'"'}, '"', events)
		s.state = stString
	case '\\':
		s.emitRune([]byte{'\\'}, '\\', events)
		s.state = stString
	case '/':
		s.emitRune([]byte{'/'}, '/', events)
		s.state = stString
	case 'b':
		s.emitRune([]byte{0x08}, 0x08, events)
		s.state = stString
	case 'f':
		s.emitRune([]byte{0x0C}, 0x0C, events)
		s.state = stString
	case 'n':
		s.emitRune([]byte{'\n'}, '\n', events)
		s.state = stString
	case 'r':
		s.emitRune([]byte{'\r'}, '\r', events)
		s.state = stString
	case 't':
		s.emitRune([]byte{'\t'}, '\t', events)
		s.state = stString
	case 'u':
		s.uniHex = s.uniHex[:0]
		s.state = stStringUnicode
	default:
		s.fail(s.offset-1, "invalid escape sequence")
	}
}

// feedUnicode 收集 \u 后的 4 位十六进制数字，并处理代理对。
func (s *Stream) feedUnicode(b byte, events *[]Event) {
	s.tokLen++
	if s.tokLen > s.cfg.MaxToken {
		s.fail(s.offset-1, "token exceeds MaxToken limit")
		return
	}
	if !isHex(b) {
		s.fail(s.offset-1, "invalid unicode escape hex digit")
		return
	}
	s.uniHex = append(s.uniHex, b)
	if len(s.uniHex) < 4 {
		return
	}
	r := rune(hex4(s.uniHex))
	s.uniHex = s.uniHex[:0]
	s.state = stString

	if isHighSurrogate(r) {
		if s.hiSurro != 0 {
			s.emitRune(utf8RuneErrorBytes(), utf8.RuneError, events)
		}
		s.hiSurro = r
		return
	}
	if isLowSurrogate(r) {
		if s.hiSurro == 0 {
			// 孤立低代理：替换字符兜底，保证输出始终是合法 UTF-8。
			s.emitRune(utf8RuneErrorBytes(), utf8.RuneError, events)
			return
		}
		combined := utf16.DecodeRune(s.hiSurro, r)
		s.hiSurro = 0
		var buf [4]byte
		n := utf8.EncodeRune(buf[:], combined)
		s.emitRune(buf[:n], combined, events)
		return
	}
	// 普通 BMP 字符打断待配对高代理：先冲刷替换字符。
	s.flushHighSurrogate(events)
	var buf [4]byte
	n := utf8.EncodeRune(buf[:], r)
	s.emitRune(buf[:n], r, events)
}

// ---------------------------------------------------------------------------
// 数字（严格 FSM，覆盖科学计数法，任意切分安全）
// ---------------------------------------------------------------------------

func (s *Stream) startNumber(b byte) {
	s.numBuf = s.numBuf[:0]
	s.numBuf = append(s.numBuf, b)
	s.tokLen = 1
	if b == '0' {
		s.numSt = stNumInt0
	} else {
		// '-' 或 1..9：统一进入整数态，由转移表约束后续合法性。
		s.numSt = stNumInt
	}
	s.state = s.numSt
}

func (s *Stream) feedNumber(b byte, events *[]Event) {
	// 分隔符（空白 / 结构字符）意味着数字结束；当前字节不属数字本身，
	// 直接驱动后续语法状态，不经过 captureByte（在调用处已统一捕获，
	// 但捕获的是元素原始文本，分隔符本就该并入——这里无需回退）。
	if isSpace(b) || b == ',' || b == ']' || b == '}' {
		// 捕获已在 feedByte 入口挂起，分隔字节不会进入元素缓冲。
		s.finishNumber(events)
		if s.err != nil {
			return
		}
		s.handleDelimiter(b, events)
		return
	}
	s.tokLen++
	if s.tokLen > s.cfg.MaxToken {
		s.fail(s.offset-1, "token exceeds MaxToken limit")
		return
	}
	ok, next := s.numberTransition(b)
	if !ok {
		s.fail(s.offset-1, "invalid number literal")
		return
	}
	s.numBuf = append(s.numBuf, b)
	s.numSt = next
	s.state = next
}

// numberTransition 是数字 FSM 的转移表逻辑。
func (s *Stream) numberTransition(b byte) (bool, state) {
	digit := b >= '0' && b <= '9'
	switch s.numSt {
	case stNumInt: // 负号之后，或非零整数部分中
		if digit {
			// 负号后的首位 0 进入 int0（禁止 012 这种前导零）。
			if len(s.numBuf) == 1 && s.numBuf[0] == '-' && b == '0' {
				return true, stNumInt0
			}
			return true, stNumInt
		}
		if b == '.' && hasDigit(s.numBuf) {
			return true, stNumFrac0
		}
		if (b == 'e' || b == 'E') && hasDigit(s.numBuf) {
			return true, stNumExpSign
		}
	case stNumInt0: // 整数部分恰好一个 0
		if b == '.' {
			return true, stNumFrac0
		}
		if b == 'e' || b == 'E' {
			return true, stNumExpSign
		}
	case stNumFrac0: // 小数点后期待至少一位
		if digit {
			return true, stNumFrac
		}
	case stNumFrac:
		if digit {
			return true, stNumFrac
		}
		if b == 'e' || b == 'E' {
			return true, stNumExpSign
		}
	case stNumExpSign: // 刚读到 e/E，可选指数符号之后期待指数首位
		if digit {
			return true, stNumExp0
		}
		if b == '+' || b == '-' {
			return true, stNumExpSign // 消费符号，仍期待指数首位
		}
	case stNumExp0: // 指数第一位之后
		if digit {
			return true, stNumExp
		}
	case stNumExp:
		if digit {
			return true, stNumExp
		}
	}
	return false, s.numSt
}

func hasDigit(b []byte) bool {
	for _, c := range b {
		if c >= '0' && c <= '9' {
			return true
		}
	}
	return false
}

func (s *Stream) finishNumber(events *[]Event) {
	switch s.numSt {
	case stNumInt, stNumInt0, stNumFrac, stNumExp0, stNumExp:
	default:
		s.fail(s.offset, "unterminated or invalid number")
		return
	}
	raw := append([]byte(nil), s.numBuf...)
	key, index := s.curKeyAndIndex()
	s.tree.addScalar(nNumber, raw, key)
	s.emit(EventScalar, "", "", raw, key, index, events)
	s.numBuf = s.numBuf[:0]
	s.afterScalar(events)
}

// handleDelimiter 在标量结束后直接消费分隔字节（不重放 feedByte，
// 避免重复计数）。元素事件已在 afterScalar 中发出、捕获区间已关闭，
// 故分隔字节不会进入元素缓冲。
func (s *Stream) handleDelimiter(b byte, events *[]Event) {
	if isSpace(b) {
		return // 根标量已在 afterScalar 中置为 stDone。
	}
	f := s.curFrame()
	switch {
	case f == nil:
		s.fail(s.offset-1, "unexpected trailing data after root value")
	case f.kind == fArray:
		if b == ',' {
			f.afterComma = true
			s.state = stArrayOpen
		} else if b == ']' {
			s.closeArray(events)
		}
	case f.kind == fObject:
		if b == ',' {
			s.state = stObjectKey
		} else if b == '}' {
			s.closeObject(events)
		}
	}
}

// ---------------------------------------------------------------------------
// 字面量 true / false / null
// ---------------------------------------------------------------------------

var (
	litTrue  = []byte("true")
	litFalse = []byte("false")
	litNull  = []byte("null")
)

func (s *Stream) startLiteral(b byte) {
	switch b {
	case 't':
		s.litWant = litTrue
	case 'f':
		s.litWant = litFalse
	case 'n':
		s.litWant = litNull
	default:
		s.fail(s.offset-1, "invalid literal")
		return
	}
	s.litBuf = s.litBuf[:0]
	s.litBuf = append(s.litBuf, b)
	s.tokLen = 1
	s.state = stLit
}

func (s *Stream) feedLiteral(b byte, events *[]Event) {
	if isSpace(b) || b == ',' || b == ']' || b == '}' {
		if string(s.litBuf) != string(s.litWant) {
			s.fail(s.offset-1, "invalid literal")
			return
		}
		s.finishLiteral(events)
		if s.err != nil {
			return
		}
		s.handleDelimiter(b, events)
		return
	}
	s.tokLen++
	if s.tokLen > s.cfg.MaxToken {
		s.fail(s.offset-1, "token exceeds MaxToken limit")
		return
	}
	if len(s.litBuf) >= len(s.litWant) || s.litWant[len(s.litBuf)] != b {
		s.fail(s.offset-1, "invalid literal")
		return
	}
	s.litBuf = append(s.litBuf, b)
}

func (s *Stream) finishLiteral(events *[]Event) {
	raw := append([]byte(nil), s.litBuf...)
	kind := nNull
	switch string(raw) {
	case "true", "false":
		kind = nBool
	case "null":
		kind = nNull
	default:
		s.fail(s.offset, "invalid literal")
		return
	}
	key, index := s.curKeyAndIndex()
	s.tree.addScalar(kind, raw, key)
	s.emit(EventScalar, "", "", raw, key, index, events)
	s.litBuf = s.litBuf[:0]
	s.litWant = nil
	s.afterScalar(events)
}

// afterScalar 是标量（字符串 / 数字 / 字面量）闭合后的统一收口，
// 负责语法状态转移。数字与字面量的元素事件已在分隔字节处由
// suspendScalarCapture 提前发出；字符串在这里补发（其闭合引号需保留
// 在元素文本中，不能提前挂起）。
func (s *Stream) afterScalar(events *[]Event) {
	f := s.curFrame()
	if f == nil {
		s.popValueSeg()
		s.state = stDone
		s.done = true
		return
	}
	if f.kind == fArray {
		// 字符串元素：此刻捕获仍 active，发出事件；数字/字面量已结账，幂等。
		s.suspendScalarCapture(events)
		s.popValueSeg()
		s.state = stArrayComma
		return
	}
	s.popValueSeg()
	s.state = stObjectComma
}

// ---------------------------------------------------------------------------
// 快照与关闭
// ---------------------------------------------------------------------------

// Snapshot 返回当前已解析部分的合法结构快照，可在流传输中途任意时刻调用。
func (s *Stream) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.tree.snapshot(s.done && s.err == nil)
}

// Close 声明流结束。若文档未完整闭合，返回 *SyntaxError（Reason 为
// unexpected end of input），但快照仍可正常获取，包含全部已解析部分。
func (s *Stream) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return s.err
	}
	if s.done {
		return nil
	}
	var events []Event
	// 根标量在流末尾没有分隔符触发收口：若处于合法结束态则正常完成。
	if s.frames == nil || len(s.frames) == 0 {
		switch s.state {
		case stNumInt, stNumInt0, stNumFrac, stNumExp0, stNumExp:
			s.finishNumber(&events)
		case stLit:
			if string(s.litBuf) == string(s.litWant) {
				s.finishLiteral(&events)
			}
		}
		for _, ev := range events {
			s.dispatch(ev)
		}
		if s.done {
			return nil
		}
	}
	switch s.state {
	case stString, stStringEscape, stStringUnicode:
		s.fail(s.offset, "unexpected end of input: unterminated string")
	case stNumInt, stNumInt0, stNumFrac0, stNumFrac, stNumExpSign, stNumExp0, stNumExp, stLit:
		s.fail(s.offset, "unexpected end of input: unterminated value")
	case stRootValue:
		// 空输入：root 为 nil，快照序列化为 null，不视为污染错误。
	default:
		s.fail(s.offset, "unexpected end of input: unclosed container")
	}
	if s.err != nil {
		return s.err
	}
	return nil
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

func utf8Len(b byte) int {
	switch {
	case b < 0x80:
		return 1
	case b&0xE0 == 0xC0:
		return 2
	case b&0xF0 == 0xE0:
		return 3
	case b&0xF8 == 0xF0:
		return 4
	default:
		return 0
	}
}

func isHex(b byte) bool {
	return (b >= '0' && b <= '9') || (b >= 'a' && b <= 'f') || (b >= 'A' && b <= 'F')
}

// UTF-16 代理项区间（unicode/utf16 未直接导出高低判断函数）。
func isHighSurrogate(r rune) bool { return 0xD800 <= r && r <= 0xDBFF }
func isLowSurrogate(r rune) bool  { return 0xDC00 <= r && r <= 0xDFFF }

func hex4(b []byte) uint16 {
	var v uint16
	for _, c := range b {
		v <<= 4
		switch {
		case c >= '0' && c <= '9':
			v |= uint16(c - '0')
		case c >= 'a' && c <= 'f':
			v |= uint16(c-'a') + 10
		default:
			v |= uint16(c-'A') + 10
		}
	}
	return v
}

func utf8RuneErrorBytes() []byte {
	var buf [3]byte
	n := utf8.EncodeRune(buf[:], utf8.RuneError)
	return buf[:n]
}
