package model

import (
	"encoding/json"
	"math"
)

// Reading 是一个有效采样的四项读数与采样序号。
// 序号用于结果对齐与排序；模型本身按有效采样的先后顺序推进。
type Reading struct {
	Seq  int64   `json:"seq"`
	Pin  float64 `json:"pin"`  // 入口压力
	Pout float64 `json:"pout"` // 出口压力
	Flow float64 `json:"flow"` // 流量
	Rpm  float64 `json:"rpm"`  // 转速
}

// Risk 是单个有效采样的推断结果：未来 HorizonSeconds 秒内发生掉压的
// 概率，以及按参数阈值给出的告警位。
type Risk struct {
	Seq         int64   `json:"seq"`
	Probability float64 `json:"probability"`
	Alert       bool    `json:"alert"`
}

// State 是 GRU 在某一段之前的隐藏状态检查点。
// 新开机记录使用零值 State{}（等价于全零隐藏状态）；
// 片段续算时把上一段返回的 EndState 原样传入即可。
type State struct {
	H []float64 `json:"h"`
}

// SegmentOutput 是一段连续采样的推断结果与段末状态。
type SegmentOutput struct {
	Risks    []Risk
	EndState State
}

// Sigmoid 是模型唯一的非线性之一。为保证跨实现口径一致，显式写成
// 1/(1+exp(-x))，不依赖任何库的快捷函数。
func Sigmoid(x float64) float64 {
	return 1.0 / (1.0 + math.Exp(-x))
}

// Normalize 按参数把四项读数映射为模型输入特征，顺序固定为
// [入口压力, 出口压力, 流量, 转速]。
func Normalize(p *Params, r Reading) [FeatureDim]float64 {
	n := p.Normalization
	return [FeatureDim]float64{
		(r.Pin - n.Pin.Mean) / n.Pin.Scale,
		(r.Pout - n.Pout.Mean) / n.Pout.Scale,
		(r.Flow - n.Flow.Mean) / n.Flow.Scale,
		(r.Rpm - n.Rpm.Mean) / n.Rpm.Scale,
	}
}

func copyState(st State, H int) []float64 {
	h := make([]float64, H)
	if len(st.H) == H {
		copy(h, st.H)
	}
	// 长度不符（包括零值 State{}）一律按新记录的全零状态处理。
	return h
}

// Infer 对一段按序号排列的有效采样做因果序列推断。
//
// 每个采样 t 的输出只依赖 t 及之前的读数与历史状态，不依赖任何未来
// 采样；因此修改记录末尾的读数不会改变前面采样已经算出的风险。
// 运算顺序在所有调用路径（单条/批量/并发/分段）中完全一致：
// 矩阵乘按列下标递增累加，不做并行归约。
func Infer(p *Params, readings []Reading, init State) SegmentOutput {
	g := &p.GRU
	H := g.HiddenSize
	C := FeatureDim + H

	h := copyState(init, H)
	cat := make([]float64, C)
	z := make([]float64, H)
	r := make([]float64, H)
	hh := make([]float64, H)

	risks := make([]Risk, 0, len(readings))
	for _, rd := range readings {
		x := Normalize(p, rd)
		copy(cat[:FeatureDim], x[:])
		copy(cat[FeatureDim:], h)

		for i := 0; i < H; i++ {
			sumZ := g.BZ[i]
			rowZ := g.WZ[i]
			for j := 0; j < C; j++ {
				sumZ += rowZ[j] * cat[j]
			}
			z[i] = Sigmoid(sumZ)

			sumR := g.BR[i]
			rowR := g.WR[i]
			for j := 0; j < C; j++ {
				sumR += rowR[j] * cat[j]
			}
			r[i] = Sigmoid(sumR)
		}

		for i := 0; i < H; i++ {
			sumH := g.BH[i]
			rowH := g.WH[i]
			for j := 0; j < FeatureDim; j++ {
				sumH += rowH[j] * x[j]
			}
			for k := 0; k < H; k++ {
				sumH += rowH[FeatureDim+k] * (r[k] * h[k])
			}
			hh[i] = math.Tanh(sumH)
		}

		for i := 0; i < H; i++ {
			h[i] = (1.0-z[i])*h[i] + z[i]*hh[i]
		}

		logit := g.BO
		for i := 0; i < H; i++ {
			logit += g.WO[i] * h[i]
		}
		prob := Sigmoid(logit)
		risks = append(risks, Risk{
			Seq:         rd.Seq,
			Probability: prob,
			Alert:       prob >= p.AlertThreshold,
		})
	}

	return SegmentOutput{Risks: risks, EndState: State{H: h}}
}

// EncodeState / DecodeState 用完整精度的 JSON 在“不同批次/进程”之间
// 传递检查点。encoding/json 对 float64 使用最短且可往返的十进制表示，
// 因此往返后状态逐位不变。
func EncodeState(st State) ([]byte, error) {
	return json.Marshal(st)
}

func DecodeState(data []byte) (State, error) {
	var st State
	if err := json.Unmarshal(data, &st); err != nil {
		return State{}, err
	}
	return st, nil
}
