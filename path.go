package sjson

// path.go 负责路径表示、订阅模式的编译与匹配。
//
// 模式语法（JSONPath 的实用子集），均以 '$' 开头：
//
//	$.foo.bar          点号键名（点号后的键名仅允许标识符字符，其他写法用括号形式）
//	$["foo"]["bar"]    括号键名，支持任意 Unicode 字符与转义（\" 与 \\）
//	$[0]               数组下标（十进制，不允许前导 0）
//	$[*]               单层通配：匹配任意对象键或数组下标
//	$.data[*].name     组合使用
//	$..name            递归下降：'.' 后的 name 出现在任意深度都算命中（等价 $..name）
//	$..[*]             递归通配
//
// 模式编译后不可变，可被多个 Stream 并发共享。

import (
	"errors"
	"fmt"
	"strconv"
)

// SegKind 区分路径段属于对象成员还是数组元素。
type SegKind int

const (
	SegObject SegKind = iota // 对象键段
	SegArray                 // 数组下标段
)

// PathSeg 是当前解析位置路径上的一段。
type PathSeg struct {
	Kind  SegKind
	Key   string
	Index int
}

// IsIndex 报告该段是否为数组下标段。
func (s PathSeg) IsIndex() bool { return s.Kind == SegArray }

func (s PathSeg) String() string {
	if s.IsIndex() {
		return "[" + strconv.Itoa(s.Index) + "]"
	}
	return "[" + strconv.Quote(s.Key) + "]"
}

// pathString 将段列表渲染为规范的 $["a"][0] 形式，用于事件中的 Path 字段。
// 全程只分配一次结果切片，避免逐段 strconv.Quote/Itoa 的中间分配。
func pathString(segs []PathSeg) string {
	if len(segs) == 0 {
		return "$"
	}
	b := make([]byte, 0, 8+len(segs)*10)
	b = append(b, '$')
	for _, seg := range segs {
		b = append(b, '[')
		if seg.IsIndex() {
			b = strconv.AppendInt(b, int64(seg.Index), 10)
		} else {
			b = strconv.AppendQuote(b, seg.Key)
		}
		b = append(b, ']')
	}
	return string(b)
}

// segKind 是模式段的种类。
type segKind int

const (
	segName  segKind = iota // 指定对象键
	segIndex                // 指定数组下标
	segAny                  // 单层通配 *
	segRec                  // 递归下降 ..（匹配 0..n 个实际段）
)

// patternSeg 是编译后的模式段。
type patternSeg struct {
	kind  segKind
	key   string
	index int
}

// Pattern 是编译后的不可变订阅模式，可复用、可并发共享。
type Pattern struct {
	raw    string
	seg    []patternSeg
	hasRec bool // 是否含递归下降段，决定走快速线性匹配还是回溯匹配
}

// CompilePattern 编译一个路径模式。非法语法返回错误。
func CompilePattern(expr string) (*Pattern, error) {
	p := &Pattern{raw: expr}
	i := 0
	n := len(expr)
	if n == 0 || expr[0] != '$' {
		return nil, errors.New("sjson: pattern must start with '$'")
	}
	i++
	for i < n {
		c := expr[i]
		switch {
		case c == '.':
			// '.name' 或 '..name'（递归）
			recursive := false
			i++
			if i < n && expr[i] == '.' {
				recursive = true
				i++
			}
			if recursive {
				p.hasRec = true
				p.seg = append(p.seg, patternSeg{kind: segRec})
				if i >= n {
					// 末尾单独的 '..'：等价递归通配
					p.seg = append(p.seg, patternSeg{kind: segAny})
					return p, nil
				}
				// '..[' 形式：递归段已压入，括号部分交给下一轮循环处理。
				if expr[i] == '[' {
					continue
				}
			}
			if i < n && expr[i] == '*' {
				i++
				p.seg = append(p.seg, patternSeg{kind: segAny})
			} else {
				start := i
				for i < n && isIdentChar(expr[i]) {
					i++
				}
				if i == start {
					return nil, fmt.Errorf("sjson: invalid pattern %q at byte %d: expected key name", expr, i)
				}
				p.seg = append(p.seg, patternSeg{kind: segName, key: expr[start:i]})
			}
		case c == '[':
			i++
			if i < n && expr[i] == '*' {
				i++
				if i >= n || expr[i] != ']' {
					return nil, fmt.Errorf("sjson: invalid pattern %q at byte %d: expected ']'", expr, i)
				}
				i++
				p.seg = append(p.seg, patternSeg{kind: segAny})
				continue
			}
			if i < n && (expr[i] == '"' || expr[i] == '\'') {
				quote := expr[i]
				i++
				var sb []byte
				closed := false
				for i < n {
					ch := expr[i]
					if ch == quote {
						i++
						closed = true
						break
					}
					if ch == '\\' && i+1 < n {
						// 仅支持 \" 与 \\，其余原样保留
						next := expr[i+1]
						if next == quote || next == '\\' {
							sb = append(sb, next)
							i += 2
							continue
						}
					}
					sb = append(sb, ch)
					i++
				}
				if !closed {
					return nil, fmt.Errorf("sjson: invalid pattern %q: unterminated bracket string", expr)
				}
				if i >= n || expr[i] != ']' {
					return nil, fmt.Errorf("sjson: invalid pattern %q at byte %d: expected ']'", expr, i)
				}
				i++
				p.seg = append(p.seg, patternSeg{kind: segName, key: string(sb)})
				continue
			}
			// 数字下标
			start := i
			for i < n && expr[i] >= '0' && expr[i] <= '9' {
				i++
			}
			if i == start || i >= n || expr[i] != ']' {
				return nil, fmt.Errorf("sjson: invalid pattern %q at byte %d: expected index, '*' or quoted key", expr, i)
			}
			digits := expr[start:i]
			i++ // 跳过 ']'
			if len(digits) > 1 && digits[0] == '0' {
				return nil, fmt.Errorf("sjson: invalid pattern %q: leading zero in index", expr)
			}
			idx, err := strconv.Atoi(digits)
			if err != nil {
				return nil, fmt.Errorf("sjson: invalid pattern %q: %w", expr, err)
			}
			p.seg = append(p.seg, patternSeg{kind: segIndex, index: idx})
		default:
			return nil, fmt.Errorf("sjson: invalid pattern %q at byte %d", expr, i)
		}
	}
	return p, nil
}

