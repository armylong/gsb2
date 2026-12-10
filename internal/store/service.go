package store

import (
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"weighbatch/internal/manifest"
	"weighbatch/internal/model"
)

// ---------- 输入 DTO ----------

// CreateBatchInput 创建批次。
type CreateBatchInput struct {
	ID   string
	Name string
	Unit string
}

// ReadingInput 一条称量的输入(序号/ID/归属由存储分配)。
type ReadingInput struct {
	SampleID string
	Value    float64
	Unit     string
	Kind     model.ReadingKind // 空表示普通读数
	Operator string
	Note     string
	TakenAt  time.Time // 零值取当前时间
}

// AddReadingInput 追加单条称量。
type AddReadingInput struct {
	BatchID string
	ReadingInput
}

// ImportInput 批量整理/导入旧数据(单帧原子写入)。
type ImportInput struct {
	BatchID  string
	ImportID string // 空则自动生成
	Rows     []ReadingInput
}

// ReworkInput 开启返工。
type ReworkInput struct {
	FromVersion int    // 0 表示基于最新已封存版
	CycleID     string // 空则按轮次生成 RW-n
	Reason      string
}

// VersionInfo 版本列表项。
type VersionInfo struct {
	Version      int       `json:"version"`
	Label        string    `json:"label"`
	SealKey      string    `json:"seal_key"`
	SealedAt     time.Time `json:"sealed_at"`
	ItemCount    int       `json:"item_count"`
	ReadingCount int       `json:"reading_count"`
	ManifestSHA  string    `json:"manifest_sha256"`
}

// PreviewRow 预览行(带归属解析)。
type PreviewRow struct {
	Reading          *model.Reading `json:"reading"`
	AdoptedInVersion int            `json:"adopted_in_version"`
	AttributionState string         `json:"attribution_state"` // sealed / pending
}

// VerifyIssue 完整性检查发现的问题。
type VerifyIssue struct {
	Level   string `json:"level"` // error / warning
	Target  string `json:"target"`
	Message string `json:"message"`
}

// VerifyReport 完整性与一致性检查报告。
type VerifyReport struct {
	OK             bool           `json:"ok"`
	Batches        int            `json:"batches"`
	Readings       int            `json:"readings"`
	SealedVersions int            `json:"sealed_versions"`
	WALRecords     int            `json:"wal_records"`
	Recovery       RecoveryReport `json:"recovery"`
	Issues         []VerifyIssue  `json:"issues"`
}

// ---------- 批次 ----------

// CreateBatch 创建批次; 编号已存在时幂等返回既有批次(不报错、不重复建)。
func (s *Store) CreateBatch(in CreateBatchInput) (*model.Batch, bool, error) {
	in.ID = strings.TrimSpace(in.ID)
	if !ValidBatchID(in.ID) {
		return nil, false, fmt.Errorf("store: 非法批次编号 %q(仅允许字母数字及 ._- 且以字母数字开头, 最长 64)", in.ID)
	}
	if strings.TrimSpace(in.Name) == "" {
		in.Name = in.ID
	}
	if strings.TrimSpace(in.Unit) == "" {
		in.Unit = "g"
	}
	now := time.Now()
	b := &model.Batch{
		ID:         in.ID,
		Name:       in.Name,
		Unit:       in.Unit,
		CreatedAt:  now,
		Generation: 0,
		Status:     model.StatusCollecting,
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.batches[in.ID]; ok {
		return cloneBatch(existing), false, nil
	}
	if err := s.w.Append(EvBatchCreated, batchCreatedEvent{Batch: *b}, true); err != nil {
		return nil, false, err
	}
	s.batches[in.ID] = b
	s.batchOrder = append(s.batchOrder, in.ID)
	return cloneBatch(b), true, nil
}

// GetBatch 读取批次。
func (s *Store) GetBatch(id string) (*model.Batch, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	b, ok := s.batches[id]
	if !ok {
		return nil, fmt.Errorf("%w: 批次 %q", ErrNotFound, id)
	}
	return cloneBatch(b), nil
}

// ListBatches 按创建顺序返回全部批次。
func (s *Store) ListBatches() []*model.Batch {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*model.Batch, 0, len(s.batchOrder))
	for _, id := range s.batchOrder {
		if b, ok := s.batches[id]; ok {
			out = append(out, cloneBatch(b))
		}
	}
	return out
}

