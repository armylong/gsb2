package weave_test

import (
	"testing"

	"colcheck/internal/parse"
	"colcheck/internal/store"
	"colcheck/internal/weave"
)

func segs(pairs ...string) []parse.Segment {
	if len(pairs)%2 != 0 {
		panic("segs 需要名称/宽度成对")
	}
	out := make([]parse.Segment, 0, len(pairs)/2)
	for i := 0; i < len(pairs); i += 2 {
		w := int64(pairs[i+1][0] - '0')
		out = append(out, parse.Segment{Name: pairs[i], Width: w})
	}
	return out
}

// buildStore 用与解析器相同的追加协议手工构造 AST。
func buildStore(t *testing.T, useSpool bool) store.Store {
	t.Helper()
	if useSpool {
		store.SetMemThreshold(0) // 第一条节点后即迁移磁盘，强制走假脱机
	} else {
		store.SetMemThreshold(40000)
	}
	t.Cleanup(func() { store.SetMemThreshold(40000) })
	st := store.New(t.TempDir())
	// 结构：
	//  row L          (织行1)
	//  flip 2:        (外层换边)
	//    row R        (织行)
	//    flip 2:      (内层换边)
	//      row L
	//    end
	//  end
	pos := parse.Pos{Roll: 1, Line: 1, Col: 1}
	st.AppendRow("左", segs("A", "4", "B", "6"), pos)
	st.AppendBegin(parse.KindFlip, 2, pos)
	outerBegin := int64(1)
	st.AppendRow("右", segs("B", "5", "A", "5"), pos)
	st.AppendBegin(parse.KindFlip, 2, pos)
	innerBegin := int64(3)
	st.AppendRow("左", segs("A", "10"), pos)
	// 内层体一次展开 1 行，总 2 行。
	st.AppendEnd(5, innerBegin, 1, 2, parse.KindFlip, 2, pos)
	// 外层体一次展开 1(右行)+2(内层)=3 行，总 6 行。
	st.AppendEnd(7, outerBegin, 3, 6, parse.KindFlip, 2, pos)
	return st
}

func TestNestedFlipsMemoryAndSpool(t *testing.T) {
	for _, spool := range []bool{false, true} {
		st := buildStore(t, spool)
		colors := map[string]string{"A": "本白", "B": "靛蓝"}
		var rows []weave.Row
		if err := weave.Walk(st, colors, func(r weave.Row) error {
			rows = append(rows, r)
			return nil
		}); err != nil {
			t.Fatalf("Walk 失败: %v", err)
		}
		if len(rows) != 7 { // 1 + 2*3
			t.Fatalf("spool=%v 应有 7 织行，实际 %d", spool, len(rows))
		}
		// 期望（源行序，换边次数，实际开工边）：
		want := []struct {
			side  string
			flips int
			name  string
		}{
			{"左", 0, "A"}, // 织行1
			{"右", 0, "B"}, // 外层 iter0 右行，无翻转
			{"左", 0, "A"}, // 内层 iter0 左行 + 外层0
			{"右", 1, "A"}, // 内层 iter1：左行翻转1 -> 右
			{"左", 1, "B"}, // 外层 iter1：右行翻转1 -> 左
			{"右", 1, "A"}, // 内层 iter0(左行) + 外层1 -> 右
			{"左", 2, "A"}, // 内层 iter1 + 外层1 = 翻转2（抵消回左行原样）
		}
		for i, w := range want {
			if rows[i].StartSide != w.side || rows[i].Flips != w.flips {
				t.Fatalf("spool=%v 织行%d: 得到 边=%s 翻转=%d， want 边=%s 翻转=%d",
					spool, i+1, rows[i].StartSide, rows[i].Flips, w.side, w.flips)
			}
			if rows[i].Segs[0].Full != colors[rows[i].Segs[0].Name] {
				t.Fatalf("spool=%v 织行%d 色名解析错误", spool, i+1)
			}
		}
		// 两次换边抵消的那行：左行翻转偶数后仍是左开工，色段从列1开始。
		last := rows[6]
		if last.Segs[0].From != 1 || last.Segs[0].To != 1 {
			t.Fatalf("抵消行位置错误: %+v", last.Segs[0])
		}
		st.Close()
	}
}

func TestPlaceRightStart(t *testing.T) {
	segs := []parse.Segment{{Name: "X", Width: 30}, {Name: "Y", Width: 70}}
	got := weave.Place(segs, true, map[string]string{"X": "甲", "Y": "乙"})
	// 右开工：记录顺序 X,Y 实际在布正面右、左，输出应反转为 Y,X。
	if got[0].Name != "Y" || got[0].From != 1 || got[0].To != 70 {
		t.Fatalf("右开工首段错误: %+v", got[0])
	}
	if got[1].Name != "X" || got[1].From != 71 || got[1].To != 100 {
		t.Fatalf("右开工次段错误: %+v", got[1])
	}
	if got[0].Index != 1 || got[1].Index != 2 {
		t.Fatalf("输出序号未按布正面重排")
	}

	left := weave.Place(segs, false, nil)
	if left[0].From != 1 || left[0].To != 30 || left[1].From != 31 {
		t.Fatalf("左开工位置错误: %+v", left)
	}
}

func TestCheckWidths(t *testing.T) {
	st := store.New(t.TempDir())
	pos := parse.Pos{Roll: 1, Line: 2}
	st.AppendRow("左", []parse.Segment{{Name: "A", Width: 40}, {Name: "Z", Width: 70}}, pos)
	diags := weave.CheckWidths(st, 100, true, map[string]string{"A": "甲"}, parse.Pos{Roll: 1, Line: 1})
	if len(diags) != 2 {
		t.Fatalf("期望 2 条诊断(宽度不符+未登记色名)，实际 %d: %+v", len(diags), diags)
	}
}
