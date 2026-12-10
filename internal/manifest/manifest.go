// Package manifest 负责把一批不可变称量记录组装成某个版号的封存清单。
//
// 关键不变量:
//   - 清单 Details 中每个样品恰好一行(取该样品按序号最新的一条称量作为有效结果);
//   - 每条原始称量都进入 Weighings 台账并带归属(批次/轮次/类型/被哪个版号采用);
//   - Header / Details / Summary 由同一次 Build 产生, 共享同一个 Version。
package manifest

import (
	"fmt"
	"time"

	"weighbatch/internal/model"
)

// BuildInput 是组装一个版号清单所需的全部输入。
type BuildInput struct {
	Batch       *model.Batch
	Version     int
	SealKey     string
	SealedAt    time.Time
	Readings    []*model.Reading // 该批次全部称量, 按 Seq 升序
	Adoption    map[string]int   // readingID -> 首次被采用的版号(来自既往清单)
	PrevVersion int
	Generator   string // 生成器标识, 写入 Header.Generator
}

// Build 构造不可变 Manifest。调用方随后负责原子落盘。
func Build(in BuildInput) (*model.Manifest, error) {
	if in.Batch == nil {
		return nil, fmt.Errorf("manifest: nil batch")
	}
	if in.Version <= 0 {
		return nil, fmt.Errorf("manifest: invalid version %d", in.Version)
	}
	if in.SealedAt.IsZero() {
		in.SealedAt = time.Now()
	}
	if in.Adoption == nil {
		in.Adoption = map[string]int{}
	}
	generator := in.Generator
	if generator == "" {
		generator = "weighbatch"
	}

	// 按样品分组, 保留样品首次出现顺序; Readings 已按 Seq 升序。
	sampleOrder := make([]string, 0)
	bySample := make(map[string][]*model.Reading)
	for _, r := range in.Readings {
		if r.BatchID != in.Batch.ID {
			return nil, fmt.Errorf("manifest: reading %s belongs to batch %q not %q", r.ID, r.BatchID, in.Batch.ID)
		}
		if _, ok := bySample[r.SampleID]; !ok {
			sampleOrder = append(sampleOrder, r.SampleID)
		}
		bySample[r.SampleID] = append(bySample[r.SampleID], r)
	}

	items := make([]model.VersionItem, 0, len(sampleOrder))
	weighings := make([]model.WeighingRow, 0, len(in.Readings))
	normalCount, retestCount, reworkCount := 0, 0, 0
	unitStats := make(map[string]*model.UnitStats)

	for _, sampleID := range sampleOrder {
		rs := bySample[sampleID]
		chain := make([]model.Attribution, 0, len(rs))
		effective := rs[len(rs)-1]

		for idx, r := range rs {
			if r.Kind == model.KindRetest {
				retestCount++
			} else {
				normalCount++
			}
			if r.Generation > 0 {
				reworkCount++
			}
			adoptedVer := in.Adoption[r.ID]
			isEffective := idx == len(rs)-1
			attr := model.Attribution{
				ReadingID:     r.ID,
				Seq:           r.Seq,
				SampleID:      r.SampleID,
				Value:         r.Value,
				Unit:          r.Unit,
				Kind:          r.Kind,
				Generation:    r.Generation,
				CycleID:       r.CycleID,
				Operator:      r.Operator,
				TakenAt:       r.TakenAt,
				OriginVersion: adoptedVer,
				Description:   describe(r, adoptedVer, isEffective, in.Version),
			}
			chain = append(chain, attr)

			role, adoptedIn := roleOf(r, isEffective, adoptedVer, in.Version)
			weighings = append(weighings, model.WeighingRow{
				Reading:          *r,
				AdoptedInVersion: adoptedIn,
				Role:             role,
				Attribution:      attr.Description,
			})
		}

		effAttr := chain[len(chain)-1]
		// 有效行的归属描述补充"替代了谁", 让每条最终结果的来历一目了然。
		if len(rs) >= 2 {
			prev := rs[len(rs)-2]
			if effective.ID != prev.ID {
				effAttr.Description += fmt.Sprintf("；该样品此前称量 %s(%s)", prev.ID, kindLabel(prev.Kind))
			}
		}
		items = append(items, model.VersionItem{
			SampleID:  sampleID,
			Value:     effective.Value,
			Unit:      effective.Unit,
			Effective: effAttr,
			Chain:     chain,
		})

		us := unitStats[effective.Unit]
		if us == nil {
			us = &model.UnitStats{Unit: effective.Unit, Min: effective.Value, Max: effective.Value}
			unitStats[effective.Unit] = us
		}
		us.Count++
		us.Sum += effective.Value
		if effective.Value < us.Min {
			us.Min = effective.Value
		}
		if effective.Value > us.Max {
			us.Max = effective.Value
		}
	}

	units := make([]model.UnitStats, 0, len(unitStats))
	for _, us := range unitStats {
		if us.Count > 0 {
			us.Avg = us.Sum / float64(us.Count)
		}
		units = append(units, *us)
	}
	model.SortUnitStats(units)

	detailsJSON, err := model.CanonicalJSON(items)
	if err != nil {
		return nil, err
	}
	summary := model.Summary{
		BatchID:            in.Batch.ID,
		Version:            in.Version,
		SealedAt:           in.SealedAt,
		SampleCount:        len(items),
		ReadingCount:       len(in.Readings),
		NormalCount:        normalCount,
		RetestCount:        retestCount,
		ReworkReadingCount: reworkCount,
		Units:              units,
	}
	summaryJSON, err := model.CanonicalJSON(summary)
	if err != nil {
		return nil, err
	}

	header := model.VersionHeader{
		Format:        model.ExportFormat,
		BatchID:       in.Batch.ID,
		BatchName:     in.Batch.Name,
		Version:       in.Version,
		Label:         model.LabelOf(in.Version),
		Generation:    in.Batch.Generation,
		PrevVersion:   in.PrevVersion,
		SealKey:       in.SealKey,
		SealedAt:      in.SealedAt,
		Status:        string(model.StatusSealed),
		ItemCount:     len(items),
		ReadingCount:  len(in.Readings),
		DetailSHA256:  model.SHA256Hex(detailsJSON),
		SummarySHA256: model.SHA256Hex(summaryJSON),
		Generator:     generator,
	}

	return &model.Manifest{
		Header:    header,
		Details:   items,
		Summary:   summary,
		Weighings: weighings,
	}, nil
}

