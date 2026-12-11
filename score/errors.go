package score

import "fmt"

// ErrKind 错误类别。
type ErrKind int

const (
	ErrNone                 ErrKind = iota
	ErrUnterminatedString           // 引号未闭合（歌词坏了）
	ErrUnclosedMeasure              // 小节未以 | 结束（结束方式不一致）
	ErrMeasureBeats                 // 小节拍数与拍号不符
	ErrMissingKeySig                // 段落缺少调号
	ErrTieMismatch                  // 延音连线未按原音高延续
	ErrDanglingTie                  // 段落/输入结束时延音未闭合
	ErrMisplacedAnnotation          // 附注前没有音符
	ErrUnknownInstrument            // 未声明的乐器
	ErrUnexpectedInstrument         // 迟到声部里出现别的乐器
	ErrNoteOutsideSection           // 音符行不在段落内
	ErrBadDirective                 // 指令无法解析或位置不对
	ErrBadToken                     // 记号无法解析
	ErrUnclosedSection              // 段落未闭合
	ErrConflict                     // 迟到数据试图改动已确认内容（被拒绝）
	ErrLineTooLong                  // 行超过长度上限
)

// ParseError 带原始字节范围，Offset/Length 指向首个无法核对的位置。
type ParseError struct {
	Feed   int
	Kind   ErrKind
	Offset int64
	Length int
	Msg    string
}

func (e ParseError) Error() string {
	return fmt.Sprintf("feed %d @%d+%d: %s", e.Feed, e.Offset, e.Length, e.Msg)
}
