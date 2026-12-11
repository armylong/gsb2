package engine

import (
	"sort"
	"sync"
	"sync/atomic"

	"pumprisk/internal/model"
	"pumprisk/internal/record"
)

// Stats 记录一轮批量推断的计数，全部用原子操作更新，可在并发下安全读取。
type Stats struct {
	RecordsRead              int64 `json:"records_read"`
	RecordsDelivered         int64 `json:"records_delivered"`
	EmptyRecords             int64 `json:"empty_records"`
	ValidSamples             int64 `json:"valid_samples_delivered"`
	RisksUnique              int64 `json:"risks_unique"`
	Alerts                   int64 `json:"alerts"`
	SegmentAttempts          int64 `json:"segment_attempts"`
	SegmentExecutions        int64 `json:"segments_completed"`
	Retries                  int64 `json:"segment_retries"`
	LateArrivals             int64 `json:"late_result_arrivals"`
	DuplicateSegmentArrivals int64 `json:"duplicate_segment_arrivals"`
	DuplicateSampleHits      int64 `json:"duplicate_sample_hits"`
	RecordErrors             int64 `json:"record_errors"`
}

// Assembly 是一条记录在装配过程中的状态。
type Assembly struct {
	seq        int
	recordID   string
	pumpID     string
	validCount int
	expected   int

	// presentSeg 记录已到过的段序号（段级幂等：重复/迟到段不改变齐段判断）。
	presentSeg map[int]struct{}
	// bySeq 是样本级去重表：每个记录内采样序号只保留首次到达的规范 Risk。
	// 确定性模型下重复结果逐位相同；即使段边界异常重叠，交付也恰好一次。
	bySeq  map[int64]model.Risk
	unique int
}

// Registry 收集各段结果并在整条记录齐段后装配成 Result，
// 再由顺序交付协程按 RecordSeq 升序取出。
type Registry struct {
	mu   sync.Mutex
	cond *sync.Cond

	params *model.Params
	stats  *Stats

	assemblies map[int]*Assembly
	ready      map[int]*record.Result
	readyValid map[int]int

	nextDeliver int
	closed      bool
}

func newRegistry(p *model.Params, stats *Stats) *Registry {
	r := &Registry{
		params:     p,
		stats:      stats,
		assemblies: map[int]*Assembly{},
		ready:      map[int]*record.Result{},
		readyValid: map[int]int{},
	}
	r.cond = sync.NewCond(&r.mu)
	return r
}

// Register 在读取到一条记录时登记它应有的段数。空记录（0 段）
// 立即以空风险明细进入待交付队列，记录编号不会丢。
func (r *Registry) Register(seq int, recID, pumpID string, validCount, expectedSegs int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	a := &Assembly{
		seq:        seq,
		recordID:   recID,
		pumpID:     pumpID,
		validCount: validCount,
		expected:   expectedSegs,
		presentSeg: map[int]struct{}{},
		bySeq:      map[int64]model.Risk{},
	}
	r.assemblies[seq] = a
	if expectedSegs == 0 {
		r.ready[seq] = &record.Result{
			RecordID:       recID,
			PumpID:         pumpID,
			HorizonSeconds: r.params.HorizonSeconds,
			AlertThreshold: r.params.AlertThreshold,
			Risks:          []model.Risk{},
		}
		r.readyValid[seq] = 0
		r.cond.Broadcast()
	}
}

// Accept 入账一个段的结果。同一段重复到达（重算结果或迟到旧结果）
// 或样本序号重叠时都做幂等去重，每个有效采样最终至多出现一次。
// 返回该次到达中命中的重复样本数。
func (r *Registry) Accept(seq, segIndex int, risks []model.Risk) int {
	r.mu.Lock()
	defer r.mu.Unlock()
	a := r.assemblies[seq]
	if a == nil {
		// 记录已装配交付后又到达的旧/重算结果：只计重复，不产生第二份交付。
		atomic.AddInt64(&r.stats.DuplicateSampleHits, int64(len(risks)))
		return len(risks)
	}

	if _, segSeen := a.presentSeg[segIndex]; segSeen {
		atomic.AddInt64(&r.stats.DuplicateSegmentArrivals, 1)
	}

	dupSamples := 0
	for _, rk := range risks {
		if _, ok := a.bySeq[rk.Seq]; ok {
			dupSamples++
			continue
		}
		a.bySeq[rk.Seq] = rk
		a.unique++
		atomic.AddInt64(&r.stats.RisksUnique, 1)
		if rk.Alert {
			atomic.AddInt64(&r.stats.Alerts, 1)
		}
	}
	if dupSamples > 0 {
		atomic.AddInt64(&r.stats.DuplicateSampleHits, int64(dupSamples))
	}

	a.presentSeg[segIndex] = struct{}{}

	if len(a.presentSeg) == a.expected {
		r.assembleLocked(a)
		delete(r.assemblies, seq)
		r.cond.Broadcast()
	}
	return dupSamples
}

// assembleLocked 从去重表按采样序号升序拼出最终 Result，
// 因此交付顺序只由 seq 决定，与段到达/完成先后无关。
func (r *Registry) assembleLocked(a *Assembly) {
	risks := make([]model.Risk, 0, a.unique)
	for _, rk := range a.bySeq {
		risks = append(risks, rk)
	}
	sort.SliceStable(risks, func(i, j int) bool {
		return risks[i].Seq < risks[j].Seq
	})
	res := &record.Result{
		RecordID:       a.recordID,
		PumpID:         a.pumpID,
		HorizonSeconds: r.params.HorizonSeconds,
		AlertThreshold: r.params.AlertThreshold,
		Risks:          risks,
	}
	r.ready[a.seq] = res
	r.readyValid[a.seq] = a.validCount
}

// Next 按原始记录顺序取出下一条已装配结果；全部交付后返回 ok=false。
func (r *Registry) Next() (*record.Result, int, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for {
		if res, ok := r.ready[r.nextDeliver]; ok {
			valid := r.readyValid[r.nextDeliver]
			delete(r.ready, r.nextDeliver)
			delete(r.readyValid, r.nextDeliver)
			r.nextDeliver++
			return res, valid, true
		}
		if r.closed {
			return nil, 0, false
		}
		r.cond.Wait()
	}
}

// Close 通知顺序交付协程不会再有新记录。
func (r *Registry) Close() {
	r.mu.Lock()
	r.closed = true
	r.cond.Broadcast()
	r.mu.Unlock()
}