func cloneBatch(b *model.Batch) *model.Batch {
	cp := *b
	return &cp
}

// ---------- 称量写入 ----------

// AddReading 追加一条普通读数或复测记录。
func (s *Store) AddReading(in AddReadingInput) (*model.Reading, error) {
	in.BatchID = strings.TrimSpace(in.BatchID)
	if in.ReadingInput.Kind == "" {
		in.ReadingInput.Kind = model.KindNormal
	}
	if in.ReadingInput.Kind != model.KindNormal && in.ReadingInput.Kind != model.KindRetest {
		return nil, fmt.Errorf("store: 未知称量类型 %q", in.ReadingInput.Kind)
	}
	if err := validateReadingInput(in.ReadingInput); err != nil {
		return nil, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[in.BatchID]
	if !ok {
		return nil, fmt.Errorf("%w: 批次 %q", ErrNotFound, in.BatchID)
	}
	switch in.ReadingInput.Kind {
	case model.KindRetest:
		if b.Status != model.StatusRework {
			return nil, fmt.Errorf("批次 %s 当前状态为 %s: 复测记录只能在返工期间追加, 请先执行 rework", in.BatchID, b.Status)
		}
	case model.KindNormal:
		if b.Status == model.StatusSealed {
			return nil, fmt.Errorf("批次 %s 已封存于最新版: 追加称量前请先 rework 开启返工", in.BatchID)
		}
	}

	r := s.newReadingIDLocked()
	now := time.Now()
	taken := in.TakenAt
	if taken.IsZero() {
		taken = now
	}
	unit := strings.TrimSpace(in.Unit)
	if unit == "" {
		unit = b.Unit
	}
	rec := &model.Reading{
		ID:         r,
		Seq:        int64(len(s.readings[in.BatchID]) + 1),
		BatchID:    in.BatchID,
		SampleID:   strings.TrimSpace(in.SampleID),
		Value:      in.Value,
		Unit:       unit,
		Kind:       in.ReadingInput.Kind,
		Generation: b.Generation,
		CycleID:    b.CycleID,
		Operator:   strings.TrimSpace(in.Operator),
		Note:       in.Note,
		TakenAt:    taken,
		CreatedAt:  now,
	}
	if err := s.w.Append(EvReadingAdded, readingAddedEvent{Reading: *rec}, true); err != nil {
		return nil, err
	}
	s.indexReading(rec)
	return cloneReading(rec), nil
}

// AddRetest 是 AddReading 的复测便捷入口。
func (s *Store) AddRetest(batchID string, in ReadingInput) (*model.Reading, error) {
	in.Kind = model.KindRetest
	return s.AddReading(AddReadingInput{BatchID: batchID, ReadingInput: in})
}

// ImportReadings 一次性整理导入旧数据: 整批编码为单个 WAL 帧,
// 断电导致帧写一半时恢复会整体丢弃该帧(不会出现半批数据串入)。
func (s *Store) ImportReadings(in ImportInput) (string, int, error) {
	in.BatchID = strings.TrimSpace(in.BatchID)
	if len(in.Rows) == 0 {
		return "", 0, errors.New("store: 导入读数为空")
	}
	for i := range in.Rows {
		if in.Rows[i].Kind == "" {
			in.Rows[i].Kind = model.KindNormal
		}
		if err := validateReadingInput(in.Rows[i]); err != nil {
			return "", 0, fmt.Errorf("第 %d 行: %w", i+1, err)
		}
	}
	importID := strings.TrimSpace(in.ImportID)
	if importID == "" {
		importID = fmt.Sprintf("IMP-%d-%04d", time.Now().UnixNano(), len(in.Rows))
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[in.BatchID]
	if !ok {
		return "", 0, fmt.Errorf("%w: 批次 %q", ErrNotFound, in.BatchID)
	}
	if b.Status == model.StatusSealed {
		return "", 0, fmt.Errorf("批次 %s 已封存: 旧数据整理导入请在收集或返工状态进行", in.BatchID)
	}

	now := time.Now()
	baseSeq := len(s.readings[in.BatchID])
	recs := make([]model.Reading, 0, len(in.Rows))
	for i, row := range in.Rows {
		id := s.newReadingIDLocked()
		taken := row.TakenAt
		if taken.IsZero() {
			taken = now
		}
		unit := strings.TrimSpace(row.Unit)
		if unit == "" {
			unit = b.Unit
		}
		recs = append(recs, model.Reading{
			ID:         id,
			Seq:        int64(baseSeq + i + 1),
			BatchID:    in.BatchID,
			SampleID:   strings.TrimSpace(row.SampleID),
			Value:      row.Value,
			Unit:       unit,
			Kind:       row.Kind,
			Generation: b.Generation,
			CycleID:    b.CycleID,
			Operator:   strings.TrimSpace(row.Operator),
			Note:       row.Note,
			TakenAt:    taken,
			CreatedAt:  now,
		})
	}
	if err := s.w.Append(EvReadingsImported, readingsImportedEvent{ImportID: importID, Readings: recs}, true); err != nil {
		return "", 0, err
	}
	for i := range recs {
		r := recs[i]
		s.indexReading(&r)
	}
	return importID, len(recs), nil
}

func validateReadingInput(in ReadingInput) error {
	if strings.TrimSpace(in.SampleID) == "" {
		return errors.New("store: sample_id 不能为空")
	}
	if math.IsNaN(in.Value) || math.IsInf(in.Value, 0) {
		return fmt.Errorf("store: 称量值必须是有限数字, 得到 %v", in.Value)
	}
	if in.Kind != "" && in.Kind != model.KindNormal && in.Kind != model.KindRetest {
		return fmt.Errorf("store: 未知称量类型 %q", in.Kind)
	}
	return nil
}

func cloneReading(r *model.Reading) *model.Reading {
	cp := *r
	return &cp
}

// ---------- 返工与封存 ----------

// StartRework 基于某个已封存版号开启返工轮次。旧版清单保持不动、仍可完整读取。
func (s *Store) StartRework(batchID string, in ReworkInput) (*model.Batch, error) {
	batchID = strings.TrimSpace(batchID)
	s.mu.Lock()
	defer s.mu.Unlock()
	b, ok := s.batches[batchID]
	if !ok {
		return nil, fmt.Errorf("%w: 批次 %q", ErrNotFound, batchID)
	}
	commits := s.commits[batchID]
	if len(commits) == 0 {
		return nil, fmt.Errorf("批次 %s 还没有任何已封存版号, 不能返工(请先封存)", batchID)
	}
	from := in.FromVersion
	if from == 0 {
		from = commits[len(commits)-1].Version
	}
	if !hasCommit(commits, from) {
		return nil, fmt.Errorf("批次 %s 不存在版号 V%04d", batchID, from)
	}
	if b.Status == model.StatusRework {
		return nil, fmt.Errorf("批次 %s 已在返工中(%s), 请先再封存", batchID, b.CycleID)
	}
	newGen := b.Generation + 1
	cycleID := strings.TrimSpace(in.CycleID)
	if cycleID == "" {
		cycleID = fmt.Sprintf("RW-%d", newGen)
	}
	ev := reworkStartedEvent{
		BatchID:     batchID,
		CycleID:     cycleID,
		FromVersion: from,
		Generation:  newGen,
		Reason:      in.Reason,
		At:          time.Now(),
	}
	if err := s.w.Append(EvReworkStarted, ev, true); err != nil {
		return nil, err
	}
	b.Generation = newGen
	b.Status = model.StatusRework
	b.CycleID = cycleID
	b.ReworkFromVer = from
	b.ReworkReason = in.Reason
	return cloneBatch(b), nil
}

func hasCommit(cs []*sealCommit, v int) bool {
	for _, c := range cs {
		if c.Version == v {
			return true
		}
	}
	return false
}

// SealResult 封存结果; Reused=true 表示本次是重试/幂等命中, 没有产生新版本号。
type SealResult struct {
	Manifest *model.Manifest `json:"manifest"`
	Reused   bool            `json:"reused"`
	Reason   string          `json:"reason,omitempty"`
}

// SealBatch 封存批次当前收集轮次, 返回该版不可变清单。
// 同一 sealKey 的重复请求、崩溃后未确认意图的重试、以及对已封存当前轮次的
// 重复封存, 都复用原版本号, 绝不额外递增。
func (s *Store) SealBatch(batchID, key string) (*SealResult, error) {
	batchID = strings.TrimSpace(batchID)
	key = strings.TrimSpace(key)
	s.mu.Lock()
	defer s.mu.Unlock()

	b, ok := s.batches[batchID]
	if !ok {
		return nil, fmt.Errorf("%w: 批次 %q", ErrNotFound, batchID)
	}

	// 1) 同 key 已确认提交 -> 幂等返回。
	if key != "" {
		if c := s.commitByKey[batchID][key]; c != nil {
			m, err := s.manifestLocked(batchID, c.Version)
			if err != nil {
				return nil, err
			}
			return &SealResult{Manifest: m, Reused: true, Reason: fmt.Sprintf("seal_key %q 已封存于 %s, 重试不递增版号", key, model.LabelOf(c.Version))}, nil
		}
	}

	// 2) 崩溃遗留的未确认意图 -> 复用其版号与 key 继续完成。
	if p := s.pending[batchID]; p != nil {
		effKey := key
		if effKey == "" {
			effKey = p.Key
		} else if p.Key != "" && effKey != p.Key {
			return nil, fmt.Errorf("批次 %s 存在未确认封存(key=%q, %s), 请用同一 key 或不带 key 重试",
				batchID, p.Key, model.LabelOf(p.Version))
		}
		m, err := s.completeSealLocked(b, p.Version, effKey, p.Generation)
		if err != nil {
			return nil, err
		}
		return &SealResult{Manifest: m, Reused: true, Reason: fmt.Sprintf("恢复未确认封存意图, 复用 %s(未额外递增)", model.LabelOf(p.Version))}, nil
	}

	// 3) 当前轮次已封存(典型: 封存成功但响应丢失后操作员直接重试) -> 幂等返回最新版。
	if b.Status == model.StatusSealed && len(s.commits[batchID]) > 0 {
		c := s.commits[batchID][len(s.commits[batchID])-1]
		m, err := s.manifestLocked(batchID, c.Version)
		if err != nil {
			return nil, err
		}
		return &SealResult{Manifest: m, Reused: true, Reason: fmt.Sprintf("当前收集轮次已封存于 %s, 重试不递增版号; 如需新版本请先 rework", model.LabelOf(c.Version))}, nil
	}

	// 4) 全新封存: 分配下一个版号并写意图。
	version := len(s.commits[batchID]) + 1
	effKey := key
	if effKey == "" {
		effKey = fmt.Sprintf("auto-%s-gen%d-v%d", batchID, b.Generation, version)
	}
	begin := sealBeginEvent{
		BatchID:    batchID,
		Key:        effKey,
		Version:    version,
		Generation: b.Generation,
		At:         time.Now(),
	}
	if err := s.w.Append(EvSealBegin, begin, true); err != nil {
		return nil, err
	}
	s.crash("seal.after-begin")
	s.pending[batchID] = &begin

	m, err := s.completeSealLocked(b, version, effKey, b.Generation)
	if err != nil {
		return nil, err
	}
	return &SealResult{Manifest: m, Reused: false}, nil
}

// completeSealLocked 执行清单构建、原子落盘与提交事件发布。调用方持有 mu。
func (s *Store) completeSealLocked(b *model.Batch, version int, key string, generation int) (*model.Manifest, error) {
	batchID := b.ID
	readings := s.readings[batchID]
	if len(readings) == 0 {
		return nil, fmt.Errorf("批次 %s 没有任何称量记录, 不能封存空清单", batchID)
	}
	prev := 0
	if cs := s.commits[batchID]; len(cs) > 0 {
		prev = cs[len(cs)-1].Version
	}
	sealedAt := time.Now()
	m, err := manifest.Build(manifest.BuildInput{
		Batch:       b,
		Version:     version,
		SealKey:     key,
		SealedAt:    sealedAt,
		Readings:    readings,
		Adoption:    s.adoptionMapLocked(batchID),
		PrevVersion: prev,
		Generator:   "weighbatch/1.0",
	})
	if err != nil {
		return nil, err
	}

	finalPath := s.ManifestPath(batchID, version)
	digest, err := writeManifestAtomic(finalPath, m, s.hook)
	if err != nil {
		return nil, fmt.Errorf("写入版号清单失败: %w", err)
	}

	commit := sealCommit{
		BatchID:        batchID,
		Key:            key,
		Version:        version,
		Generation:     generation,
		ManifestPath:   ManifestRelPath(batchID, version),
		ManifestSHA256: digest,
		DetailSHA256:   m.Header.DetailSHA256,
		ItemCount:      m.Header.ItemCount,
		ReadingCount:   m.Header.ReadingCount,
		SealedAt:       sealedAt,
	}
	if err := s.w.Append(EvSealCommitted, commit, true); err != nil {
		return nil, err
	}
	s.crash("seal.after-commit")

	// 发布提交。
	delete(s.pending, batchID)
	s.commits[batchID] = append(s.commits[batchID], &commit)
	if s.commitByKey[batchID] == nil {
		s.commitByKey[batchID] = map[string]*sealCommit{}
	}
	s.commitByKey[batchID][key] = &commit
	if s.versions[batchID] == nil {
		s.versions[batchID] = map[int]*model.Manifest{}
	}
	s.versions[batchID][version] = m
	b.Status = model.StatusSealed
	return m, nil
}

// adoptionMapLocked 返回 readingID -> 首次被采用的版号(按版号升序, 先到先得)。
func (s *Store) adoptionMapLocked(batchID string) map[string]int {
	out := map[string]int{}
	vers := make([]int, 0, len(s.versions[batchID]))
	for v := range s.versions[batchID] {
		vers = append(vers, v)
	}
	sort.Ints(vers)
	for _, v := range vers {
		m := s.versions[batchID][v]
		for _, item := range m.Details {
			if _, seen := out[item.Effective.ReadingID]; !seen {
				out[item.Effective.ReadingID] = v
			}
		}
	}
	return out
}

// ---------- 版本与导出读取 ----------

// Versions 列出批次全部已确认版号。
func (s *Store) Versions(batchID string) ([]VersionInfo, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if _, ok := s.batches[batchID]; !ok {
		return nil, fmt.Errorf("%w: 批次 %q", ErrNotFound, batchID)
	}
	cs := append([]*sealCommit(nil), s.commits[batchID]...)
	out := make([]VersionInfo, 0, len(cs))
	for _, c := range cs {
		out = append(out, VersionInfo{
			Version: c.Version, Label: model.LabelOf(c.Version), SealKey: c.Key,
			SealedAt: c.SealedAt, ItemCount: c.ItemCount, ReadingCount: c.ReadingCount,
			ManifestSHA: c.ManifestSHA256,
		})
	}
	return out, nil
}

// LatestVersion 返回最新版号, 没有则 0。
func (s *Store) LatestVersion(batchID string) (int, error) {
	vs, err := s.Versions(batchID)
	if err != nil {
		return 0, err
	}
	if len(vs) == 0 {
		return 0, nil
	}
	return vs[len(vs)-1].Version, nil
}

// Manifest 读取某版不可变清单(恢复时已校验并缓存)。
func (s *Store) Manifest(batchID string, version int) (*model.Manifest, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.manifestLocked(batchID, version)
}

func (s *Store) manifestLocked(batchID string, version int) (*model.Manifest, error) {
	if m, ok := s.versions[batchID][version]; ok {
		return m, nil
	}
	cs := s.commits[batchID]
	for _, c := range cs {
		if c.Version == version {
			// 兜底: 从磁盘读取并校验。
			path := s.ManifestPath(batchID, version)
			raw, err := readFile(path)
			if err != nil {
				return nil, err
			}
			if model.SHA256Hex(raw) != c.ManifestSHA256 {
				return nil, fmt.Errorf("清单 %s@v%d 摘要校验失败", batchID, version)
			}
			var m model.Manifest
			if err := jsonUnmarshal(raw, &m); err != nil {
				return nil, err
			}
			if s.versions[batchID] == nil {
				s.versions[batchID] = map[int]*model.Manifest{}
			}
			s.versions[batchID][version] = &m
			return &m, nil
		}
	}
	return nil, fmt.Errorf("%w: 批次 %s 没有版号 V%04d(未确认封存不可读)", ErrNotFound, batchID, version)
}

// ---------- 预览与归属查询(索引路径) ----------

// PreviewReadings 通过批次索引返回固定窗口的称量预览。
// 复杂度与批次总数无关: map 定位批次 O(1), 再取 limit 条 O(limit)。
func (s *Store) PreviewReadings(batchID string, limit, offset int) ([]PreviewRow, int, error) {
	if limit <= 0 {
		limit = 200
	}
	if offset < 0 {
		offset = 0
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	rs := s.readings[batchID]
	if _, ok := s.batches[batchID]; !ok {
		return nil, 0, fmt.Errorf("%w: 批次 %q", ErrNotFound, batchID)
	}
	total := len(rs)
	if offset >= total {
		return []PreviewRow{}, total, nil
	}
	end := offset + limit
	if end > total {
		end = total
	}
	adoption := s.adoptionMapLocked(batchID)
	rows := make([]PreviewRow, 0, end-offset)
	for _, r := range rs[offset:end] {
		state := "pending"
		if v := adoption[r.ID]; v > 0 {
			state = fmt.Sprintf("sealed:%s", model.LabelOf(v))
		}
		rr := *r
		rows = append(rows, PreviewRow{Reading: &rr, AdoptedInVersion: adoption[r.ID], AttributionState: state})
	}
	return rows, total, nil
}

// AllReadings 返回批次全部称量(归属台账用)。
func (s *Store) AllReadings(batchID string) ([]*model.Reading, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	if _, ok := s.batches[batchID]; !ok {
		return nil, fmt.Errorf("%w: 批次 %q", ErrNotFound, batchID)
	}
	out := make([]*model.Reading, len(s.readings[batchID]))
	for i, r := range s.readings[batchID] {
		cp := *r
		out[i] = &cp
	}
	return out, nil
}

// ScanPreviewFlat 是无索引基线: 遍历全局追加堆过滤批次, 取前 limit 条。
// 用于性能记录中对照"全表扫描"的代价; 生产预览不走这里。
func (s *Store) ScanPreviewFlat(batchID string, limit int) ([]*model.Reading, int) {
	if limit <= 0 {
		limit = 200
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]*model.Reading, 0, limit)
	scanned := 0
	for _, r := range s.heap {
		scanned++
		if r.BatchID == batchID {
			cp := *r
			out = append(out, &cp)
			if len(out) >= limit {
				break
			}
		}
	}
	return out, scanned
}

// CountReadings 返回全部称量条数。
func (s *Store) CountReadings() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.heap)
}

