// 验收工具：以确定性数据复现 正常 / 续读 / 断尾 / 多文件 / 大体积 五类场景，
// 输出 JSON 结果，包含产物哈希、记录统计、未确认范围与峰值常驻内存(RSS)。
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math/rand"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"inslog"
)

type frameInfo struct {
	Offset   int64 `json:"offset"`
	FrameLen int64 `json:"frame_len"`
	Type     uint8 `json:"type"`
	ID       uint64 `json:"id"`
}

type manifest struct {
	Seed    int64       `json:"seed"`
	Size    int64       `json:"size"`
	Frames  []frameInfo `json:"frames"`
	HasEOF  bool        `json:"has_eof"`
	SHA256  string      `json:"sha256"`
}

// genFile 流式生成确定性记录文件（文件本身不进内存）。
func genFile(path string, seed int64, targetSize int64, withEOF bool) (*manifest, error) {
	rng := rand.New(rand.NewSource(seed))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.Create(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	h := sha256.New()
	w := io.MultiWriter(f, h)
	mf := &manifest{Seed: seed}
	var id uint64
	for {
		id++
		typ := uint8(50 + id%100) // 默认未知类型
		var payload []byte
		switch id % 5 {
		case 0:
			typ = inslog.TypeSensor
			payload = inslog.Sensor{TimestampMs: int64(id) * 1000,
				SensorID: fmt.Sprintf("sensor-%d", id), Value: float64(id) * 1.25, Unit: "kPa"}.Marshal()
		case 1:
			typ = inslog.TypeEvent
			payload = inslog.Event{TimestampMs: int64(id) * 1000, Code: uint32(id),
				Message: fmt.Sprintf("event-%d", id)}.Marshal()
		case 2:
			typ = inslog.TypeDeviceStatus
			payload = inslog.DeviceStatus{TimestampMs: int64(id) * 1000,
				DeviceID: fmt.Sprintf("dev-%d", id), Online: id%2 == 0, BatteryPct: uint8(id % 100)}.Marshal()
		default:
			n := 16 + rng.Intn(4000)
			if id%11 == 0 {
				n = 300 * 1024 // 周期性大帧
			}
			payload = make([]byte, n)
			rng.Read(payload)
		}
		off, _ := f.Seek(0, io.SeekCurrent)
		if err := inslog.WriteFrame(w, typ, id, payload); err != nil {
			return nil, err
		}
		fl := int64(inslog.HeaderLen) + int64(len(payload)) + int64(inslog.CRCLen)
		mf.Frames = append(mf.Frames, frameInfo{Offset: off, FrameLen: fl, Type: typ, ID: id})
		pos := off + fl
		if pos >= targetSize {
			break
		}
	}
	if withEOF {
		if err := inslog.WriteFrame(w, inslog.TypeEOF, 0, nil); err != nil {
			return nil, err
		}
		mf.HasEOF = true
	}
	if err := f.Sync(); err != nil {
		return nil, err
	}
	st, _ := f.Stat()
	mf.Size = st.Size()
	mf.SHA256 = hex.EncodeToString(h.Sum(nil))
	return mf, writeManifest(path+".manifest.json", mf)
}

func writeManifest(path string, m *manifest) error {
	data, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o644)
}

func readManifest(path string) (*manifest, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var m manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, err
	}
	return &m, nil
}

