// Package record 定义开机巡检记录的输入/输出结构与流式 JSON 读写。
//
// 一条开机记录对应一次开机：泵号 PumpID 可以在多条记录中重复出现，
// 但 RecordID 全局唯一；模型状态按 RecordID 隔离，绝不按泵号复用。
package record

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"

	"pumprisk/internal/model"
)

// Sample 是输入中的一个采样位置。Valid=false 表示停采期间没有真实
// 采样（读数为 null 或显式 valid:false），该位置不产生风险。
type Sample struct {
	Seq   int64   `json:"seq"`
	Pin   float64 `json:"pin"`
	Pout  float64 `json:"pout"`
	Flow  float64 `json:"flow"`
	Rpm   float64 `json:"rpm"`
	Valid bool    `json:"valid"`

	seqSet bool
}

// Record 是一条开机记录。Samples 按采样序号排列，允许出现空读数位置、
// 序号跳变（停采段）以及空切片（空记录）。
type Record struct {
	RecordID string   `json:"record_id"`
	PumpID   string   `json:"pump_id"`
	Samples  []Sample `json:"samples"`
}

// Result 是一条开机记录的完整推断结果，字段顺序即交付顺序中的一条记录。
// Risks 只包含有效采样，按采样序号升序；空记录为非 nil 空切片，
// 序列化后是 "risks":[] 而不是 null。
type Result struct {
	RecordID       string       `json:"record_id"`
	PumpID         string       `json:"pump_id"`
	HorizonSeconds float64      `json:"horizon_seconds"`
	AlertThreshold float64      `json:"alert_threshold"`
	Risks          []model.Risk `json:"risks"`
}

// Source 是记录来源抽象（流式）。Next 返回 io.EOF 表示结束。
type Source interface {
	Next() (*Record, error)
}

// Sink 按原始记录顺序接收结果；Write 由顺序交付协程串行调用。
type Sink interface {
	WriteResult(*Result) error
	Close() error
}

// parseNullableFloat 解析可能为 null 的 JSON 数字。
func parseNullableFloat(raw json.RawMessage) (float64, bool, error) {
	t := bytes.TrimSpace(raw)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		return 0, false, nil
	}
	var v float64
	if err := json.Unmarshal(t, &v); err != nil {
		return 0, false, err
	}
	return v, true, nil
}

// UnmarshalJSON 同时支持两种采样写法：
//
//	行数组: [序号, 入口压力, 出口压力, 流量, 转速]，读数位置可为 null
//	对象:   {"seq":0,"pin":0.42,...}，缺字段或 null 视为停采位置
func (s *Sample) UnmarshalJSON(data []byte) error {
	t := bytes.TrimSpace(data)
	if len(t) == 0 || bytes.Equal(t, []byte("null")) {
		*s = Sample{Valid: false}
		return nil
	}
	if t[0] == '[' {
		var rows []json.RawMessage
		if err := json.Unmarshal(t, &rows); err != nil {
			return err
		}
		if len(rows) != 5 {
			return fmt.Errorf("采样行应为 [seq,pin,pout,flow,rpm] 五个字段, 实际 %d 个", len(rows))
		}
		// seq 显式为 null 时视为“未给序号”，交给 Normalize 按数组位置补号，
		// 与对象写法及 tools/oracle.py、tools/check_scale.py 的口径一致。
		if bytes.Equal(bytes.TrimSpace(rows[0]), []byte("null")) {
			s.seqSet = false
			s.Seq = 0
		} else {
			if err := json.Unmarshal(rows[0], &s.Seq); err != nil {
				return fmt.Errorf("采样序号不是整数: %w", err)
			}
			s.seqSet = true
		}
		var ok [4]bool
		var vals [4]float64
		var err error
		if vals[0], ok[0], err = parseNullableFloat(rows[1]); err != nil {
			return fmt.Errorf("入口压力非法: %w", err)
		}
		if vals[1], ok[1], err = parseNullableFloat(rows[2]); err != nil {
			return fmt.Errorf("出口压力非法: %w", err)
		}
		if vals[2], ok[2], err = parseNullableFloat(rows[3]); err != nil {
			return fmt.Errorf("流量非法: %w", err)
		}
		if vals[3], ok[3], err = parseNullableFloat(rows[4]); err != nil {
			return fmt.Errorf("转速非法: %w", err)
		}
		s.Pin, s.Pout, s.Flow, s.Rpm = vals[0], vals[1], vals[2], vals[3]
		s.Valid = ok[0] && ok[1] && ok[2] && ok[3]
		return nil
	}

	var aux struct {
		Seq   *int64   `json:"seq"`
		Pin   *float64 `json:"pin"`
		Pout  *float64 `json:"pout"`
		Flow  *float64 `json:"flow"`
		Rpm   *float64 `json:"rpm"`
		Valid *bool    `json:"valid"`
	}
	if err := json.Unmarshal(t, &aux); err != nil {
		return err
	}
	if aux.Seq != nil {
		s.Seq = *aux.Seq
		s.seqSet = true
	}
	if aux.Pin != nil {
		s.Pin = *aux.Pin
	}
	if aux.Pout != nil {
		s.Pout = *aux.Pout
	}
	if aux.Flow != nil {
		s.Flow = *aux.Flow
	}
	if aux.Rpm != nil {
		s.Rpm = *aux.Rpm
	}
	missing := aux.Pin == nil || aux.Pout == nil || aux.Flow == nil || aux.Rpm == nil
	s.Valid = !missing && (aux.Valid == nil || *aux.Valid)
	return nil
}

// NewSample 构造一个显式带采样序号的 Sample（供测试与程序化输入使用）。
func NewSample(seq int64, pin, pout, flow, rpm float64, valid bool) Sample {
	return Sample{Seq: seq, Pin: pin, Pout: pout, Flow: flow, Rpm: rpm, Valid: valid, seqSet: true}
}

// Normalize 补全缺失的采样序号（按数组位置），并保证空切片非 nil。
func (r *Record) Normalize() {
	if r.Samples == nil {
		r.Samples = []Sample{}
	}
	for i := range r.Samples {
		if !r.Samples[i].seqSet {
			r.Samples[i].Seq = int64(i)
		}
	}
}

// Readings 返回全部有效采样（保持记录内顺序）。停采位置被跳过，
// 序号跳变原样保留在 Reading.Seq 中。
func (r *Record) Readings() []model.Reading {
	out := make([]model.Reading, 0, len(r.Samples))
	for i := range r.Samples {
		s := &r.Samples[i]
		if !s.Valid {
			continue
		}
		out = append(out, model.Reading{
			Seq:  s.Seq,
			Pin:  s.Pin,
			Pout: s.Pout,
			Flow: s.Flow,
			Rpm:  s.Rpm,
		})
	}
	return out
}

// ValidCount 返回有效采样数。
func (r *Record) ValidCount() int {
	n := 0
	for i := range r.Samples {
		if r.Samples[i].Valid {
			n++
		}
	}
	return n
}

// ReadSingle 读取并解析单条记录文件（single 入口）。
func ReadSingle(rc io.Reader) (*Record, error) {
	data, err := io.ReadAll(rc)
	if err != nil {
		return nil, err
	}
	r := &Record{}
	if err := json.Unmarshal(data, r); err != nil {
		return nil, fmt.Errorf("解析单条记录: %w", err)
	}
	r.Normalize()
	if r.RecordID == "" {
		return nil, fmt.Errorf("记录缺少 record_id")
	}
	return r, nil
}
