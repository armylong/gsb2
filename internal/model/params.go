// Package model 定义冷却泵掉压风险的本地参数化序列模型。
//
// 模型是一个小型 GRU 循环网络：每个有效采样的四项读数先按参数里的
// 均值/尺度归一化，再与上一采样的隐藏状态一起做门控更新；风险概率由
// 当前隐藏状态经 logistic 头给出。隐藏状态是“历史”的唯一载体：
// 同一条开机记录从全零状态开始，逐采样因果推进；不同记录、不同泵号
// 之间绝不共享状态。
//
// 所有浮点运算都按固定顺序执行（矩阵乘按下标递增求和，不做并行归约，
// 不使用 FMA），因此同一份输入无论走单条入口、批量入口、多少并发、
// 是否按片段携带检查点状态，逐采样结果在同一二进制下逐位一致；与
// tools/oracle.py 的独立实现之间只差 libm/舍入量级（远小于 1e-9）。
package model

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
)

// Norm 是一项读数的归一化参数：x = (v - Mean) / Scale。
type Norm struct {
	Mean  float64 `json:"mean"`
	Scale float64 `json:"scale"`
}

// GRUParams 是 GRU 单元与 logistic 风险头的全部权重。
//
// 输入拼接向量 c = [x0,x1,x2,x3, h0..h_{H-1}]，长度 F+H：
//
//	z_i = sigmoid(bz_i + sum_j Wz[i][j] * c_j)
//	r_i = sigmoid(br_i + sum_j Wr[i][j] * c_j)
//	cand_i = tanh(bh_i + sum_{j<F} Wh[i][j]*x_j
//	                     + sum_{k}   Wh[i][F+k]*(r_k*h_k))
//	h'_i = (1-z_i)*h_i + z_i*cand_i
//	p    = sigmoid(bo + sum_i Wo[i]*h'_i)
type GRUParams struct {
	HiddenSize int         `json:"hidden_size"`
	WZ         [][]float64 `json:"w_z"` // H x (F+H)
	BZ         []float64   `json:"b_z"` // H
	WR         [][]float64 `json:"w_r"` // H x (F+H)
	BR         []float64   `json:"b_r"` // H
	WH         [][]float64 `json:"w_h"` // H x (F+H)
	BH         []float64   `json:"b_h"` // H
	WO         []float64   `json:"w_o"` // H
	BO         float64     `json:"b_o"`
}

// Params 是单条推断与批量推断共用的一份模型参数。
type Params struct {
	Schema                string  `json:"schema"`
	Model                 string  `json:"model"`
	Version               string  `json:"version"`
	HorizonSeconds        float64 `json:"horizon_seconds"`         // 预测窗口：接下来 30 秒
	SampleIntervalSeconds float64 `json:"sample_interval_seconds"` // 标称采样间隔（秒）
	AlertThreshold        float64 `json:"alert_threshold"`         // p >= 阈值即告警
	Normalization         struct {
		Pin  Norm `json:"pin"`
		Pout Norm `json:"pout"`
		Flow Norm `json:"flow"`
		Rpm  Norm `json:"rpm"`
	} `json:"normalization"`
	GRU GRUParams `json:"gru"`
}

// FeatureDim 是四项读数归一化后的特征维数。
const FeatureDim = 4

// Load 从 JSON 文件读取并校验模型参数。
func Load(path string) (*Params, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("读取模型参数 %s: %w", path, err)
	}
	p := &Params{}
	if err := json.Unmarshal(data, p); err != nil {
		return nil, fmt.Errorf("解析模型参数 %s: %w", path, err)
	}
	if err := p.Validate(); err != nil {
		return nil, fmt.Errorf("模型参数 %s 非法: %w", path, err)
	}
	return p, nil
}

func finite(name string, v float64) error {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return fmt.Errorf("%s 不是有限数", name)
	}
	return nil
}

func finiteSlice(name string, xs []float64) error {
	for i, v := range xs {
		if err := finite(fmt.Sprintf("%s[%d]", name, i), v); err != nil {
			return err
		}
	}
	return nil
}

func finiteMatrix(name string, m [][]float64, rows, cols int) error {
	if len(m) != rows {
		return fmt.Errorf("%s 应有 %d 行, 实际 %d", name, rows, len(m))
	}
	for i, row := range m {
		if len(row) != cols {
			return fmt.Errorf("%s[%d] 应有 %d 列, 实际 %d", name, i, cols, len(row))
		}
		if err := finiteSlice(fmt.Sprintf("%s[%d]", name, i), row); err != nil {
			return err
		}
	}
	return nil
}

// Validate 检查参数维度、有限性与阈值范围。
func (p *Params) Validate() error {
	if p.AlertThreshold < 0 || p.AlertThreshold > 1 {
		return fmt.Errorf("alert_threshold 必须在 [0,1], 实际 %v", p.AlertThreshold)
	}
	if p.HorizonSeconds <= 0 {
		return fmt.Errorf("horizon_seconds 必须为正")
	}
	if p.SampleIntervalSeconds <= 0 {
		return fmt.Errorf("sample_interval_seconds 必须为正")
	}
	n := p.Normalization
	for name, nm := range map[string]Norm{"pin": n.Pin, "pout": n.Pout, "flow": n.Flow, "rpm": n.Rpm} {
		if err := finite(name+".mean", nm.Mean); err != nil {
			return err
		}
		if nm.Scale <= 0 || math.IsNaN(nm.Scale) || math.IsInf(nm.Scale, 0) {
			return fmt.Errorf("%s.scale 必须为有限正数, 实际 %v", name, nm.Scale)
		}
	}
	g := p.GRU
	H := g.HiddenSize
	if H <= 0 {
		return fmt.Errorf("gru.hidden_size 必须为正")
	}
	C := FeatureDim + H
	if err := finiteMatrix("gru.w_z", g.WZ, H, C); err != nil {
		return err
	}
	if err := finiteMatrix("gru.w_r", g.WR, H, C); err != nil {
		return err
	}
	if err := finiteMatrix("gru.w_h", g.WH, H, C); err != nil {
		return err
	}
	if len(g.BZ) != H {
		return fmt.Errorf("gru.b_z 长度应为 %d, 实际 %d", H, len(g.BZ))
	}
	if len(g.BR) != H {
		return fmt.Errorf("gru.b_r 长度应为 %d, 实际 %d", H, len(g.BR))
	}
	if len(g.BH) != H {
		return fmt.Errorf("gru.b_h 长度应为 %d, 实际 %d", H, len(g.BH))
	}
	if len(g.WO) != H {
		return fmt.Errorf("gru.w_o 长度应为 %d, 实际 %d", H, len(g.WO))
	}
	if err := finiteSlice("gru.b_z", g.BZ); err != nil {
		return err
	}
	if err := finiteSlice("gru.b_r", g.BR); err != nil {
		return err
	}
	if err := finiteSlice("gru.b_h", g.BH); err != nil {
		return err
	}
	if err := finiteSlice("gru.w_o", g.WO); err != nil {
		return err
	}
	return finite("gru.b_o", g.BO)
}
