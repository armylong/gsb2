package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"

	"pumprisk/internal/model"
)

type checkResult struct {
	Name   string  `json:"name"`
	OK     bool    `json:"ok"`
	Detail string  `json:"detail"`
	Value  float64 `json:"value,omitempty"`
}

type selftestReport struct {
	OK     bool          `json:"ok"`
	Params string        `json:"params"`
	Checks []checkResult `json:"checks"`
}

// runSelftest 用不依赖外部数据文件的内置场景验证模型口径的关键性质：
//   - 相同当前四项读数、不同历史 => 风险不同；
//   - 后续读数变化不影响前面已算出的风险（因果性）；
//   - 分段携带状态检查点与整条一次推断逐采样一致；
//   - 同输入重复推断确定性一致。
func runSelftest(args []string, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("selftest", flag.ContinueOnError)
	fs.SetOutput(stderr)
	paramsPath := addParamsFlag(fs)
	if err := fs.Parse(args); err != nil {
		return err
	}
	p, err := model.Load(*paramsPath)
	if err != nil {
		return err
	}

	rep := selftestReport{Params: *paramsPath, OK: true}
	add := func(name string, ok bool, detail string, value float64) {
		rep.Checks = append(rep.Checks, checkResult{Name: name, OK: ok, Detail: detail, Value: value})
		if !ok {
			rep.OK = false
		}
	}

	// 场景 1：两个采样当前四项读数完全相同，历史不同。
	same := model.Reading{Seq: 24, Pin: 0.3600, Pout: 0.7800, Flow: 108.0, Rpm: 1420.0}
	stableHist := stableHistory(same, 24, false)
	declineHist := declineHistory(same, 14)

	rStable := model.Infer(p, stableHist, model.State{})
	rDecline := model.Infer(p, declineHist, model.State{})
	pStable := rStable.Risks[len(rStable.Risks)-1].Probability
	pDecline := rDecline.Risks[len(rDecline.Risks)-1].Probability
	gap := math.Abs(pDecline - pStable)
	add("same-current-different-history", gap > 1e-6,
		fmt.Sprintf("相同读数 S=(0.36,0.78,108,1420): 平稳历史 p=%.12f, 掉压历史 p=%.12f, |Δp|=%.3e",
			pStable, pDecline, gap), gap)

	// 场景 2：因果冻结——改动后半段读数，前 7 个风险逐位不变。
	base := causalSequence()
	baseOut := model.Infer(p, base, model.State{})
	mutated := append([]model.Reading(nil), base...)
	for i := 7; i < len(mutated); i++ {
		mutated[i].Pin -= 0.2
		mutated[i].Pout -= 0.2
		mutated[i].Flow -= 40
		mutated[i].Rpm -= 200
	}
	mutOut := model.Infer(p, mutated, model.State{})
	maxEarlyDiff := 0.0
	for i := 0; i < 7; i++ {
		d := math.Abs(baseOut.Risks[i].Probability - mutOut.Risks[i].Probability)
		if d > maxEarlyDiff {
			maxEarlyDiff = d
		}
	}
	add("causal-earlier-risks-frozen", maxEarlyDiff == 0,
		fmt.Sprintf("篡改 seq>=7 的读数后, seq0..6 概率最大绝对差 %.3e", maxEarlyDiff), maxEarlyDiff)

	// 场景 3：分段（含 JSON 状态往返）与整条一致。
	whole := model.Infer(p, base, model.State{})
	var chained []model.Risk
	st := model.State{}
	maxSegDiff := 0.0
	for start := 0; start < len(base); start += 3 {
		end := min(start+3, len(base))
		seg := base[start:end]
		part := model.Infer(p, seg, st)
		// 模拟跨批次：状态经 JSON 完整精度序列化/反序列化。
		raw, err := model.EncodeState(part.EndState)
		if err != nil {
			return err
		}
		st, err = model.DecodeState(raw)
		if err != nil {
			return err
		}
		chained = append(chained, part.Risks...)
	}
	if len(chained) != len(whole.Risks) {
		add("segment-chain-matches-whole", false,
			fmt.Sprintf("采样数不一致 chained=%d whole=%d", len(chained), len(whole.Risks)), 0)
	} else {
		for i := range whole.Risks {
			d := math.Abs(chained[i].Probability - whole.Risks[i].Probability)
			if d > maxSegDiff {
				maxSegDiff = d
			}
			if chained[i].Alert != whole.Risks[i].Alert {
				add("segment-chain-matches-whole", false, "告警位不一致", 0)
				break
			}
		}
		add("segment-chain-matches-whole", maxSegDiff <= 1e-12,
			fmt.Sprintf("每 3 采样分段 + JSON 检查点往返, 概率最大绝对差 %.3e, 告警全一致", maxSegDiff), maxSegDiff)
	}

	// 场景 4：确定性重复。
	again := model.Infer(p, base, model.State{})
	maxRepeatDiff := 0.0
	for i := range whole.Risks {
		maxRepeatDiff = max(maxRepeatDiff, math.Abs(again.Risks[i].Probability-whole.Risks[i].Probability))
	}
	add("deterministic-repeat", maxRepeatDiff == 0,
		fmt.Sprintf("同输入两次推断概率最大绝对差 %.3e", maxRepeatDiff), maxRepeatDiff)

	data, _ := json.MarshalIndent(rep, "", "  ")
	fmt.Fprintln(stdout, string(data))
	if !rep.OK {
		return fmt.Errorf("selftest: 存在未通过的性质检查")
	}
	return nil
}

