package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"

	"pumprisk/internal/model"
	"pumprisk/internal/record"
)

// segmentRequest 是跨批次片段计算的输入：一段连续有效采样 + 段起点状态。
// Samples 复用记录采样的两种 JSON 写法（行数组/对象，支持 null 缺口）。
type segmentRequest struct {
	RecordID     string          `json:"record_id"`
	PumpID       string          `json:"pump_id"`
	SegmentIndex int             `json:"segment_index"`
	InitState    []float64       `json:"init_state"`
	Samples      []record.Sample `json:"samples"`
}

type segmentResponse struct {
	RecordID     string       `json:"record_id"`
	PumpID       string       `json:"pump_id"`
	SegmentIndex int          `json:"segment_index"`
	Risks        []model.Risk `json:"risks"`
	EndState     []float64    `json:"end_state"`
}

func runSegment(args []string, stdin io.Reader, stdout, stderr io.Writer) error {
	fs := flag.NewFlagSet("segment", flag.ContinueOnError)
	fs.SetOutput(stderr)
	paramsPath := addParamsFlag(fs)
	input := fs.String("input", "", "片段请求 JSON 路径，- 表示标准输入")
	output := fs.String("output", "-", "输出路径，- 表示标准输出")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *input == "" {
		return fmt.Errorf("segment 需要 --input")
	}
	p, err := model.Load(*paramsPath)
	if err != nil {
		return err
	}

	var in io.Reader = stdin
	if *input != "-" {
		f, err := os.Open(*input)
		if err != nil {
			return fmt.Errorf("打开片段请求 %s: %w", *input, err)
		}
		defer f.Close()
		in = f
	}
	data, err := io.ReadAll(in)
	if err != nil {
		return err
	}
	req := &segmentRequest{}
	if err := json.Unmarshal(data, req); err != nil {
		return fmt.Errorf("解析片段请求: %w", err)
	}
	if req.RecordID == "" {
		return fmt.Errorf("片段请求缺少 record_id")
	}

	rec := &record.Record{RecordID: req.RecordID, PumpID: req.PumpID, Samples: req.Samples}
	rec.Normalize()
	readings := rec.Readings()

	out := model.Infer(p, readings, model.State{H: req.InitState})
	resp := segmentResponse{
		RecordID:     req.RecordID,
		PumpID:       req.PumpID,
		SegmentIndex: req.SegmentIndex,
		Risks:        out.Risks,
		EndState:     out.EndState.H,
	}
	if resp.Risks == nil {
		resp.Risks = []model.Risk{}
	}

	w, closer, err := openOutput(*output, stdout)
	if err != nil {
		return err
	}
	if closer != nil {
		defer closer.Close()
	}
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	return enc.Encode(resp)
}
