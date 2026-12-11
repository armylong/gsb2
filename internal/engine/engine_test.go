package engine

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"pumprisk/internal/model"
	"pumprisk/internal/record"
	"pumprisk/internal/testsupport"
)

// sliceSource 是测试用的内存记录源。
type sliceSource struct{ recs []*record.Record }

func (s *sliceSource) Next() (*record.Record, error) {
	if len(s.recs) == 0 {
		return nil, io.EOF
	}
	r := s.recs[0]
	s.recs = s.recs[1:]
	return r, nil
}

// collectSink 收集顺序交付的结果。
type collectSink struct{ results []*record.Result }

func (s *collectSink) WriteResult(r *record.Result) error {
	s.results = append(s.results, r)
	return nil
}
func (s *collectSink) Close() error { return nil }

func runWith(t *testing.T, recs []*record.Record, p *model.Params, cfg Config) ([]*record.Result, *Stats) {
	t.Helper()
	cfg.Params = p
	sink := &collectSink{}
	stats, err := Run(context.Background(), &sliceSource{recs: recs}, sink, cfg)
	if err != nil {
		t.Fatalf("Run 失败: %v", err)
	}
	return sink.results, stats
}

func mkSample(seq int64, pin, pout, flow, rpm float64, valid bool) record.Sample {
	return record.NewSample(seq, pin, pout, flow, rpm, valid)
}

func TestMixedShapesOrderAndCounts(t *testing.T) {
	p := testsupport.DefaultParams(t)
	long := &record.Record{RecordID: "R-LONG", PumpID: "P-07", Samples: make([]record.Sample, 0, 120)}
	for i := int64(0); i < 120; i++ {
		long.Samples = append(long.Samples, mkSample(i, 0.45, 0.86, 120, 1450, true))
	}
	shortSamePump := &record.Record{RecordID: "R-SHORT", PumpID: "P-07", Samples: []record.Sample{
		mkSample(0, 0.30, 0.68, 90, 1380, true),
		mkSample(1, 0.28, 0.66, 87, 1370, true),
		mkSample(2, 0.26, 0.64, 84, 1360, true),
	}}
	empty := &record.Record{RecordID: "R-EMPTY", PumpID: "P-09", Samples: []record.Sample{}}
	one := &record.Record{RecordID: "R-ONE", PumpID: "P-09", Samples: []record.Sample{
		mkSample(0, 0.44, 0.85, 121, 1450, true),
	}}
	gaps := &record.Record{RecordID: "R-GAPS", PumpID: "P-12", Samples: []record.Sample{
		mkSample(0, 0.45, 0.86, 120, 1450, true),
		mkSample(4, 0, 0, 0, 0, false),
		mkSample(5, 0.43, 0.84, 118, 1445, true),
		mkSample(10, 0.42, 0.83, 117, 1440, true),
	}}

	recs := []*record.Record{long, shortSamePump, empty, one, gaps}
	got, stats := runWith(t, recs, p, Config{Concurrency: 8, SegmentSamples: 17})

	wantOrder := []string{"R-LONG", "R-SHORT", "R-EMPTY", "R-ONE", "R-GAPS"}
	if len(got) != len(wantOrder) {
		t.Fatalf("交付记录数 %d, want %d", len(got), len(wantOrder))
	}
	for i, wantID := range wantOrder {
		if got[i].RecordID != wantID {
			t.Fatalf("位置 %d 记录编号 = %s, want %s", i, got[i].RecordID, wantID)
		}
	}
	if len(got[0].Risks) != 120 {
		t.Fatalf("长记录风险数 = %d", len(got[0].Risks))
	}
	if len(got[1].Risks) != 3 {
		t.Fatalf("短记录必须恰好 3 条风险（不得被长记录/填充污染）, got %d", len(got[1].Risks))
	}
	if len(got[2].Risks) != 0 {
		t.Fatalf("空记录风险明细必须为空, got %d 条", len(got[2].Risks))
	}
	if got[2].Risks == nil {
		t.Fatal("空记录 Risks 应为非 nil 空切片（JSON 输出 []）")
	}
	if len(got[3].Risks) != 1 {
		t.Fatalf("单采样记录风险数 = %d", len(got[3].Risks))
	}
	wantGapSeqs := []int64{0, 5, 10}
	if len(got[4].Risks) != 3 {
		t.Fatalf("缺口记录风险数 = %d", len(got[4].Risks))
	}
	for i, wantSeq := range wantGapSeqs {
		if got[4].Risks[i].Seq != wantSeq {
			t.Fatalf("缺口记录 seq[%d]=%d want %d", i, got[4].Risks[i].Seq, wantSeq)
		}
	}
	if stats.RisksUnique != 127 { // 120+3+0+1+3
		t.Fatalf("RisksUnique=%d want 127", stats.RisksUnique)
	}
	if stats.EmptyRecords != 1 {
		t.Fatalf("EmptyRecords=%d", stats.EmptyRecords)
	}
}