func hashFile(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	buf := make([]byte, 64*1024)
	n, err := io.CopyBuffer(h, f, buf)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

// feeder 从磁盘文件按绝对偏移流式喂入，全程只持有一块固定缓冲，
// 使多 GB 输入下的常驻内存与文件大小无关。
type feeder struct {
	f        *os.File
	rng      *rand.Rand
	chunkMax int64
	buf      []byte
}

func newFeeder(f *os.File, rng *rand.Rand, chunkMax int) *feeder {
	return &feeder{f: f, rng: rng, chunkMax: int64(chunkMax), buf: make([]byte, chunkMax)}
}

// readAt 读取文件 [abs, abs+n)，返回的切片在下一次调用前有效。
func (fd *feeder) readAt(abs, n int64) ([]byte, error) {
	if n > int64(len(fd.buf)) {
		return nil, fmt.Errorf("internal: chunk %d exceeds buffer %d", n, len(fd.buf))
	}
	if _, err := fd.f.ReadAt(fd.buf[:n], abs); err != nil {
		return nil, err
	}
	return fd.buf[:n], nil
}

// feedRange 把文件区间 [base, base+length) 以随机大小块喂给流。
// dupEvery>0 时穿插历史块重传。所有偏移均为流内绝对偏移。
func (fd *feeder) feedRange(s *inslog.Stream, base, length int64, dupEvery int) error {
	type sent struct{ off, n int64 }
	var history []sent
	var rel int64
	for rel < length {
		n := 1 + fd.rng.Int63n(fd.chunkMax)
		if rel+n > length {
			n = length - rel
		}
		if dupEvery > 0 && len(history) > 0 && len(history)%dupEvery == 0 {
			pick := history[fd.rng.Intn(len(history))]
			b, err := fd.readAt(base+pick.off, pick.n)
			if err != nil {
				return err
			}
			if err := s.WriteChunk(base+pick.off, b); err != nil {
				return err
			}
		}
		b, err := fd.readAt(base+rel, n)
		if err != nil {
			return err
		}
		if err := s.WriteChunk(base+rel, b); err != nil {
			return err
		}
		history = append(history, sent{rel, n})
		rel += n
	}
	return nil
}

// feedOne 读取并重投单个绝对偏移块（用于显式重传测试）。
func (fd *feeder) feedOne(s *inslog.Stream, abs, n int64) error {
	b, err := fd.readAt(abs, n)
	if err != nil {
		return err
	}
	return s.WriteChunk(abs, b)
}

func countRecords(dir string) (total int64, byType map[uint8]int64, err error) {
	s, err := inslog.OpenStream(dir, 0)
	if err != nil {
		return 0, nil, err
	}
	defer s.Close()
	rd, err := s.OpenReader()
	if err != nil {
		return 0, nil, err
	}
	defer rd.Close()
	byType = map[uint8]int64{}
	for {
		hdr, err := rd.NextFrame()
		if err == io.EOF {
			return total, byType, nil
		}
		if err != nil {
			return 0, nil, err
		}
		if _, err := rd.CopyPayload(io.Discard); err != nil {
			return 0, nil, err
		}
		total++
		byType[hdr.Type]++
	}
}

func peakRSSMB() float64 {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return -1
	}
	// macOS ru_maxrss 单位为字节；Linux 为 KB。
	b := int64(ru.Maxrss)
	if runtime.GOOS != "darwin" {
		b *= 1024
	}
	return float64(b) / 1024 / 1024
}

func heapMB() float64 {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return float64(ms.HeapAlloc) / 1024 / 1024
}

type result struct {
	Scenario     string            `json:"scenario"`
	OK           bool              `json:"ok"`
	Detail       map[string]any    `json:"detail,omitempty"`
	PeakRSSMB    float64           `json:"peak_rss_mb"`
	HeapMB       float64           `json:"heap_mb"`
	DurationMS   int64             `json:"duration_ms"`
	Error        string            `json:"error,omitempty"`
}

func run(name string, fn func(map[string]any) error) result {
	runtime.GC()
	start := time.Now()
	detail := map[string]any{}
	r := result{Scenario: name, Detail: detail}
	if err := fn(detail); err != nil {
		r.Error = err.Error()
	} else {
		r.OK = true
	}
	r.DurationMS = time.Since(start).Milliseconds()
	r.PeakRSSMB = peakRSSMB()
	r.HeapMB = heapMB()
	return r
}

