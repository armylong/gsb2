// genparams 用固定种子生成模型参数 JSON。
//
// 用法（在仓库根目录）：
//
//	go run ./cmd/genparams -out config/model_params.json -seed 20261211 \
//	    -bo -0.35 -threshold 0.5
//	go run ./cmd/genparams -out config/model_params_alt.json -seed 49444 \
//	    -bo 0.15 -threshold 0.62
//
// 生成的参数即“本地给定参数”，单条入口、批量入口、Python 独立核对器
// 都只读取同一份 JSON；更换参数后所有入口按同一公式核对。
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math"
	"math/rand"
	"os"

	"pumprisk/internal/model"
)

func main() {
	out := flag.String("out", "config/model_params.json", "输出参数文件路径")
	seed := flag.Int64("seed", 20261211, "随机种子（固定即复现）")
	hidden := flag.Int("hidden", 6, "GRU 隐藏维数")
	bo := flag.Float64("bo", -0.35, "风险头偏置")
	threshold := flag.Float64("threshold", 0.5, "告警阈值")
	horizon := flag.Float64("horizon", 30, "预测窗口秒数")
	dt := flag.Float64("dt", 1, "标称采样间隔秒数")
	modelName := flag.String("name", "gru-pressure-drop-30s", "模型名")
	version := flag.String("version", "1.0.0", "参数版本")
	flag.Parse()

	p, err := generate(*seed, *hidden, *bo, *threshold, *horizon, *dt, *modelName, *version)
	if err != nil {
		fmt.Fprintln(os.Stderr, "生成参数失败:", err)
		os.Exit(1)
	}
	data, err := json.MarshalIndent(p, "", "  ")
	if err != nil {
		fmt.Fprintln(os.Stderr, "序列化失败:", err)
		os.Exit(1)
	}
	data = append(data, '\n')
	if err := os.WriteFile(*out, data, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, "写入失败:", err)
		os.Exit(1)
	}
	fmt.Printf("wrote %s (seed=%d hidden=%d threshold=%.2f)\n", *out, *seed, *hidden, *threshold)
}

func uniform(r *rand.Rand, scale float64) float64 {
	return (r.Float64()*2 - 1) * scale
}

func generate(seed int64, H int, bo, threshold, horizon, dt float64, name, version string) (*model.Params, error) {
	r := rand.New(rand.NewSource(seed))
	F := model.FeatureDim
	C := F + H

	// Xavier 风格尺度，使门控与候选的预激活方差适中。
	gateScale := math.Sqrt(6.0 / float64(C+H))
	candScale := math.Sqrt(6.0 / float64(C+H))
	headScale := math.Sqrt(6.0 / float64(H+1))

	p := &model.Params{
		Schema:                "pumprisk.params/v1",
		Model:                 name,
		Version:               version,
		HorizonSeconds:        horizon,
		SampleIntervalSeconds: dt,
		AlertThreshold:        threshold,
	}
	p.Normalization.Pin = model.Norm{Mean: 0.450, Scale: 0.080}
	p.Normalization.Pout = model.Norm{Mean: 0.850, Scale: 0.120}
	p.Normalization.Flow = model.Norm{Mean: 120.0, Scale: 25.0}
	p.Normalization.Rpm = model.Norm{Mean: 1450.0, Scale: 150.0}

	g := &p.GRU
	g.HiddenSize = H
	g.WZ = matrix(r, H, C, gateScale)
	g.WR = matrix(r, H, C, gateScale)
	g.WH = matrix(r, H, C, candScale)
	g.BZ = vec(r, H, 0.10) // 轻微偏向保留旧状态
	g.BR = vec(r, H, 0.00)
	g.BH = vec(r, H, 0.00)
	g.WO = vec(r, H, headScale)
	g.BO = bo

	if err := p.Validate(); err != nil {
		return nil, err
	}
	return p, nil
}

func matrix(r *rand.Rand, rows, cols int, scale float64) [][]float64 {
	m := make([][]float64, rows)
	for i := range m {
		m[i] = make([]float64, cols)
		for j := range m[i] {
			m[i][j] = uniform(r, scale)
		}
	}
	return m
}

func vec(r *rand.Rand, n int, scale float64) []float64 {
	v := make([]float64, n)
	for i := range v {
		v[i] = uniform(r, scale)
	}
	return v
}
