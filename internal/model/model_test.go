package model

import (
	"math"
	"testing"
)

func TestLoadCommittedParams(t *testing.T) {
	for _, path := range []string{"../../config/model_params.json", "../../config/model_params_alt.json"} {
		p, err := Load(path)
		if err != nil {
			t.Fatalf("Load(%s): %v", path, err)
		}
		if p.GRU.HiddenSize != 6 || len(p.GRU.WZ) != 6 {
			t.Fatalf("参数维度异常: %+v", p.GRU)
		}
		if p.HorizonSeconds != 30 {
			t.Fatalf("horizon 应为 30, got %v", p.HorizonSeconds)
		}
	}
}

func TestInvalidParamsRejected(t *testing.T) {
	p := mustDefault(t)
	bad := *p
	bad.AlertThreshold = 1.5
	if err := bad.Validate(); err == nil {
		t.Fatal("阈值越界应校验失败")
	}
	bad2 := *p
	bad2.GRU = p.GRU
	bad2.Normalization.Pin.Scale = 0
	if err := bad2.Validate(); err == nil {
		t.Fatal("scale=0 应校验失败")
	}
}

func mustDefault(t *testing.T) *Params {
	t.Helper()
	p, err := Load("../../config/model_params.json")
	if err != nil {
		t.Fatal(err)
	}
	return p
}

// 构造两个序列：末尾采样的四项读数完全相同，但历史不同。
func pairingSequences() (stable, decline []Reading, snap Reading) {
	snap = Reading{Seq: 24, Pin: 0.36, Pout: 0.78, Flow: 108, Rpm: 1420}
	stable = make([]Reading, 0, 25)
	for i := 0; i < 24; i++ {
		stable = append(stable, Reading{
			Seq:  int64(i),
			Pin:  0.45 + float64(((i*37)%11)-5)*0.0008,
			Pout: 0.86 + float64(((i*29)%11)-5)*0.0012,
			Flow: 120 + float64(((i*17)%11)-5),
			Rpm:  1450 + float64(((i*13)%11)-5)*1.2,
		})
	}
	stable = append(stable, snap)

	decline = []Reading{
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
		{Seq: 14, Pin: snap.Pin, Pout: snap.Pout, Flow: snap.Flow, Rpm: snap.Rpm},
	}
	return stable, decline, snap
}

func TestSameCurrentReadingsDifferentHistory(t *testing.T) {
	p := mustDefault(t)
	stable, decline, snap := pairingSequences()
	rs := Infer(p, stable, State{})
	rd := Infer(p, decline, State{})
	ps := rs.Risks[len(rs.Risks)-1]
	pd := rd.Risks[len(rd.Risks)-1]
	if ps.Seq != snap.Seq || pd.Seq != 14 {
		t.Fatalf("序号对齐错误: %+v %+v", ps, pd)
	}
	if math.Abs(ps.Probability-pd.Probability) <= 1e-6 {
		t.Fatalf("相同当前读数但历史不同, 风险却相同: %v vs %v", ps.Probability, pd.Probability)
	}
	t.Logf("相同读数 %+v\n  平稳历史 p=%.12f alert=%v\n  掉压历史 p=%.12f alert=%v Δ=%.3e",
		snap, ps.Probability, ps.Alert, pd.Probability, pd.Alert,
		math.Abs(ps.Probability-pd.Probability))
}

func TestCausalEarlierRisksFrozen(t *testing.T) {
	p := mustDefault(t)
	seq, _, _ := pairingSequences()
	base := Infer(p, seq, State{})
	mut := append([]Reading(nil), seq...)
	for i := 20; i < len(mut); i++ {
		mut[i].Pin -= 0.3
		mut[i].Pout -= 0.3
	}
	changed := Infer(p, mut, State{})
	for i := 0; i < 20; i++ {
		if base.Risks[i].Probability != changed.Risks[i].Probability {
			t.Fatalf("篡改尾部后前面第 %d 个风险变化: %.17g vs %.17g",
				i, base.Risks[i].Probability, changed.Risks[i].Probability)
		}
	}
}

func TestDeterministicAndAlertThreshold(t *testing.T) {
	p := mustDefault(t)
	seq, _, _ := pairingSequences()
	a := Infer(p, seq, State{})
	b := Infer(p, seq, State{})
	for i := range a.Risks {
		if a.Risks[i].Probability != b.Risks[i].Probability {
			t.Fatalf("重复推断不确定 at %d", i)
		}
		wantAlert := a.Risks[i].Probability >= p.AlertThreshold
		if a.Risks[i].Alert != wantAlert {
			t.Fatalf("告警位与阈值口径不符 at %d", i)
		}
	}
}

func TestSegmentChainEqualsWhole(t *testing.T) {
	p := mustDefault(t)
	seq, _, _ := pairingSequences()
	whole := Infer(p, seq, State{})

	for _, segSize := range []int{1, 2, 3, 5, 7, 13, 1000} {
		t.Run("seg="+itoa(segSize), func(t *testing.T) {
			var chained []Risk
			st := State{}
			for start := 0; start < len(seq); start += segSize {
				end := min(start+segSize, len(seq))
				part := Infer(p, seq[start:end], st)
				// 经过 JSON 检查点往返，模拟跨批次传递。
				raw, err := EncodeState(part.EndState)
				if err != nil {
					t.Fatal(err)
				}
				st, err = DecodeState(raw)
				if err != nil {
					t.Fatal(err)
				}
				chained = append(chained, part.Risks...)
			}
			if len(chained) != len(whole.Risks) {
				t.Fatalf("风险数 %d != %d", len(chained), len(whole.Risks))
			}
			maxDiff := 0.0
			for i := range whole.Risks {
				d := math.Abs(chained[i].Probability - whole.Risks[i].Probability)
				if d > maxDiff {
					maxDiff = d
				}
				if chained[i].Alert != whole.Risks[i].Alert {
					t.Fatalf("seg=%d at %d 告警不一致", segSize, i)
				}
				if chained[i].Seq != whole.Risks[i].Seq {
					t.Fatalf("seg=%d at %d seq 不一致", segSize, i)
				}
			}
			if maxDiff > 1e-12 {
				t.Fatalf("seg=%d 最大概率差 %.3e 超过 1e-12", segSize, maxDiff)
			}
			if maxDiff != 0 {
				t.Logf("seg=%d maxDiff=%g（JSON 往返后理论上仍应逐位）", segSize, maxDiff)
			}
		})
	}
}

func TestStateCheckpointSemantics(t *testing.T) {
	p := mustDefault(t)
	seq, _, _ := pairingSequences()
	first := Infer(p, seq[:5], State{})

	// 维数不符的检查点（如损坏/跨版本）按新记录全零状态处理。
	badLen := Infer(p, seq[:5], State{H: []float64{1, 2, 3}})
	for i := range first.Risks {
		if badLen.Risks[i].Probability != first.Risks[i].Probability {
			t.Fatalf("维数不符状态应回退全零, at %d", i)
		}
	}

	// 合法的非零检查点会真实影响后续概率（历史通过状态传递）。
	dirty := Infer(p, seq[:5], State{H: []float64{999, 999, 999, 999, 999, 999}})
	if dirty.Risks[0].Probability == first.Risks[0].Probability {
		t.Fatal("非零初始状态未影响推断")
	}

	// 零值 State{} 等价全零，重复首跑逐位一致。
	zero := Infer(p, seq[:5], State{})
	for i := range first.Risks {
		if first.Risks[i].Probability != zero.Risks[i].Probability {
			t.Fatal("零状态重复推断不一致")
		}
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}