// MustCompilePattern 编译模式，失败时 panic，适用于包级常量式初始化。
func MustCompilePattern(expr string) *Pattern {
	p, err := CompilePattern(expr)
	if err != nil {
		panic(err)
	}
	return p
}

// String 返回模式的原始表达式。
func (p *Pattern) String() string { return p.raw }

func isIdentChar(c byte) bool {
	return c == '_' || c == '-' ||
		(c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

// match 判断实际路径 segs 是否命中模式。
//
// 无递归段时走 O(len) 线性快速路径（零分配、无回溯）；含递归段才使用
// 固定数组回溯栈。该函数位于解析热路径上。
func (p *Pattern) match(segs []PathSeg) bool {
	if !p.hasRec {
		if len(p.seg) != len(segs) {
			return false
		}
		for i := range p.seg {
			if !segMatch(p.seg[i], segs[i]) {
				return false
			}
		}
		return true
	}
	var stackBuf [16]struct{ pi, si int }
	stack := stackBuf[:0]
	stack = append(stack, struct{ pi, si int }{0, 0})
	for len(stack) > 0 {
		top := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		pi, si := top.pi, top.si
		// 跳过连续递归段
		for pi < len(p.seg) && p.seg[pi].kind == segRec {
			// 递归匹配 1..剩余全部长度：压入“吃掉一个实际段”的分支
			if si < len(segs) {
				stack = append(stack, struct{ pi, si int }{pi, si + 1})
			}
			pi++ // 递归匹配 0 个实际段，继续下一个模式段
		}
		if pi == len(p.seg) {
			if si == len(segs) {
				return true
			}
			continue
		}
		if si == len(segs) {
			continue
		}
		if segMatch(p.seg[pi], segs[si]) {
			stack = append(stack, struct{ pi, si int }{pi + 1, si + 1})
		}
	}
	return false
}

// matchPrefix 判断实际路径 segs 是否为模式的“潜在前缀”，
// 用于决定数组元素原始字节是否需要捕获：当前路径即便未完整命中，
// 只要将来继续入栈仍可能命中就返回 true。
func (p *Pattern) matchPrefix(segs []PathSeg) bool {
	if !p.hasRec {
		// 非递归：实际路径必须是模式的逐段前缀，且每段都能匹配。
		if len(segs) > len(p.seg) {
			return false
		}
		for i := range segs {
			if !segMatch(p.seg[i], segs[i]) {
				return false
			}
		}
		return true
	}
	var stackBuf [16]struct{ pi, si int }
	stack := stackBuf[:0]
	stack = append(stack, struct{ pi, si int }{0, 0})
	for len(stack) > 0 {
		top := stack[len(stack)-1]
		stack = stack[:len(stack)-1]
		pi, si := top.pi, top.si
		for pi < len(p.seg) && p.seg[pi].kind == segRec {
			if si < len(segs) {
				stack = append(stack, struct{ pi, si int }{pi, si + 1})
			}
			pi++
		}
		if pi == len(p.seg) {
			// 模式已耗尽而实际路径还有段：只有模式以递归结尾时前缀才成立。
			// 上面的递归展开已覆盖该情形，走到这里说明无递归可用。
			continue
		}
		if si == len(segs) {
			// 实际路径是模式前缀，未来入栈可继续匹配。
			return true
		}
		if segMatch(p.seg[pi], segs[si]) {
			stack = append(stack, struct{ pi, si int }{pi + 1, si + 1})
		}
	}
	return false
}

func segMatch(want patternSeg, got PathSeg) bool {
	switch want.kind {
	case segAny:
		return true
	case segName:
		return !got.IsIndex() && got.Key == want.key
	case segIndex:
		return got.IsIndex() && got.Index == want.index
	default:
		return false // segRec 不会进入这里
	}
}