// stableHistory 构造前 n-1 个平稳采样，最后一个为 target。
func stableHistory(target model.Reading, n int, _ bool) []model.Reading {
	out := make([]model.Reading, 0, n)
	for i := 0; i < n-1; i++ {
		out = append(out, model.Reading{
			Seq: int64(i), Pin: 0.450 + float64(((i*37)%11)-5)*0.0008,
			Pout: 0.860 + float64(((i*29)%11)-5)*0.0012, Flow: 120 + float64(((i*17)%11)-5),
			Rpm: 1450 + float64(((i*13)%11)-5)*1.2,
		})
	}
	target.Seq = int64(n - 1)
	out = append(out, target)
	return out
}

// declineHistory 构造一段连续掉压轨迹，最后一个为 target（其 Seq 由
// target.Seq 给定）。
func declineHistory(target model.Reading, lastSeq int) []model.Reading {
	path := []model.Reading{
		{Seq: 0, Pin: 0.452, Pout: 0.862, Flow: 120.5, Rpm: 1451},
		{Seq: 1, Pin: 0.450, Pout: 0.860, Flow: 120.0, Rpm: 1450},
		{Seq: 2, Pin: 0.448, Pout: 0.858, Flow: 119.5, Rpm: 1449},
		{Seq: 3, Pin: 0.446, Pout: 0.856, Flow: 119.0, Rpm: 1448},
		{Seq: 4, Pin: 0.448, Pout: 0.858, Flow: 119.2, Rpm: 1449},
		{Seq: 5, Pin: 0.445, Pout: 0.855, Flow: 119.0, Rpm: 1448},
		{Seq: 6, Pin: 0.448, Pout: 0.858, Flow: 119.0, Rpm: 1448},
		{Seq: 7, Pin: 0.438, Pout: 0.846, Flow: 117.0, Rpm: 1444},
		{Seq: 8, Pin: 0.425, Pout: 0.832, Flow: 115.0, Rpm: 1439},
		{Seq: 9, Pin: 0.412, Pout: 0.818, Flow: 113.0, Rpm: 1435},
		{Seq: 10, Pin: 0.400, Pout: 0.806, Flow: 111.0, Rpm: 1431},
		{Seq: 11, Pin: 0.392, Pout: 0.798, Flow: 110.0, Rpm: 1428},
		{Seq: 12, Pin: 0.386, Pout: 0.792, Flow: 112.0, Rpm: 1430},
		{Seq: 13, Pin: 0.382, Pout: 0.788, Flow: 110.0, Rpm: 1426},
	}
	target.Seq = int64(lastSeq)
	return append(path, target)
}

func causalSequence() []model.Reading {
	base := stableHistory(model.Reading{Seq: 13, Pin: 0.300, Pout: 0.690, Flow: 93.0, Rpm: 1390}, 14, false)
	// 用明确的掉压尾段覆盖 stableHistory 生成的最后 7 个位置。
	tail := []model.Reading{
		{Seq: 7, Pin: 0.440, Pout: 0.850, Flow: 119.0, Rpm: 1448},
		{Seq: 8, Pin: 0.420, Pout: 0.830, Flow: 117.0, Rpm: 1442},
		{Seq: 9, Pin: 0.400, Pout: 0.810, Flow: 114.0, Rpm: 1435},
		{Seq: 10, Pin: 0.380, Pout: 0.790, Flow: 111.0, Rpm: 1428},
		{Seq: 11, Pin: 0.350, Pout: 0.760, Flow: 106.0, Rpm: 1418},
		{Seq: 12, Pin: 0.320, Pout: 0.720, Flow: 99.0, Rpm: 1405},
		{Seq: 13, Pin: 0.300, Pout: 0.690, Flow: 93.0, Rpm: 1390},
	}
	copy(base[7:14], tail)
	return base
}
