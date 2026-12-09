package sjson_test

import (
	"fmt"
	"strings"

	"github.com/armylong/sjson"
)

// ExampleStream 演示按路径订阅流式 JSON，在文档完整结束前实时获得
// 字符串增量、完整字段与逐条数组元素，并在中途取得合法部分快照。
func ExampleStream() {
	doc := `{"user":{"name":"alice"},"events":[{"id":1},{"id":2}]}`

	s := sjson.New(nil)

	// 订阅某个字符串值的增量片段与完整结果。
	s.Subscribe(sjson.MustCompilePattern(`$.user.name`),
		sjson.EventStringDelta|sjson.EventStringEnd,
		func(e sjson.Event) {
			switch e.Kind {
			case sjson.EventStringDelta:
				fmt.Printf("delta@%s: %q\n", e.Path, e.Delta)
			case sjson.EventStringEnd:
				fmt.Printf("end@%s: %q\n", e.Path, e.Value)
			}
		})

	// 订阅数组中逐条完成的元素，Raw 是该元素的原始 JSON。
	s.Subscribe(sjson.MustCompilePattern(`$.events[*]`),
		sjson.EventArrayElem,
		func(e sjson.Event) {
			fmt.Printf("elem[%d]@%s: %s\n", e.Index, e.Path, e.Raw)
		})

	// 模拟网络分块到达（任意切分都不影响结果）。
	chunks := []string{doc[:12], doc[12:30], doc[30:]}
	for _, c := range chunks {
		if _, err := s.Write([]byte(c)); err != nil {
			panic(err)
		}
		// 任意时刻都能拿到当前已解析部分的合法 JSON 快照。
		_ = s.Snapshot().JSON
	}
	if err := s.Close(); err != nil {
		panic(err)
	}

	fmt.Printf("final snapshot: %s\n", s.Snapshot().JSON)
	// Output:
	// delta@$["user"]["name"]: "a"
	// delta@$["user"]["name"]: "l"
	// delta@$["user"]["name"]: "i"
	// delta@$["user"]["name"]: "c"
	// delta@$["user"]["name"]: "e"
	// end@$["user"]["name"]: "alice"
	// elem[0]@$["events"][0]: {"id":1}
	// elem[1]@$["events"][1]: {"id":2}
	// final snapshot: {"user":{"name":"alice"},"events":[{"id":1},{"id":2}]}
}

// Example_truncated 演示流意外中断时仍能取得合法的部分结果视图。
func Example_truncated() {
	s := sjson.New(nil)
	_, _ = s.Write([]byte(`{"a":[1,2,3],"b":"hel`))
	// 连接中断：Close 报告未闭合错误，但快照依然是合法 JSON。
	err := s.Close()
	fmt.Println("close error:", strings.Contains(err.Error(), "unexpected end"))
	fmt.Printf("partial: %s\n", s.Snapshot().JSON)
	// Output:
	// close error: true
	// partial: {"a":[1,2,3],"b":"hel"}
}
