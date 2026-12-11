package score

// Recorder 是一个把事件全部存下来的 Sink，适合测试和小型预览。
// 大文件请使用流式 Sink（见 memory_test.go），解析器本身不囤积事件。
type Recorder struct {
	Events []Event
}

func (r *Recorder) Emit(e Event) { r.Events = append(r.Events, e) }

// ByKind 过滤出某类事件。
func (r *Recorder) ByKind(k EventKind) []Event {
	var out []Event
	for _, e := range r.Events {
		if e.Kind == k {
			out = append(out, e)
		}
	}
	return out
}