// roleOf 决定台账行角色与"被哪个版号采用"。
func roleOf(r *model.Reading, isEffective bool, adoptedVer int, thisVersion int) (role string, adoptedIn int) {
	switch {
	case isEffective && adoptedVer == 0:
		// 本轮新产生、在本版首次成为有效结果。
		return "effective", thisVersion
	case isEffective && adoptedVer != 0:
		// 本版仍沿用旧版已采用的称量。
		return "carried", adoptedVer
	case !isEffective && adoptedVer != 0:
		// 曾在旧版作为有效结果, 现在被更新称量替代。
		return "superseded", adoptedVer
	default:
		// 同一轮里被更新的复测替代, 从未进入任何封存版。
		return "superseded", 0
	}
}

func kindLabel(k model.ReadingKind) string {
	if k == model.KindRetest {
		return "复测"
	}
	return "普通读数"
}

// describe 生成单条称量的中文归属说明。
func describe(r *model.Reading, adoptedVer int, isEffective bool, thisVersion int) string {
	var b []byte
	add := func(s string) { b = append(b, s...) }
	add(kindLabel(r.Kind))
	add(" ")
	add(r.ID)
	if r.Generation > 0 {
		add(fmt.Sprintf("（返工轮次 %s）", r.CycleID))
	} else {
		add("（初始收集）")
	}
	if r.Operator != "" {
		add(fmt.Sprintf("，称量人 %s", r.Operator))
	}
	switch {
	case isEffective && adoptedVer == 0:
		add(fmt.Sprintf("，%s 采用为本版有效结果", model.LabelOf(thisVersion)))
	case isEffective && adoptedVer != 0:
		add(fmt.Sprintf("，%s 已采用，%s 沿用", model.LabelOf(adoptedVer), model.LabelOf(thisVersion)))
	case !isEffective && adoptedVer != 0:
		add(fmt.Sprintf("，曾由 %s 采用，现已被同一样品更新称量替代", model.LabelOf(adoptedVer)))
	default:
		add("，被同一样品的更新称量替代")
	}
	return string(b)
}