func TestSamePumpDifferentRecordsUseIndependentState(t *testing.T) {
	p := testsupport.DefaultParams(t)
	mk := func(id string, decline bool) *record.Record {
		r := &record.Record{RecordID: id, PumpID: "P-07"}
		for i := 0; i < 20; i++ {
			if decline && i >= 10 {
				r.Samples = append(r.Samples, mkSample(int64(i), 0.45-0.012*float64(i-10),
					0.86-0.016*float64(i-10), 120-2.5*float64(i-10), 1450-6*float64(i-10), true))
			} else {
				r.Samples = append(r.Samples, mkSample(int64(i), 0.45, 0.86, 120, 1450, true))
			}
		}
		return r
	}
	stable := mk("R-PUMP-A", false)
	decline := mk("R-PUMP-B", true)
	got, _ := runWith(t, []*record.Record{stable, decline}, p, Config{Concurrency: 4, SegmentSamples: 5})

	// 每条记录都必须等于“从自己首条读数、全零状态”的独立单条推断。
	for _, rec := range []*record.Record{stable, decline} {
		want := model.Infer(p, rec.Readings(), model.State{})
		var gotRes *record.Result
		for _, r := range got {
			if r.RecordID == rec.RecordID {
				gotRes = r
			}
		}
		if gotRes == nil {
			t.Fatalf("缺少 %s 结果", rec.RecordID)
		}
		if !reflect.DeepEqual(gotRes.Risks, want.Risks) {
			t.Fatalf("记录 %s 的批量结果与独立单条推断不一致（可能按泵号串了状态）", rec.RecordID)
		}
	}
}

// 用受版本管理的固定小样，比较不同并发数与分段大小下的结果。
func loadFixtureRecords(t *testing.T) []*record.Record {
	t.Helper()
	path := filepath.Join(testsupport.RepoRoot(t), "testdata", "small", "batch.jsonl")
	br, err := record.OpenBatch(path)
	if err != nil {
		t.Fatal(err)
	}
	defer br.Close()
	var recs []*record.Record
	for {
		r, err := br.Next()
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			t.Fatal(err)
		}
		recs = append(recs, r)
	}
	return recs
}

func runFixture(t *testing.T, p *model.Params, concurrency, seg int) []*record.Result {
	t.Helper()
	recs := loadFixtureRecords(t)
	got, stats := runWith(t, recs, p, Config{Concurrency: concurrency, SegmentSamples: seg, WindowSamples: 64 << 10})
	if stats.RecordsDelivered != int64(len(recs)) {
		t.Fatalf("交付数 %d != %d", stats.RecordsDelivered, len(recs))
	}
	return got
}

func TestConcurrencyAndSegmentModesIdentical(t *testing.T) {
	p := testsupport.DefaultParams(t)
	baseline := runFixture(t, p, 1, 4096)
	modes := []struct{ c, seg int }{
		{1, 1}, {1, 3}, {2, 7}, {8, 7}, {8, 1}, {4, 13}, {8, 4096},
	}
	for _, m := range modes {
		got := runFixture(t, p, m.c, m.seg)
		if !reflect.DeepEqual(got, baseline) {
			maxD, alertDiff := diffResults(baseline, got)
			t.Fatalf("c=%d seg=%d 与基线不一致: maxDiff=%g alertDiff=%d", m.c, m.seg, maxD, alertDiff)
		}
	}
}

