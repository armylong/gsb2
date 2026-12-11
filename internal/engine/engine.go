package engine

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"sync/atomic"

	"pumprisk/internal/model"
	"pumprisk/internal/record"
)

// DefaultSegmentSamples 是批量引擎默认的分段大小（有效采样/段）。
// 分段只影响调度与检查点边界，不影响逐采样结果。
const DefaultSegmentSamples = 4096

// DefaultWindowSamples 是重排窗口的默认采样额度：
// 已派发未交付的结果最多约 256k 个采样，对应风险切片约 6MB。
const DefaultWindowSamples int64 = 256 * 1024

// DefaultConcurrency 是默认并发路数（本机一轮按 8 路设计）。
const DefaultConcurrency = 8

// Config 控制一轮批量推断的并发、分段、窗口与故障注入。
type Config struct {
	Params         *model.Params
	Concurrency    int
	SegmentSamples int
	WindowSamples  int64
	MaxAttempts    int
	Runner         SegmentRunner // 可选，默认 LocalRunner
	Fault          FaultFunc     // 可选，故障注入
	Stats          *Stats        // 可选，不传则内部新建
}

type job struct {
	seq      int
	rec      *record.Record
	readings []model.Reading
	plan     *Plan
}

// Run 从 src 流式读取记录，用 Concurrency 个 worker 按记录链分段推断，
// 经装配器去重后按原始记录顺序写入 sink。
//
// 关键不变量：
//   - 每条记录的状态从全零开始，只在该记录自己的段链上传递；
//   - 输出严格按 RecordSeq（原始输入顺序）与采样序号排列；
//   - 任意段的重复/迟到到达都被幂等去重，每个有效采样交付一次；
//   - 完成先后、并发数、分段大小与重试不改变任何概率与告警。
func Run(ctx context.Context, src record.Source, sink record.Sink, cfg Config) (*Stats, error) {
	if cfg.Params == nil {
		return nil, errors.New("engine: 缺少模型参数")
	}
	if cfg.Concurrency < 1 {
		cfg.Concurrency = DefaultConcurrency
	}
	if cfg.SegmentSamples < 1 {
		cfg.SegmentSamples = DefaultSegmentSamples
	}
	if cfg.WindowSamples <= 0 {
		cfg.WindowSamples = DefaultWindowSamples
	}
	if cfg.MaxAttempts < 1 {
		cfg.MaxAttempts = 3
	}
	if cfg.Runner == nil {
		cfg.Runner = LocalRunner{Params: cfg.Params}
	}
	stats := cfg.Stats
	if stats == nil {
		stats = &Stats{}
	}

	reg := newRegistry(cfg.Params, stats)
	window := newWeightedSem(cfg.WindowSamples)

	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	errCh := make(chan error, 1)
	sendErr := func(err error) {
		select {
		case errCh <- err:
		default:
		}
		// 先唤醒可能阻塞在窗口等待上的读取协程，再取消上下文；
		// 否则错误路径下唯一的 Release 者已退出，Run 会永久挂起。
		window.Cancel()
		cancel()
	}
	// 外部 ctx 取消（如调用方超时）同样唤醒窗口等待。
	go func() {
		<-runCtx.Done()
		window.Cancel()
	}()

	// 顺序交付协程：唯一调用 sink.WriteResult 的地方。
	var orderWg sync.WaitGroup
	orderWg.Add(1)
	go func() {
		defer orderWg.Done()
		for {
			res, valid, ok := reg.Next()
			if !ok {
				return
			}
			if err := sink.WriteResult(res); err != nil {
				sendErr(fmt.Errorf("交付记录 %s 失败: %w", res.RecordID, err))
				return
			}
			atomic.AddInt64(&stats.RecordsDelivered, 1)
			atomic.AddInt64(&stats.ValidSamples, int64(valid))
			window.Release(int64(valid))
		}
	}()

	jobs := make(chan *job, cfg.Concurrency)
	var workers sync.WaitGroup
	for w := 0; w < cfg.Concurrency; w++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			for j := range jobs {
				if err := processJob(runCtx, j, reg, cfg, stats); err != nil {
					sendErr(err)
					return
				}
			}
		}()
	}

	// 读取/派发协程（当前 goroutine）：严格按输入顺序编号与登记。
	var readErr error
	seq := 0
	for {
		rec, err := src.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			readErr = err
			cancel()
			break
		}
		atomic.AddInt64(&stats.RecordsRead, 1)
		rec.Normalize()
		readings := rec.Readings()
		if len(readings) == 0 {
			atomic.AddInt64(&stats.EmptyRecords, 1)
		}
		plan := BuildPlan(readings, cfg.SegmentSamples)
		reg.Register(seq, rec.RecordID, rec.PumpID, len(readings), len(plan.Segments))

		if err := window.Acquire(runCtx, int64(len(readings))); err != nil {
			readErr = err
			break
		}

		j := &job{seq: seq, rec: rec, readings: readings, plan: plan}
		select {
		case jobs <- j:
		case <-runCtx.Done():
			readErr = runCtx.Err()
		}
		if readErr != nil {
			break
		}
		seq++
	}

	close(jobs)
	workers.Wait()
	reg.Close()
	orderWg.Wait()

	// 错误通道里保留的是第一个根因（sink IO、段永久失败等），
	// 优先于收尾时读取协程因取消得到的 context.Canceled。
	select {
	case err := <-errCh:
		return stats, err
	default:
	}
	if readErr != nil {
		return stats, readErr
	}
	if err := sink.Close(); err != nil {
		return stats, fmt.Errorf("关闭结果输出失败: %w", err)
	}
	return stats, nil
}