// CountBatches 返回批次总数。
func (s *Store) CountBatches() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.batches)
}

// CountVersions 返回全部已确认版号数。
func (s *Store) CountVersions() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	n := 0
	for _, cs := range s.commits {
		n += len(cs)
	}
	return n
}

// BatchReadingCounts 返回 批次ID -> 读数条数(性能正确性核对用)。
func (s *Store) BatchReadingCounts() map[string]int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make(map[string]int, len(s.readings))
	for id, rs := range s.readings {
		out[id] = len(rs)
	}
	return out
}

// PendingSeals 返回当前未确认封存意图(恢复后/崩溃现场)。
func (s *Store) PendingSeals() []PendingSeal {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]PendingSeal, 0, len(s.pending))
	for _, p := range s.pending {
		out = append(out, PendingSeal{BatchID: p.BatchID, Key: p.Key, Version: p.Version, Generation: p.Generation, At: p.At})
	}
	return out
}

// ---------- 完整性检查 ----------

// Verify 重新扫描 WAL 并逐条核对已发布清单的摘要与版号一致性。
func (s *Store) Verify() (*VerifyReport, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	rep := &VerifyReport{OK: true, Batches: len(s.batches), Readings: len(s.heap),
		SealedVersions: s.CountVersionsLocked(), WALRecords: s.Recovery.WALRecords, Recovery: s.Recovery}

	// 磁盘 WAL 再扫一次, 确认没有新的撕裂/损坏(运行期正常写入都是完整帧)。
	scan, err := scanWAL(s.walPath)
	if err != nil {
		return nil, err
	}
	rep.WALRecords = len(scan.Records)
	if scan.Corrupt != nil {
		rep.OK = false
		rep.Issues = append(rep.Issues, VerifyIssue{Level: "error", Target: "wal", Message: scan.Corrupt.Error()})
	}
	if scan.TornBytes > 0 {
		rep.OK = false
		rep.Issues = append(rep.Issues, VerifyIssue{Level: "error", Target: "wal", Message: fmt.Sprintf("存在 %d 字节撕裂尾部未恢复", scan.TornBytes)})
	}

	for batchID, vers := range s.versions {
		for v, m := range vers {
			if m.Header.Version != v || m.Summary.Version != v || m.Header.BatchID != batchID || m.Summary.BatchID != batchID {
				rep.OK = false
				rep.Issues = append(rep.Issues, VerifyIssue{Level: "error", Target: fmt.Sprintf("%s/v%d", batchID, v), Message: "头部/汇总/键的版号或批次不一致"})
			}
			if m.Header.ItemCount != len(m.Details) {
				rep.OK = false
				rep.Issues = append(rep.Issues, VerifyIssue{Level: "error", Target: fmt.Sprintf("%s/v%d", batchID, v), Message: "header.item_count 与明细行数不符"})
			}
			if m.Summary.SampleCount != len(m.Details) {
				rep.OK = false
				rep.Issues = append(rep.Issues, VerifyIssue{Level: "error", Target: fmt.Sprintf("%s/v%d", batchID, v), Message: "summary.sample_count 与明细行数不符"})
			}
			seen := map[string]bool{}
			for _, it := range m.Details {
				if seen[it.SampleID] {
					rep.OK = false
					rep.Issues = append(rep.Issues, VerifyIssue{Level: "error", Target: fmt.Sprintf("%s/v%d", batchID, v), Message: "样品 " + it.SampleID + " 在明细中出现多次"})
				}
				seen[it.SampleID] = true
			}
		}
	}
	for _, p := range s.pending {
		rep.Issues = append(rep.Issues, VerifyIssue{Level: "warning", Target: fmt.Sprintf("%s/v%d", p.BatchID, p.Version), Message: "存在未确认封存意图, 可重试该封存"})
	}
	return rep, nil
}

func (s *Store) CountVersionsLocked() int {
	n := 0
	for _, cs := range s.commits {
		n += len(cs)
	}
	return n
}
