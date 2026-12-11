package engine

import (
	"context"

	"pumprisk/internal/model"
)

// SegmentPlan 描述一条记录切出的一个连续片段。
type SegmentPlan struct {
	Index    int
	Chunk    []model.Reading
	StartSeq int64
	EndSeq   int64
}

// Plan 是一条记录的分段计划；segSize<=0 或大于采样数时整条一段。
type Plan struct {
	Segments []SegmentPlan
}

// BuildPlan 把有效采样序列按每段最多 segSize 个采样连续切分。
// 切分只发生在有效采样序列上，停采位置不占段、不产生风险。
func BuildPlan(readings []model.Reading, segSize int) *Plan {
	n := len(readings)
	if n == 0 {
		return &Plan{Segments: []SegmentPlan{}}
	}
	if segSize <= 0 || segSize > n {
		segSize = n
	}
	segs := make([]SegmentPlan, 0, (n+segSize-1)/segSize)
	for start := 0; start < n; start += segSize {
		end := start + segSize
		if end > n {
			end = n
		}
		segs = append(segs, SegmentPlan{
			Index:    len(segs),
			Chunk:    readings[start:end],
			StartSeq: readings[start].Seq,
			EndSeq:   readings[end-1].Seq,
		})
	}
	return &Plan{Segments: segs}
}

// Task 是投递给某个 worker 的一个片段计算任务。Init 是该段起点的
// 隐藏状态检查点：记录首段为零值，后续段由前一段 EndState 链接。
type Task struct {
	Seq          int
	RecordID     string
	PumpID       string
	SegmentIndex int
	Readings     []model.Reading
	Init         model.State
	Attempt      int
}

// SegmentRunner 是片段执行器抽象；生产路径用 LocalRunner，
// 故障注入/测试可以替换为带失败或迟到结果的执行器。
type SegmentRunner interface {
	RunSegment(ctx context.Context, t Task) (model.SegmentOutput, error)
}

// LocalRunner 直接调用与单条入口完全相同的 model.Infer。
type LocalRunner struct {
	Params *model.Params
}

func (r LocalRunner) RunSegment(_ context.Context, t Task) (model.SegmentOutput, error) {
	return model.Infer(r.Params, t.Readings, t.Init), nil
}

// FaultDecision 描述一次尝试的故障注入行为。
type FaultDecision struct {
	// Fail=true 表示本次尝试按“中途失败”处理（不采用其正常返回）。
	Fail bool
	// LateResult=true 表示失败的旧尝试其实已经算出结果，
	// 该结果会作为迟到到达直接进入装配器（用于验证幂等去重）。
	LateResult bool
}

// FaultFunc 按任务与尝试次数决定是否注入故障。
type FaultFunc func(t Task, attempt int) FaultDecision
