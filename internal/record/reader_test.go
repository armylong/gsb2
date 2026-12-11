package record

import (
	"errors"
	"io"
	"strings"
	"testing"
)

func TestSampleArrayAndObjectForms(t *testing.T) {
	var s1 Sample
	if err := s1.UnmarshalJSON([]byte(`[7,0.42,0.85,120,1450]`)); err != nil {
		t.Fatal(err)
	}
	if !s1.Valid || s1.Seq != 7 || s1.Pin != 0.42 || s1.Rpm != 1450 {
		t.Fatalf("行数组解析错误: %+v", s1)
	}

	var s2 Sample
	if err := s2.UnmarshalJSON([]byte(`[8,null,0.85,120,1450]`)); err != nil {
		t.Fatal(err)
	}
	if s2.Valid {
		t.Fatal("含 null 读数的行必须判为非有效采样")
	}

	var s3 Sample
	if err := s3.UnmarshalJSON([]byte(`{"seq":9,"pin":0.4,"pout":0.8,"flow":110,"rpm":1400}`)); err != nil {
		t.Fatal(err)
	}
	if !s3.Valid || s3.Seq != 9 {
		t.Fatalf("对象写法解析错误: %+v", s3)
	}

	var s4 Sample
	if err := s4.UnmarshalJSON([]byte(`{"seq":10,"pin":0.4,"pout":null,"flow":110,"rpm":1400}`)); err != nil {
		t.Fatal(err)
	}
	if s4.Valid {
		t.Fatal("对象缺读数必须非有效")
	}

	var s5 Sample
	if err := s5.UnmarshalJSON([]byte(`[11,0.4,0.8,110,null]`)); err != nil {
		t.Fatal(err)
	}
	if s5.Valid {
		t.Fatal("转速 null 必须非有效")
	}
}

func TestRecordReadingsSkipsGapsAndKeepsSeq(t *testing.T) {
	r := &Record{RecordID: "R1", PumpID: "P1", Samples: []Sample{
		{Seq: 0, Pin: 1, Pout: 2, Flow: 3, Rpm: 4, Valid: true, seqSet: true},
		{Seq: 4, Valid: false, seqSet: true}, // 停采位置
		{Seq: 5, Pin: 1, Pout: 2, Flow: 3, Rpm: 4, Valid: true, seqSet: true},
		{Seq: 10, Pin: 1, Pout: 2, Flow: 3, Rpm: 4, Valid: true, seqSet: true},
	}}
	r.Normalize()
	rd := r.Readings()
	if len(rd) != 3 {
		t.Fatalf("有效采样数应为 3, got %d", len(rd))
	}
	if rd[0].Seq != 0 || rd[1].Seq != 5 || rd[2].Seq != 10 {
		t.Fatalf("序号对齐错误: %+v", rd)
	}
	if r.ValidCount() != 3 {
		t.Fatalf("ValidCount=%d", r.ValidCount())
	}
}

func TestBatchReaderJSONL(t *testing.T) {
	input := `{"record_id":"A","pump_id":"P1","samples":[[0,0.4,0.8,120,1450]]}

{"record_id":"B","pump_id":"P2","samples":[]}
`
	br, err := OpenBatchReader(strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	first, err := br.Next()
	if err != nil {
		t.Fatal(err)
	}
	if first.RecordID != "A" || len(first.Readings()) != 1 {
		t.Fatalf("第一条错误: %+v", first)
	}
	second, err := br.Next()
	if err != nil {
		t.Fatal(err)
	}
	if second.RecordID != "B" || len(second.Samples) != 0 {
		t.Fatalf("空记录应保留且 Samples 非 nil: %+v", second)
	}
	if _, err := br.Next(); !errors.Is(err, io.EOF) {
		t.Fatalf("应返回 EOF, got %v", err)
	}
}

func TestBatchReaderJSONArray(t *testing.T) {
	input := `[
  {"record_id":"A","pump_id":"P1","samples":[[0,0.4,0.8,120,1450]]},
  {"record_id":"B","pump_id":"P1","samples":[[0,0.4,0.8,120,1450],[1,0.3,0.7,100,1400]]}
]`
	br, err := OpenBatchReader(strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	for {
		r, err := br.Next()
		if err != nil {
			if errors.Is(err, io.EOF) {
				break
			}
			t.Fatal(err)
		}
		ids = append(ids, r.RecordID)
	}
	if len(ids) != 2 || ids[0] != "A" || ids[1] != "B" {
		t.Fatalf("数组读取顺序错误: %v", ids)
	}
}

func TestBatchReaderEmptyInput(t *testing.T) {
	br, err := OpenBatchReader(strings.NewReader("   \n  "))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := br.Next(); err == nil {
		t.Fatal("空输入应立即 EOF")
	}
}

func TestReadSingleMissingID(t *testing.T) {
	if _, err := ReadSingle(strings.NewReader(`{"pump_id":"P1","samples":[]}`)); err == nil {
		t.Fatal("缺少 record_id 应报错")
	}
}

// 行数组首字段 seq 为 null 时，应与 Python 口径一致按数组位置补序号，
// 而不是把序号留成 0 导致两条风险 seq 撞键。
func TestSampleNullSeqFallsBackToIndex(t *testing.T) {
	r := &Record{RecordID: "Q", Samples: []Sample{}}
	for _, line := range []string{
		`[null,0.42,0.85,120,1450]`,
		`[null,0.40,0.80,110,1400]`,
	} {
		var s Sample
		if err := s.UnmarshalJSON([]byte(line)); err != nil {
			t.Fatal(err)
		}
		if s.seqSet {
			t.Fatal("null seq 不应标记为显式序号")
		}
		r.Samples = append(r.Samples, s)
	}
	r.Normalize()
	if r.Samples[0].Seq != 0 || r.Samples[1].Seq != 1 {
		t.Fatalf("null seq 应按位置补 0,1, got %d,%d", r.Samples[0].Seq, r.Samples[1].Seq)
	}
	rd := r.Readings()
	if len(rd) != 2 || rd[0].Seq != 0 || rd[1].Seq != 1 {
		t.Fatalf("有效采样序号错误: %+v", rd)
	}

	// 端到端走批量读取器（JSONL）。
	br, err := OpenBatchReader(strings.NewReader(
		`{"record_id":"Q","samples":[[null,0.42,0.85,120,1450],[null,0.40,0.80,110,1400]]}` + "\n"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := br.Next()
	if err != nil {
		t.Fatal(err)
	}
	seqs := []int64{}
	for _, rd := range got.Readings() {
		seqs = append(seqs, rd.Seq)
	}
	if len(seqs) != 2 || seqs[0] != 0 || seqs[1] != 1 {
		t.Fatalf("批量读取 null seq 对齐错误: %v", seqs)
	}
}
