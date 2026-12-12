package coldstore

import (
	"errors"
	"testing"
)

// TestApplyBatch 批量提交：整批原子、逐笔幂等、序列号连续。
func TestApplyBatch(t *testing.T) {
	s, _ := openTempStore(t)
	reqs := make([]*Request, 0, 10)
	for i := 0; i < 10; i++ {
		reqs = append(reqs, ci("batch", uint64(i+1),
			"BX"+padID(i), "L1", int64(100+i)))
	}
	rcs, err := s.ApplyBatch(reqs)
	if err != nil {
		t.Fatalf("ApplyBatch: %v", err)
	}
	if len(rcs) != 10 {
		t.Fatalf("回单数 %d != 10", len(rcs))
	}
	for i, rc := range rcs {
		if rc.Seq != uint64(i+1) {
			t.Fatalf("第 %d 笔序列号 %d 不连续", i, rc.Seq)
		}
	}
	h, _ := s.HeadSeq()
	if h != 10 {
		t.Fatalf("head=%d 期望 10", h)
	}

	// 重发整批：逐笔命中原回单，不产生新序列号、不重复算重量。
	again, err := s.ApplyBatch(reqs)
	if err != nil {
		t.Fatalf("批量重发: %v", err)
	}
	for i, rc := range again {
		if rc.Seq != rcs[i].Seq {
			t.Fatalf("重发序列号漂移: %d vs %d", rc.Seq, rcs[i].Seq)
		}
	}
	h2, _ := s.HeadSeq()
	if h2 != 10 {
		t.Fatalf("批量重发产生了新提交 head=%d", h2)
	}
	snap, _ := s.Head()
	defer snap.Close()
	// 100+101+...+109 = 1045。
	if w, _ := snap.TotalWeightAt(0); w != 1045 {
		t.Fatalf("批量总重错误: %d", w)
	}
}

// TestApplyBatchAtomic 任一笔冲突 => 整批回滚零写入。
func TestApplyBatchAtomic(t *testing.T) {
	s, _ := openTempStore(t)
	mustApply(t, s, ci("a", 1, "dup", "L1", 50))
	reqs := []*Request{
		ci("a", 2, "new1", "L1", 10),
		ci("a", 3, "dup", "L2", 20), // dup 已在库 => 冲突
	}
	if _, err := s.ApplyBatch(reqs); !errors.Is(err, ErrConflict) {
		t.Fatalf("期望冲突, 实际 %v", err)
	}
	h, _ := s.HeadSeq()
	if h != 1 {
		t.Fatalf("失败批次产生了写入 head=%d", h)
	}
	snap, _ := s.Head()
	defer snap.Close()
	if _, err := snap.BoxAt("new1", 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("回滚不彻底, new1 被写入: %v", err)
	}
}

func padID(i int) string {
	const digits = "0123456789"
	out := make([]byte, 4)
	for j := 3; j >= 0; j-- {
		out[j] = digits[i%10]
		i /= 10
	}
	return string(out)
}