func diffResults(a, b []*record.Result) (float64, int) {
	maxD := 0.0
	alertDiff := 0
	ma := map[string]*record.Result{}
	for _, r := range a {
		ma[r.RecordID] = r
	}
	for _, rb := range b {
		ra := ma[rb.RecordID]
		if ra == nil || len(ra.Risks) != len(rb.Risks) {
			return math.Inf(1), 1 << 30
		}
		for i := range ra.Risks {
			maxD = math.Max(maxD, math.Abs(ra.Risks[i].Probability-rb.Risks[i].Probability))
			if ra.Risks[i].Alert != rb.Risks[i].Alert {
				alertDiff++
			}
		}
	}
	return maxD, alertDiff
}

// 故障 + 迟到旧结果 + 重算：每个采样最终只出现一次，整条记录结果与无故障一致。
func TestSegmentFailureRetryWithLateDuplicate(t *testing.T) {
	p := testsupport.DefaultParams(t)
	recs := loadFixtureRecords(t)
	var longRec *record.Record
	for _, r := range recs {
		if r.RecordID == "R-MIX-LONG" {
			longRec = r
		}
	}
	if longRec == nil || longRec.ValidCount() != 80 {
		t.Fatalf("夹具 R-MIX-LONG 异常: %v", longRec)
	}

	baseline, _ := runWith(t, []*record.Record{longRec}, p, Config{Concurrency: 1, SegmentSamples: 20})

	cfg := Config{
		Concurrency:    1,
		SegmentSamples: 20,
		MaxAttempts:    3,
		Fault: func(task Task, attempt int) FaultDecision {
			if attempt == 0 && task.RecordID == "R-MIX-LONG" && task.SegmentIndex == 1 {
				return FaultDecision{Fail: true, LateResult: true}
			}
			return FaultDecision{}
		},
	}
	got, stats := runWith(t, []*record.Record{longRec}, p, cfg)

	if stats.LateArrivals != 1 {
		t.Errorf("迟到结果计数 = %d, want 1", stats.LateArrivals)
	}
	if stats.Retries < 1 {
		t.Errorf("重试计数 = %d, want >=1", stats.Retries)
	}
	if stats.DuplicateSegmentArrivals != 1 {
		t.Errorf("重复段到达 = %d, want 1", stats.DuplicateSegmentArrivals)
	}
	if stats.DuplicateSampleHits != 20 {
		t.Errorf("重复样本命中 = %d, want 20", stats.DuplicateSampleHits)
	}
	if stats.RisksUnique != 80 {
		t.Errorf("唯一采样风险 = %d, want 80（每个采样最终只出现一次）", stats.RisksUnique)
	}
	if len(got) != 1 || len(got[0].Risks) != 80 {
		t.Fatalf("故障后交付异常: %+v", got)
	}
	// 序号无重复、严格递增。
	seen := map[int64]bool{}
	prev := int64(-1)
	for _, rk := range got[0].Risks {
		if seen[rk.Seq] {
			t.Fatalf("采样 %d 被交付多次", rk.Seq)
		}
		seen[rk.Seq] = true
		if rk.Seq <= prev {
			t.Fatalf("序号未严格递增 at %d", rk.Seq)
		}
		prev = rk.Seq
	}
	if !reflect.DeepEqual(got[0].Risks, baseline[0].Risks) {
		maxD, alertDiff := diffResults(baseline, got)
		t.Fatalf("重算+迟到去重后结果与整条直推不一致: maxDiff=%g alertDiff=%d", maxD, alertDiff)
	}
}