func main() {
	var (
		workDir  = flag.String("dir", "accept-work", "工作目录（数据与流均在其中）")
		sizeMB   = flag.Int("size-mb", 2048, "大体积场景目标输入大小(MB)")
		seed     = flag.Int64("seed", 20261211, "确定性随机种子")
		only     = flag.String("only", "", "只运行指定场景: normal|resume|truncated|multifile|scale")
	)
	flag.Parse()

	if err := os.MkdirAll(*workDir, 0o755); err != nil {
		fail(err)
	}
	src := filepath.Join(*workDir, "src")
	results := []result{}

	// 所有场景共用同一份确定性源文件（约 sizeMB，含 EOF 标记帧）。
	mfPath := filepath.Join(src, "data.bin.manifest.json")
	var mf *manifest
	if m, err := readManifest(mfPath); err == nil {
		mf = m
	} else {
		fmt.Fprintf(os.Stderr, "generating %d MB deterministic input (seed=%d)...\n", *sizeMB, *seed)
		m, err := genFile(filepath.Join(src, "data.bin"), *seed, int64(*sizeMB)*1024*1024, true)
		if err != nil {
			fail(err)
		}
		mf = m
	}
	srcHash, srcLen, err := hashFile(filepath.Join(src, "data.bin"))
	if err != nil {
		fail(err)
	}
	wantRecords := len(mf.Frames)

	match := func(s string) bool { return *only == "" || *only == s }

	// 1) 正常：流式按块写入（单块 256KB，不整文件入内存）。
	if match("normal") {
		results = append(results, run("normal", func(d map[string]any) error {
			dir := filepath.Join(*workDir, "normal-stream")
			_ = os.RemoveAll(dir)
			sf, err := os.Open(filepath.Join(src, "data.bin"))
			if err != nil {
				return err
			}
			defer sf.Close()
			s, err := inslog.OpenStream(dir, srcLen)
			if err != nil {
				return err
			}
			fd := newFeeder(sf, rand.New(rand.NewSource(*seed)), 256*1024)
			if err := fd.feedRange(s, 0, srcLen, 0); err != nil {
				return err
			}
			st := s.Status()
			if err := s.Close(); err != nil {
				return err
			}
			logHash, logLen, err := hashFile(filepath.Join(dir, "log.bin"))
			if err != nil {
				return err
			}
			total, byType, err := countRecords(dir)
			if err != nil {
				return err
			}
			d["records"] = total
			d["complete"] = st.Complete
			d["src_sha256"] = srcHash
			d["log_sha256"] = logHash
			d["bytes_equal"] = logLen == srcLen
			d["by_type"] = byType
			if logHash != srcHash || logLen != srcLen || total != int64(wantRecords) || !st.Complete {
				return fmt.Errorf("normal equivalence failed")
			}
			return nil
		}))
	}

	// 2) 续读：随机小块、重复投递，且中途关闭重开（全程磁盘流式）。
	if match("resume") {
		results = append(results, run("resume", func(d map[string]any) error {
			dir := filepath.Join(*workDir, "resume-stream")
			_ = os.RemoveAll(dir)
			sf, err := os.Open(filepath.Join(src, "data.bin"))
			if err != nil {
				return err
			}
			defer sf.Close()
			rng := rand.New(rand.NewSource(*seed + 1))
			cut := srcLen / 3
			s, err := inslog.OpenStream(dir, srcLen)
			if err != nil {
				return err
			}
			// 前 1/3：小块随机喂入，dupEvery=7 穿插重传。
			fd := newFeeder(sf, rng, 4096)
			if err := fd.feedRange(s, 0, cut, 7); err != nil {
				return err
			}
			mid := s.Status()
			if err := s.Close(); err != nil {
				return err
			}
			// 重开续传后 2/3，块更大；先随机重放 20 个旧块。
			s2, err := inslog.OpenStream(dir, srcLen)
			if err != nil {
				return err
			}
			if s2.Status().Confirmed != mid.Confirmed {
				return fmt.Errorf("confirmed offset regressed")
			}
			fd2 := newFeeder(sf, rng, 65536)
			for k := 0; k < 20; k++ {
				ro := rng.Int63n(cut - 8)
				if err := fd2.feedOne(s2, ro, 1+rng.Int63n(8)); err != nil {
					return err
				}
			}
			if err := fd2.feedRange(s2, cut, srcLen-cut, 5); err != nil {
				return err
			}
			st := s2.Status()
			if err := s2.Close(); err != nil {
				return err
			}
			logHash, logLen, err := hashFile(filepath.Join(dir, "log.bin"))
			if err != nil {
				return err
			}
			total, _, err := countRecords(dir)
			if err != nil {
				return err
			}
			d["records"] = total
			d["complete"] = st.Complete
			d["log_sha256"] = logHash
			d["bytes_equal"] = logLen == srcLen
			if logHash != srcHash || total != int64(wantRecords) || !st.Complete {
				return fmt.Errorf("resume equivalence failed")
			}
			return nil
		}))
	}

	// 3) 断尾：只送到帧中间，检查未确认范围；再补齐，检查无重复（磁盘流式）。
	if match("truncated") {
		results = append(results, run("truncated", func(d map[string]any) error {
			dir := filepath.Join(*workDir, "trunc-stream")
			_ = os.RemoveAll(dir)
			sf, err := os.Open(filepath.Join(src, "data.bin"))
			if err != nil {
				return err
			}
			defer sf.Close()
			// 截断点强制落在某个帧内部（取第 51 帧结束后再前进半帧）。
			f50 := mf.Frames[50]
			cut := f50.Offset + f50.FrameLen + (mf.Frames[51].FrameLen / 2)
			s, err := inslog.OpenStream(dir, 0) // 不传声明长度，靠 EOF 判定完成
			if err != nil {
				return err
			}
			rng := rand.New(rand.NewSource(*seed + 2))
			fd := newFeeder(sf, rng, 4096)
			if err := fd.feedRange(s, 0, cut, 0); err != nil {
				return err
			}
			st := s.Status()
			ps, pe, ok := st.Pending()
			d["truncated_pending_start"] = ps
			d["truncated_pending_end"] = pe
			d["truncated_has_pending"] = ok
			d["truncated_records"] = st.RecordCount
			d["truncated_complete"] = st.Complete
			if st.Complete || !ok || ps != st.Confirmed || pe != cut {
				return fmt.Errorf("truncated status wrong: %+v", st)
			}
			// 截断点落在第 52 帧内部：Frames[50] 是第 51 帧（0 基），
			// 因此此前恰好 51 帧完整可确认，第 52 帧不得交付。
			wantConfirmed := int64(51)
			if st.RecordCount != wantConfirmed {
				return fmt.Errorf("expected %d confirmed records, got %d", wantConfirmed, st.RecordCount)
			}
			if err := s.Close(); err != nil {
				return err
			}
			// 补齐剩余部分（含 EOF），穿插重传。
			s2, err := inslog.OpenStream(dir, 0)
			if err != nil {
				return err
			}
			fd2 := newFeeder(sf, rng, 4096)
			if err := fd2.feedRange(s2, cut, srcLen-cut, 3); err != nil {
				return err
			}
			st2 := s2.Status()
			if err := s2.Close(); err != nil {
				return err
			}
			total, _, err := countRecords(dir)
			if err != nil {
				return err
			}
			d["completed_records"] = total
			d["completed_complete"] = st2.Complete
			if total != int64(wantRecords) || !st2.Complete {
				return fmt.Errorf("completion failed: records=%d complete=%v", total, st2.Complete)
			}
			logHash, _, err := hashFile(filepath.Join(dir, "log.bin"))
			if err != nil {
				return err
			}
			d["log_sha256"] = logHash
			if logHash != srcHash {
				return fmt.Errorf("truncated-then-resume log differs from source")
			}
			return nil
		}))
	}

	// 4) 多文件：3 个连续文件，中间一份截断；验证类别独立与全局绝对位置。
	if match("multifile") {
		results = append(results, run("multifile", func(d map[string]any) error {
			sessDir := filepath.Join(*workDir, "session")
			_ = os.RemoveAll(sessDir)
			sess, err := inslog.CreateSession(sessDir)
			if err != nil {
				return err
			}
			rng := rand.New(rand.NewSource(*seed + 3))
			sizes := []int64{int64(*sizeMB) / 8 * 1024 * 1024, int64(*sizeMB) / 16 * 1024 * 1024, int64(*sizeMB) / 12 * 1024 * 1024}
			type gen struct {
				path string
				meta *manifest
			}
			var gens []gen
			for i, sz := range sizes {
				p := filepath.Join(src, fmt.Sprintf("multi-%d.bin", i))
				m, err := genFile(p, *seed+int64(100+i), sz, true)
				if err != nil {
					return err
				}
				gens = append(gens, gen{p, m})
			}
			for i, g := range gens {
				fileLen := g.meta.Size
				idx, err := sess.AddFile(filepath.Base(g.path), fileLen)
				if err != nil {
					return err
				}
				mf2, err := os.Open(g.path)
				if err != nil {
					return err
				}
				st, err := sess.OpenFile(idx)
				if err != nil {
					mf2.Close()
					return err
				}
				fd := newFeeder(mf2, rng, 16*1024)
				if i == 1 {
					// 中间文件截断到 60%。
					cut := int64(float64(fileLen) * 0.6)
					if err := fd.feedRange(st, 0, cut, 0); err != nil {
						mf2.Close()
						return err
					}
				} else {
					if err := fd.feedRange(st, 0, fileLen, 2); err != nil {
						mf2.Close()
						return err
					}
				}
				mf2.Close()
				if err := st.Close(); err != nil {
					return err
				}
			}
			infos, err := sess.Files()
			if err != nil {
				return err
			}
			d["file0_complete"] = infos[0].Status.Complete
			d["file1_complete"] = infos[1].Status.Complete
			d["file2_complete"] = infos[2].Status.Complete
			d["file1_pending_records_confirmed"] = infos[1].Status.RecordCount
			d["bases"] = []int64{infos[0].Base, infos[1].Base, infos[2].Base}
			if !infos[0].Status.Complete || infos[1].Status.Complete || !infos[2].Status.Complete {
				return fmt.Errorf("completion isolation failed")
			}
			if infos[1].Base != infos[0].Base+infos[0].Size || infos[2].Base != infos[1].Base+infos[1].Size {
				return fmt.Errorf("absolute bases wrong")
			}
			// 第三份文件第一条记录的全局偏移必须落在其 Base 之后，类型不受截断影响。
			rd, err := sess.OpenFileReader(2)
			if err != nil {
				return err
			}
			hdr, err := rd.NextFrame()
			if err != nil {
				rd.Close()
				return err
			}
			if _, err := rd.CopyPayload(io.Discard); err != nil {
				rd.Close()
				return err
			}
			d["file2_first_type"] = hdr.Type
			d["file2_first_id"] = hdr.ID
			rd.Close()
			// 补完中间文件（流式，从已接收位置续传）。
			mf2, err := os.Open(gens[1].path)
			if err != nil {
				return err
			}
			defer mf2.Close()
			st, err := sess.OpenFile(1)
			if err != nil {
				return err
			}
			before := st.Status().RecordCount
			resumeAt := infos[1].Status.Received
			totalLen := infos[1].Size
			fd := newFeeder(mf2, rng, 16*1024)
			if err := fd.feedRange(st, resumeAt, totalLen-resumeAt, 0); err != nil {
				return err
			}
			after := st.Status()
			if err := st.Close(); err != nil {
				return err
			}
			d["file1_records_before"] = before
			d["file1_records_after"] = after.RecordCount
			if after.RecordCount != int64(len(gens[1].meta.Frames)) || !after.Complete {
				return fmt.Errorf("middle file resume failed")
			}
			return nil
		}))
	}

	// 5) 大体积：分块接收多 GB，全程堆内存保持平稳（验收 64MB 常驻上限）。
	if match("scale") {
		results = append(results, run("scale", func(d map[string]any) error {
			dir := filepath.Join(*workDir, "scale-stream")
			_ = os.RemoveAll(dir)
			f, err := os.Open(filepath.Join(src, "data.bin"))
			if err != nil {
				return err
			}
			defer f.Close()
			s, err := inslog.OpenStream(dir, srcLen)
			if err != nil {
				return err
			}
			rng := rand.New(rand.NewSource(*seed + 4))
			buf := make([]byte, 256*1024)
			var maxHeap float64
			var off int64
			checks := 0
			for {
				n := 1 + rng.Intn(len(buf))
				rn, rerr := f.Read(buf[:n])
				if rn > 0 {
					if err := s.WriteChunk(off, buf[:rn]); err != nil {
						return err
					}
					off += int64(rn)
				}
				checks++
				if checks%2000 == 0 {
					if h := heapMB(); h > maxHeap {
						maxHeap = h
					}
					runtime.GC()
				}
				if rerr == io.EOF {
					break
				}
				if rerr != nil {
					return rerr
				}
			}
			st := s.Status()
			if err := s.Close(); err != nil {
				return err
			}
			logHash, logLen, err := hashFile(filepath.Join(dir, "log.bin"))
			if err != nil {
				return err
			}
			total, byType, err := countRecords(dir)
			if err != nil {
				return err
			}
			d["input_bytes"] = srcLen
			d["records"] = total
			d["by_type"] = byType
			d["complete"] = st.Complete
			d["max_heap_mb_during_ingest"] = maxHeap
			d["log_sha256"] = logHash
			d["bytes_equal"] = logLen == srcLen
			if logHash != srcHash || total != int64(wantRecords) || !st.Complete {
				return fmt.Errorf("scale equivalence failed")
			}
			if maxHeap > 48 {
				return fmt.Errorf("heap grew to %.2f MB, budget 48 MB", maxHeap)
			}
			return nil
		}))
	}

	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	allOK := true
	for _, r := range results {
		if !r.OK {
			allOK = false
		}
	}
	if err := enc.Encode(map[string]any{"results": results, "all_ok": allOK}); err != nil {
		fail(err)
	}
	if !allOK {
		os.Exit(1)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "accept:", err)
	os.Exit(2)
}