// processJob 在一个 worker 内按段顺序推进同一条记录的状态链。
// 某段失败则从该段的起点状态重算（不影响已完成的前段）；
// 迟到的旧结果与重算结果都经过 Registry.Accept 幂等去重。
func processJob(ctx context.Context, j *job, reg *Registry, cfg Config, stats *Stats) error {
	state := model.State{}
	for _, seg := range j.plan.Segments {
		task := Task{
			Seq:          j.seq,
			RecordID:     j.rec.RecordID,
			PumpID:       j.rec.PumpID,
			SegmentIndex: seg.Index,
			Readings:     seg.Chunk,
			Init:         state,
		}

		var out model.SegmentOutput
		var lastErr error
		succeeded := false

		for attempt := 0; attempt < cfg.MaxAttempts; attempt++ {
			task.Attempt = attempt
			atomic.AddInt64(&stats.SegmentAttempts, 1)

			decision := FaultDecision{}
			if cfg.Fault != nil {
				decision = cfg.Fault(task, attempt)
			}

			if decision.Fail {
				atomic.AddInt64(&stats.Retries, 1)
				if decision.LateResult {
					// 旧尝试实际已完成计算，只是结果晚到：
					// 直接走与正常结果相同的幂等入账入口。
					late, err := cfg.Runner.RunSegment(ctx, task)
					if err == nil {
						atomic.AddInt64(&stats.LateArrivals, 1)
						reg.Accept(j.seq, seg.Index, late.Risks)
					}
				}
				lastErr = fmt.Errorf("记录 %s 第 %d 段第 %d 次尝试失败",
					j.rec.RecordID, seg.Index, attempt+1)
				continue
			}

			out, lastErr = cfg.Runner.RunSegment(ctx, task)
			if lastErr != nil {
				atomic.AddInt64(&stats.Retries, 1)
				continue
			}
			succeeded = true
			break
		}

		if !succeeded {
			atomic.AddInt64(&stats.RecordErrors, 1)
			return lastErr
		}

		// 正常（重算后）结果入账；若迟到旧结果已先到，这里命中段级
		// 与样本级去重，每个采样仍只保留一次。
		reg.Accept(j.seq, seg.Index, out.Risks)
		state = out.EndState

		atomic.AddInt64(&stats.SegmentExecutions, 1)
	}
	return nil
}
