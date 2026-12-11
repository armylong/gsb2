// Command genscale 生成需求 6 描述的本机规模数据集（JSONL）：
//
//	--records 60000 --valid 3000000
//
// 其中默认包含 1 条 120000 采样的长记录、240 条空记录、2400 条单采样
// 记录，以及大量带停采缺口（null 行/序号跳变/缺字段行）的记录；
// 泵号在 P-01..P-12 间循环复用。有效采样总数严格等于 --valid。
//
// 生成过程流式写盘，不在内存持有全部数据。
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"time"
)

type genRecord struct {
	RecordID string  `json:"record_id"`
	PumpID   string  `json:"pump_id"`
	Samples  [][]any `json:"samples"`
}

type manifest struct {
	Seed             int64   `json:"seed"`
	Out              string  `json:"out"`
	Records          int     `json:"records"`
	ValidSamples     int     `json:"valid_samples"`
	LongRecordID     string  `json:"long_record_id"`
	LongSamples      int     `json:"long_samples"`
	EmptyRecords     int     `json:"empty_records"`
	OneSampleRecords int     `json:"one_sample_records"`
	GapRecords       int     `json:"gap_records"`
	Bytes            int64   `json:"bytes"`
	ElapsedSeconds   float64 `json:"elapsed_seconds"`
}

func main() {
	out := flag.String("out", "tmp/scale/batch.jsonl", "输出 JSONL 路径")
	nRecords := flag.Int("records", 60000, "开机记录数")
	validTotal := flag.Int("valid", 3_000_000, "有效采样总数")
	longSamples := flag.Int("long-samples", 120_000, "超长记录有效采样数（>100000）")
	longAt := flag.Int("long-at", 0, "长记录所在的原始序号（从 0 开始）")
	emptyN := flag.Int("empty", 240, "空记录数")
	oneN := flag.Int("one", 2400, "单采样记录数")
	seed := flag.Int64("seed", 49444, "随机种子")
	flag.Parse()

	if *nRecords <= *emptyN+*oneN+1 {
		fatal("记录数不足以容纳空/单/长记录")
	}
	if *longAt < 0 || *longAt >= *nRecords {
		fatal("long-at 越界")
	}
	start := time.Now()

	if err := os.MkdirAll(dirOf(*out), 0o755); err != nil {
		fatal(err)
	}
	f, err := os.Create(*out)
	if err != nil {
		fatal(err)
	}
	defer f.Close()

	enc := json.NewEncoder(f)
	enc.SetEscapeHTML(false)

	// 类别分配：先标记长记录，再用等距落点布置空/单采样记录，
	// 保证确定性且互不重叠。
	category := make([]byte, *nRecords) // 0=normal 1=long 2=empty 3=one
	category[*longAt] = 1
	place := func(cat byte, count int, stride int) {
		placed := 0
		for i := (stride / 2) % *nRecords; placed < count; i = (i + stride) % *nRecords {
			if category[i] == 0 {
				category[i] = cat
				placed++
			}
			if i == (stride/2)%*nRecords && placed == 0 {
				// 理论上不会发生；防止极端参数死循环。
				for j := 0; j < *nRecords && placed < count; j++ {
					if category[j] == 0 {
						category[j] = cat
						placed++
					}
				}
				return
			}
		}
	}
	place(2, *emptyN, 251)
	place(3, *oneN, 37)

	normalCount := 0
	for _, c := range category {
		if c == 0 {
			normalCount++
		}
	}
	normalBudget := *validTotal - *longSamples - *oneN
	if normalBudget < normalCount*10 {
		fatal(fmt.Sprintf("有效采样预算不足: normalBudget=%d normalRecords=%d", normalBudget, normalCount))
	}

	// 普通记录长度基底 20..60，再把剩余预算均摊，最后一条补差。
	lens := make([]int, 0, normalCount)
	baseSum := 0
	rng := rand.New(rand.NewSource(*seed ^ 0x5eed))
	for i := 0; i < normalCount; i++ {
		L := 20 + rng.Intn(41)
		lens = append(lens, L)
		baseSum += L
	}
	remain := normalBudget - baseSum
	q := remain / normalCount
	rem := remain % normalCount
	for i := range lens {
		lens[i] += q
		if i < rem {
			lens[i]++
		}
	}

	longID := fmt.Sprintf("R-%06d", *longAt)
	emptySeen, oneSeen, gapSeen, writtenValid := 0, 0, 0, 0
	normalIdx := 0

	for recIdx := 0; recIdx < *nRecords; recIdx++ {
		id := fmt.Sprintf("R-%06d", recIdx)
		pump := fmt.Sprintf("P-%02d", 1+recIdx%12)
		var nValid int
		switch category[recIdx] {
		case 1:
			nValid = *longSamples
		case 2:
			nValid = 0
			emptySeen++
		case 3:
			nValid = 1
			oneSeen++
		default:
			nValid = lens[normalIdx]
			normalIdx++
		}
		writtenValid += nValid

		recRng := rand.New(rand.NewSource(*seed + int64(recIdx)*1000003))
		samples := buildSamples(recRng, recIdx, nValid, category[recIdx] == 0 && recIdx%20 == 0)
		if hasGap(samples) {
			gapSeen++
		}
		rec := genRecord{RecordID: id, PumpID: pump, Samples: samples}
		if err := enc.Encode(rec); err != nil {
			fatal(err)
		}
		if recIdx%10000 == 0 {
			fmt.Fprintf(os.Stderr, "生成进度 %d/%d 记录, 已写有效采样 %d\n", recIdx, *nRecords, writtenValid)
		}
	}
	if err := f.Close(); err != nil {
		fatal(err)
	}
	if writtenValid != *validTotal {
		fatal(fmt.Sprintf("有效采样总数不符: 期望 %d 实际 %d", *validTotal, writtenValid))
	}
	fi, _ := os.Stat(*out)
	m := manifest{
		Seed: *seed, Out: *out, Records: *nRecords, ValidSamples: writtenValid,
		LongRecordID: longID, LongSamples: *longSamples,
		EmptyRecords: emptySeen, OneSampleRecords: oneSeen, GapRecords: gapSeen,
		Bytes: fi.Size(), ElapsedSeconds: float64(time.Since(start).Milliseconds()) / 1000.0,
	}
	data, _ := json.MarshalIndent(m, "", "  ")
	fmt.Println(string(data))
}