// 装配器直接面对乱序段与重复到达：顺序交付不受完成先后影响。
func TestRegistryOutOfOrderAndDuplicate(t *testing.T) {
	p := testsupport.DefaultParams(t)
	stats := &Stats{}
	reg := newRegistry(p, stats)
	// Run 给每条记录分配连续的 0 基原始序号，Registry.Next 按该序号交付。
	reg.Register(0, "R-X", "P-1", 6, 3)

	mkRisks := func(seqs ...int64) []model.Risk {
		out := make([]model.Risk, 0, len(seqs))
		for _, s := range seqs {
			out = append(out, model.Risk{Seq: s, Probability: float64(s) * 0.01, Alert: s > 3})
		}
		return out
	}
	reg.Accept(0, 2, mkRisks(4, 5))
	reg.Accept(0, 0, mkRisks(0, 1))
	// 段 0 的迟到旧结果重复到达。
	reg.Accept(0, 0, mkRisks(0, 1))
	reg.Accept(0, 1, mkRisks(2, 3))

	res, valid, ok := reg.Next()
	if !ok || res.RecordID != "R-X" || valid != 6 {
		t.Fatalf("Next 异常: %+v valid=%d ok=%v", res, valid, ok)
	}
	wantSeqs := []int64{0, 1, 2, 3, 4, 5}
	if len(res.Risks) != 6 {
		t.Fatalf("装配风险数 %d", len(res.Risks))
	}
	for i, want := range wantSeqs {
		if res.Risks[i].Seq != want {
			t.Fatalf("装配顺序错误 at %d: %d want %d", i, res.Risks[i].Seq, want)
		}
	}
	if stats.DuplicateSegmentArrivals != 1 || stats.DuplicateSampleHits != 2 {
		t.Fatalf("去重计数异常: segDup=%d sampleDup=%d", stats.DuplicateSegmentArrivals, stats.DuplicateSampleHits)
	}
	reg.Close()
	if _, _, ok := reg.Next(); ok {
		t.Fatal("Close 后应无更多结果")
	}
}

// 不同段序号但携带重叠采样 seq（异常切分/重复投递）时，样本级去重
// 仍保证每个 seq 恰好一条，且交付按 seq 排序。
func TestRegistryOverlappingSegmentsDedup(t *testing.T) {
	p := testsupport.DefaultParams(t)
	stats := &Stats{}
	reg := newRegistry(p, stats)
	reg.Register(0, "R-OVL", "P-1", 4, 2)
	reg.Accept(0, 0, []model.Risk{
		{Seq: 0, Probability: 0.1, Alert: false},
		{Seq: 1, Probability: 0.2, Alert: false},
	})
	// 段 1 与段 0 在 seq=1 上重叠，并多带 seq=2,3。
	reg.Accept(0, 1, []model.Risk{
		{Seq: 1, Probability: 0.2, Alert: false},
		{Seq: 2, Probability: 0.3, Alert: true},
		{Seq: 3, Probability: 0.4, Alert: true},
	})
	res, valid, ok := reg.Next()
	if !ok || valid != 4 {
		t.Fatalf("Next 异常: %+v valid=%d", res, valid)
	}
	if len(res.Risks) != 4 {
		t.Fatalf("重叠后交付风险数 = %d, want 4", len(res.Risks))
	}
	for i, want := range []int64{0, 1, 2, 3} {
		if res.Risks[i].Seq != want {
			t.Fatalf("交付 seq 顺序错误 at %d: %d", i, res.Risks[i].Seq)
		}
	}
	if stats.RisksUnique != 4 || stats.DuplicateSampleHits != 1 {
		t.Fatalf("去重计数异常: unique=%d dupHits=%d", stats.RisksUnique, stats.DuplicateSampleHits)
	}
}

func TestWeightedSemBackpressure(t *testing.T) {
	sem := newWeightedSem(10)
	ctx := context.Background()
	if err := sem.Acquire(ctx, 6); err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() {
		_ = sem.Acquire(ctx, 6) // 6+6>10，应阻塞
		close(done)
	}()
	select {
	case <-done:
		t.Fatal("窗口额度耗尽时 Acquire 不应立即返回")
	case <-time.After(50 * time.Millisecond):
	}
	sem.Release(6)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("释放额度后 Acquire 应完成")
	}
	// 超大记录直接放行，避免死锁。
	if err := sem.Acquire(ctx, 1000); err != nil {
		t.Fatal(err)
	}
}