// buildSamples 生成一条记录的行数组。gapEligible 时插入停采缺口。
// 返回的行中有效行数严格等于 nValid。
func buildSamples(r *rand.Rand, recIdx, nValid int, gapEligible bool) [][]any {
	rows := make([][]any, 0, nValid+8)
	seq := int64(0)
	// 约 1/500 的记录含一段明显掉压（用于产生真实告警分布）。
	decline := recIdx%500 == 17 && nValid >= 40
	declineStart := nValid * 3 / 4

	for j := 0; j < nValid; j++ {
		// 在若干有效采样前插入停采位置。
		if gapEligible && j > 0 && j < nValid-1 && r.Intn(100) < 6 {
			gapJump := 1 + r.Intn(4)
			rows = append(rows, []any{seq, nil, nil, nil, nil})
			seq += int64(gapJump)
			if r.Intn(2) == 0 {
				// 缺一项读数的非有效行（序号单独占位）。
				rows = append(rows, []any{seq, 0.42, nil, 117.0, 1440.0})
				seq++
			}
		}

		pin, pout, flow, rpm := nominal(recIdx, j, nValid, r, decline, declineStart)
		rows = append(rows, []any{seq, pin, pout, flow, rpm})
		seq++
	}
	return rows
}

func nominal(recIdx, j, n int, r *rand.Rand, decline bool, start int) (float64, float64, float64, float64) {
	// 每条记录有自己的基线偏移，模拟不同泵/工况。
	basePin := 0.42 + float64(recIdx%7)*0.006
	basePout := 0.84 + float64(recIdx%5)*0.008
	baseFlow := 112.0 + float64(recIdx%9)*1.6
	baseRpm := 1430.0 + float64(recIdx%11)*4.0

	noise := func(scale float64) float64 { return (r.Float64()*2 - 1) * scale }
	pin := basePin + noise(0.004)
	pout := basePout + noise(0.006)
	flow := baseFlow + noise(1.1)
	rpm := baseRpm + noise(5.0)

	if decline && j >= start {
		t := float64(j-start) / float64(max(1, n-start))
		pin -= 0.16 * t
		pout -= 0.20 * t
		flow -= 34 * t
		rpm -= 90 * t
	}
	return round4(pin), round4(pout), round2(flow), round1(rpm)
}

func hasGap(rows [][]any) bool {
	for _, row := range rows {
		for _, v := range row[1:] {
			if v == nil {
				return true
			}
		}
	}
	return false
}

func dirOf(p string) string {
	for i := len(p) - 1; i >= 0; i-- {
		if p[i] == '/' {
			if i == 0 {
				return "/"
			}
			return p[:i]
		}
	}
	return "."
}

func round4(v float64) float64 { return float64(int(v*10000+sign(v)*0.5)) / 10000 }
func round2(v float64) float64 { return float64(int(v*100+sign(v)*0.5)) / 100 }
func round1(v float64) float64 { return float64(int(v*10+sign(v)*0.5)) / 10 }
func sign(v float64) float64 {
	if v < 0 {
		return -1
	}
	return 1
}

func fatal(v any) {
	fmt.Fprintln(os.Stderr, "genscale:", v)
	os.Exit(1)
}