// 与 Python 独立参考实现产出的黄金文件逐采样核对（两套参数）。
func TestGoldenAgainstIndependentOracle(t *testing.T) {
	root := testsupport.RepoRoot(t)
	for _, tc := range []struct {
		params, golden string
		c, seg         int
	}{
		{"model_params.json", "golden_default.jsonl", 8, 4096},
		{"model_params_alt.json", "golden_alt.jsonl", 3, 11},
	} {
		t.Run(tc.params, func(t *testing.T) {
			p := testsupport.LoadParams(t, tc.params)
			got := runFixture(t, p, tc.c, tc.seg)
			f, err := os.Open(filepath.Join(root, "testdata", "small", tc.golden))
			if err != nil {
				t.Fatal(err)
			}
			defer f.Close()
			var want []*record.Result
			dec := json.NewDecoder(f)
			for dec.More() {
				var r record.Result
				if err := dec.Decode(&r); err != nil {
					t.Fatal(err)
				}
				want = append(want, &r)
			}
			if len(want) != len(got) {
				t.Fatalf("黄金记录数 %d != 结果 %d", len(want), len(got))
			}
			maxD, alertDiff := diffResults(want, got)
			if alertDiff != 0 {
				t.Fatalf("与独立 oracle 告警不一致 %d 处", alertDiff)
			}
			if maxD > 1e-12 {
				t.Fatalf("与独立 oracle 最大概率差 %.3e 超过 1e-12", maxD)
			}
			t.Logf("%s vs %s: maxAbsDiff=%.3e", tc.params, tc.golden, maxD)
		})
	}
}

// failSink 对每次写入都返回错误，模拟输出盘 ENOSPC/IO 故障。
type failSink struct{ err error }

func (s *failSink) WriteResult(*record.Result) error { return s.err }
func (s *failSink) Close() error                     { return nil }

func threeTwoSampleRecords() []*record.Record {
	mk := func(id string) *record.Record {
		return &record.Record{RecordID: id, PumpID: "P-1", Samples: []record.Sample{
			record.NewSample(0, 0.45, 0.86, 120, 1450, true),
			record.NewSample(1, 0.45, 0.86, 120, 1450, true),
		}}
	}
	return []*record.Record{mk("R0"), mk("R1"), mk("R2")}
}

// F1 回归：顺序交付协程因 sink 写失败退出后，窗口 cond 必须被 Cancel
// 唤醒，读取协程收尾，Run 在时限内返回根因错误，而不是永久挂起。
func TestRunFailingSinkWithSaturatedWindowReturns(t *testing.T) {
	p := testsupport.DefaultParams(t)
	cfg := Config{
		Params:         p,
		Concurrency:    1,
		SegmentSamples: 4096,
		WindowSamples:  2, // 每条记录 2 个有效采样：第二条申请即饱和阻塞
		MaxAttempts:    1,
	}
	done := make(chan error, 1)
	go func() {
		_, err := Run(context.Background(), &sliceSource{recs: threeTwoSampleRecords()},
			&failSink{err: errors.New("disk full")}, cfg)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "disk full") {
			t.Fatalf("应返回 sink 根因错误, got %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("sink 失败叠加窗口背压时 Run 挂死（F1 回归失败）")
	}
}

// alwaysFailRunner 模拟片段计算持续失败、耗尽重试。
type alwaysFailRunner struct{}

func (alwaysFailRunner) RunSegment(context.Context, Task) (model.SegmentOutput, error) {
	return model.SegmentOutput{}, errors.New("segment boom")
}

// F1 回归：worker 因段永久失败退出并 sendErr 后，同样要唤醒窗口等待，
// Run 返回段错误而不是挂死。
func TestRunPersistentRunnerFailureUnblocksWindow(t *testing.T) {
	p := testsupport.DefaultParams(t)
	cfg := Config{
		Params:         p,
		Concurrency:    1,
		SegmentSamples: 4096,
		WindowSamples:  2,
		MaxAttempts:    2,
		Runner:         alwaysFailRunner{},
	}
	done := make(chan error, 1)
	go func() {
		_, err := Run(context.Background(), &sliceSource{recs: threeTwoSampleRecords()},
			&collectSink{}, cfg)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil || !strings.Contains(err.Error(), "segment boom") {
			t.Fatalf("应返回段执行根因错误, got %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("段持续失败叠加窗口背压时 Run 挂死（F1 回归失败）")
	}
}

func TestWeightedSemCancelWakesWaiter(t *testing.T) {
	sem := newWeightedSem(10)
	if err := sem.Acquire(context.Background(), 10); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- sem.Acquire(context.Background(), 1) }() // 10+1>10 阻塞
	time.Sleep(50 * time.Millisecond)
	sem.Cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("Cancel 后 Acquire 应返回 context.Canceled, got %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Cancel 未唤醒窗口等待者")
	}
}
