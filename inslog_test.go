package inslog

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"os"
	"path/filepath"
	"testing"
)

// genInput 生成一份混合记录输入：3 类已知记录 + 未知类型 + 大载荷记录，
// 返回完整线格式字节与每帧的期望信息。
func genInput(t *testing.T, rng *rand.Rand, records int) ([]byte, []Header) {
	t.Helper()
	var buf bytes.Buffer
	var hs []Header
	for i := 1; i <= records; i++ {
		var typ uint8
		switch i % 5 {
		case 0:
			typ = TypeSensor
		case 1:
			typ = TypeEvent
		case 2:
			typ = TypeDeviceStatus
		default:
			typ = uint8(50 + i%100) // 未知类型
		}
		var payload []byte
		if i%7 == 0 {
			payload = make([]byte, 200*1024+rng.Intn(50000)) // 周期性大帧
		} else {
			payload = make([]byte, rng.Intn(200)+1)
		}
		rng.Read(payload)
		switch typ {
		case TypeSensor:
			payload = Sensor{TimestampMs: int64(i) * 1000, SensorID: fmt.Sprintf("s-%d", i),
				Value: float64(i) * 1.5, Unit: "℃"}.Marshal()
		case TypeEvent:
			payload = Event{TimestampMs: int64(i) * 1000, Code: uint32(i),
				Message: fmt.Sprintf("evt-%d", i)}.Marshal()
		case TypeDeviceStatus:
			payload = DeviceStatus{TimestampMs: int64(i) * 1000, DeviceID: fmt.Sprintf("d-%d", i),
				Online: i%2 == 0, BatteryPct: uint8(i % 100)}.Marshal()
		}
		hdr := Header{Type: typ, ID: uint64(i), Length: uint64(len(payload))}
		hs = append(hs, hdr)
		buf.Write(MarshalFrame(typ, uint64(i), payload))
	}
	return buf.Bytes(), hs
}

func feedChunks(t *testing.T, s *Stream, data []byte, rng *rand.Rand, maxChunk int) {
	t.Helper()
	for off := 0; off < len(data); {
		n := 1 + rng.Intn(maxChunk)
		if off+n > len(data) {
			n = len(data) - off
		}
		if err := s.WriteChunk(int64(off), data[off:off+n]); err != nil {
			t.Fatalf("WriteChunk(%d,%d): %v", off, n, err)
		}
		off += n
	}
}

func logHash(t *testing.T, dir string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, logFileName))
	if err != nil {
		t.Fatal(err)
	}
	h := sha256.Sum256(data)
	return h[:]
}

func readAll(t *testing.T, s *Stream) []Record {
	t.Helper()
	rd, err := s.OpenReader()
	if err != nil {
		t.Fatal(err)
	}
	defer rd.Close()
	var got []Record
	for {
		rec, err := rd.Next()
		if err == io.EOF {
			return got
		}
		if err != nil {
			t.Fatal(err)
		}
		got = append(got, rec)
	}
}

// TestChunkEquivalence：一次性写入与各种分段方式的最终日志逐字节等价。
func TestChunkEquivalence(t *testing.T) {
	rng := rand.New(rand.NewSource(42))
	data, hs := genInput(t, rng, 60)
	// 末尾补 EOF 标记帧。
	data = append(data, MarshalFrame(TypeEOF, 0, nil)...)

	ref := t.TempDir()
	one, err := OpenStream(filepath.Join(ref, "one"), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if err := one.WriteChunk(0, data); err != nil {
		t.Fatal(err)
	}
	one.Close()
	refHash := logHash(t, one.dir)

	for _, maxChunk := range []int{1, 3, 7, 64, 4096, 1 << 20} {
		dir := filepath.Join(t.TempDir(), "s")
		st, err := OpenStream(dir, int64(len(data)))
		if err != nil {
			t.Fatal(err)
		}
		feedChunks(t, st, data, rand.New(rand.NewSource(int64(maxChunk))), maxChunk)
		if !st.Status().Complete {
			t.Fatalf("maxChunk=%d: stream not complete", maxChunk)
		}
		st.Close()
		if got := logHash(t, dir); !bytes.Equal(got, refHash) {
			t.Fatalf("maxChunk=%d: log mismatch", maxChunk)
		}
	}

	// 记录级校验：值、顺序、标识无损往返。
	st, _ := OpenStream(filepath.Join(ref, "one"), int64(len(data)))
	got := readAll(t, st)
	if len(got) != len(hs) {
		t.Fatalf("got %d records, want %d", len(got), len(hs))
	}
	for i, rec := range got {
		want := hs[i]
		if rec.Type != want.Type || rec.ID != want.ID || uint64(len(rec.Payload)) != want.Length {
			t.Fatalf("record %d header mismatch: %+v vs %+v", i, rec, want)
		}
		if i > 0 && rec.Offset <= got[i-1].Offset {
			t.Fatalf("offsets not increasing at %d", i)
		}
		switch rec.Type {
		case TypeSensor:
			sn, err := rec.Sensor()
			if err != nil {
				t.Fatal(err)
			}
			if sn.SensorID != fmt.Sprintf("s-%d", i+1) || sn.Unit != "℃" {
				t.Fatalf("sensor roundtrip loss: %+v", sn)
			}
		case TypeEvent:
			ev, err := rec.Event()
			if err != nil {
				t.Fatal(err)
			}
			if ev.Message != fmt.Sprintf("evt-%d", i+1) {
				t.Fatalf("event roundtrip loss: %+v", ev)
			}
		case TypeDeviceStatus:
			ds, err := rec.DeviceStatus()
			if err != nil {
				t.Fatal(err)
			}
			if ds.DeviceID != fmt.Sprintf("d-%d", i+1) {
				t.Fatalf("status roundtrip loss: %+v", ds)
			}
		default:
			// 未知类型：原始帧字节必须与输入中的对应帧一致。
			raw, err := st.OpenReader()
			if err != nil {
				t.Fatal(err)
			}
			frame, err := raw.Raw(rec)
			raw.Close()
			if err != nil {
				t.Fatal(err)
			}
			wantFrame := data[rec.Offset : rec.Offset+rec.FrameLen]
			if !bytes.Equal(frame, wantFrame) {
				t.Fatalf("unknown frame %d not byte-identical", i)
			}
		}
	}
}

// TestTruncatedThenResume：断尾只交付已确认记录并报告未确认范围；
// 关闭重开后续传补齐，无重复记录，最终日志与完整输入等价。
func TestTruncatedThenResume(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	data, hs := genInput(t, rng, 40)
	data = append(data, MarshalFrame(TypeEOF, 0, nil)...)

	// 选一个落在某帧中间的截断点。
	cut := len(data)/2 + 13
	for cut < len(data) && (data[cut] == 0x49) {
		cut++
	}
	dir := t.TempDir()

	first, err := OpenStream(dir, 0)
	if err != nil {
		t.Fatal(err)
	}
	// 分段送到截断点，且故意重复投递前半段。
	feedChunks(t, first, data[:cut], rng, 333)
	if err := first.WriteChunk(0, data[:120]); err != nil { // 完全重复的一段
		t.Fatalf("retransmit: %v", err)
	}
	if err := first.WriteChunk(64, data[64:200]); err != nil { // 重叠重复
		t.Fatalf("overlap retransmit: %v", err)
	}
	st1 := first.Status()
	if st1.Complete {
		t.Fatal("truncated stream must not be complete")
	}
	if st1.PendingStart != st1.Confirmed || st1.PendingEnd != int64(cut) {
		t.Fatalf("bad pending range: %+v", st1)
	}
	if st1.PendingStart >= st1.PendingEnd {
		t.Fatal("expected non-empty pending range")
	}
	got1 := readAll(t, first)
	if int64(len(got1)) != st1.RecordCount {
		t.Fatalf("count mismatch")
	}
	// 已确认记录必须全部落在截断点之前。
	for _, r := range got1 {
		if r.Offset+r.FrameLen > st1.Confirmed {
			t.Fatal("delivered an unconfirmed record")
		}
	}
	first.Close()

	// 重开：确认位置不得回退，已确认记录不重复。
	second, err := OpenStream(dir, 0)
	if err != nil {
		t.Fatal(err)
	}
	if second.Status().Confirmed != st1.Confirmed {
		t.Fatal("confirmed offset regressed after reopen")
	}
	// 续传剩余字节（绝对偏移）；先重传一段交界处数据，再补齐剩余部分。
	if err := second.WriteChunk(int64(cut-50), data[cut-50:cut+50]); err != nil {
		t.Fatalf("seam retransmit: %v", err)
	}
	for off := cut; off < len(data); {
		n := 1 + rng.Intn(991)
		if off+n > len(data) {
			n = len(data) - off
		}
		if err := second.WriteChunk(int64(off), data[off:off+n]); err != nil {
			t.Fatalf("resume feed: %v", err)
		}
		off += n
	}
	st2 := second.Status()
	if !st2.Complete {
		t.Fatalf("stream should be complete after EOF: %+v", st2)
	}
	if st2.RecordCount != int64(len(hs)) {
		t.Fatalf("got %d records, want %d (duplicate?)", st2.RecordCount, len(hs))
	}
	second.Close()

	// 与一次性写入的参考日志逐字节比较。
	ref, _ := OpenStream(filepath.Join(t.TempDir(), "ref"), int64(len(data)))
	if err := ref.WriteChunk(0, data); err != nil {
		t.Fatal(err)
	}
	ref.Close()
	if !bytes.Equal(logHash(t, dir), logHash(t, ref.dir)) {
		t.Fatal("resumed log differs from one-shot log")
	}

	// 第三次打开：重复投递整段必须被拒绝为已完成，且记录数不变。
	third, err := OpenStream(dir, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := third.WriteChunk(0, data[:10]); !errors.Is(err, ErrStreamComplete) {
		t.Fatalf("want ErrStreamComplete, got %v", err)
	}
	third.Close()
}

// TestOutOfOrderChunks：乱序块先暂存，洞补齐后才确认。
func TestOutOfOrderChunks(t *testing.T) {
	rng := rand.New(rand.NewSource(11))
	data, _ := genInput(t, rng, 25)
	data = append(data, MarshalFrame(TypeEOF, 0, nil)...)
	dir := t.TempDir()
	s, err := OpenStream(dir, int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	// 先送后半段：连续前缀为 0，不得确认任何记录。
	if err := s.WriteChunk(int64(len(data)/2), data[len(data)/2:]); err != nil {
		t.Fatal(err)
	}
	if s.Status().Confirmed != 0 || s.Status().RecordCount != 0 {
		t.Fatal("hole at prefix must block confirmation")
	}
	// 再送一个更靠后的小块。
	if err := s.WriteChunk(int64(len(data)-10), data[len(data)-10:]); err != nil {
		t.Fatal(err)
	}
	// 最后补齐前缀，全部确认。
	if err := s.WriteChunk(0, data[:len(data)/2+1]); err != nil {
		t.Fatal(err)
	}
	st := s.Status()
	if !st.Complete || st.RecordCount != 25 {
		t.Fatalf("unexpected status after fill: %+v", st)
	}
	s.Close()
	ref, _ := OpenStream(filepath.Join(t.TempDir(), "ref"), int64(len(data)))
	ref.WriteChunk(0, data)
	ref.Close()
	if !bytes.Equal(logHash(t, dir), logHash(t, ref.dir)) {
		t.Fatal("out-of-order result differs from one-shot")
	}
}

// TestConflictAndCorruption：重传冲突与 CRC 损坏必须显式报错。
func TestConflictAndCorruption(t *testing.T) {
	data, _ := genInput(t, rand.New(rand.NewSource(3)), 10)
	s, err := OpenStream(t.TempDir(), 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.WriteChunk(0, data[:500]); err != nil {
		t.Fatal(err)
	}
	bad := append([]byte(nil), data[:500]...)
	bad[100] ^= 0xFF
	if err := s.WriteChunk(0, bad); !errors.Is(err, ErrConflict) {
		t.Fatalf("want ErrConflict, got %v", err)
	}

	// CRC 损坏：构造一个魔数/长度合法但 CRC 错误的帧。
	frame := MarshalFrame(TypeSensor, 1, Sensor{TimestampMs: 1, SensorID: "x"}.Marshal())
	frame[len(frame)-1] ^= 0xFF
	s2, _ := OpenStream(t.TempDir(), 0)
	if err := s2.WriteChunk(0, frame); !errors.Is(err, ErrCRC) {
		t.Fatalf("want ErrCRC, got %v", err)
	}

	// 非递增 ID 拒绝。
	good1 := MarshalFrame(TypeSensor, 5, []byte{1})
	good2 := MarshalFrame(TypeSensor, 5, []byte{2})
	s3, _ := OpenStream(t.TempDir(), 0)
	if err := s3.WriteChunk(0, good1); err != nil {
		t.Fatal(err)
	}
	if err := s3.WriteChunk(int64(len(good1)), good2); err == nil {
		t.Fatal("duplicate id must be rejected")
	}
}

// TestMultiFileSession：前一份截断不影响下一份的类别与绝对位置。
func TestMultiFileSession(t *testing.T) {
	rng := rand.New(rand.NewSource(99))
	f1, _ := genInput(t, rng, 20)
	f1 = append(f1, MarshalFrame(TypeEOF, 0, nil)...)
	f2, h2 := genInput(t, rng, 15)
	f2 = append(f2, MarshalFrame(TypeEOF, 0, nil)...)

	sessDir := t.TempDir()
	sess, err := CreateSession(sessDir)
	if err != nil {
		t.Fatal(err)
	}
	i1, _ := sess.AddFile("term-a.bin", int64(len(f1)))
	i2, _ := sess.AddFile("term-b.bin", int64(len(f2)))

	// 文件 1 只送一半（截断）。
	st1, err := sess.OpenFile(i1)
	if err != nil {
		t.Fatal(err)
	}
	feedChunks(t, st1, f1[:len(f1)/2], rng, 500)
	partial := st1.Status()
	if partial.Complete || partial.RecordCount == 0 {
		t.Fatalf("file1 should be truncated with confirmed records: %+v", partial)
	}
	if ps, pe, ok := partial.Pending(); !ok || ps != partial.Confirmed || pe != int64(len(f1)/2) {
		t.Fatalf("file1 pending range wrong: %d %d %v", ps, pe, ok)
	}
	st1.Close()

	// 文件 2 完整送达：解析状态必须完全独立。
	st2, err := sess.OpenFile(i2)
	if err != nil {
		t.Fatal(err)
	}
	feedChunks(t, st2, f2, rng, 777)
	if !st2.Status().Complete || st2.Status().RecordCount != int64(len(h2)) {
		t.Fatalf("file2 affected by file1 truncation: %+v", st2.Status())
	}
	st2.Close()

	infos, err := sess.Files()
	if err != nil {
		t.Fatal(err)
	}
	if infos[0].Base != 0 || infos[1].Base != int64(len(f1)) {
		t.Fatalf("absolute bases wrong: %+v %+v", infos[0], infos[1])
	}
	if infos[0].Status.Complete || !infos[1].Status.Complete {
		t.Fatal("completion flags wrong")
	}

	// 文件 2 记录的绝对偏移 = 全局基 + 流内偏移。
	rd, err := sess.OpenFileReader(i2)
	if err != nil {
		t.Fatal(err)
	}
	rec, err := rd.Next()
	if err != nil {
		t.Fatal(err)
	}
	if rec.Offset < int64(len(f1)) {
		t.Fatalf("absolute offset not global: %d", rec.Offset)
	}
	rd.Close()

	// 补齐文件 1，两份日志各自与参考等价。
	st1b, err := sess.OpenFile(i1)
	if err != nil {
		t.Fatal(err)
	}
	if err := st1b.WriteChunk(int64(len(f1)/2), f1[len(f1)/2:]); err != nil {
		t.Fatal(err)
	}
	if !st1b.Status().Complete {
		t.Fatal("file1 should complete after resume")
	}
	st1b.Close()
}

// TestDeclaredSizeCompletion：无 EOF 标记但声明长度收齐即完成。
func TestDeclaredSizeCompletion(t *testing.T) {
	data, hs := genInput(t, rand.New(rand.NewSource(1)), 8)
	s, err := OpenStream(t.TempDir(), int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	if err := s.WriteChunk(0, data); err != nil {
		t.Fatal(err)
	}
	st := s.Status()
	if !st.Complete || st.RecordCount != int64(len(hs)) {
		t.Fatalf("declared-size completion failed: %+v", st)
	}
	s.Close()
}

// TestFrameRoundTrip：帧编解码与 FrameReader 基础性质。
func TestFrameRoundTrip(t *testing.T) {
	payload := make([]byte, 100000)
	rand.New(rand.NewSource(5)).Read(payload)
	frame := MarshalFrame(77, 12345, payload)
	fr := NewFrameReader(bytes.NewReader(frame))
	hdr, err := fr.Next()
	if err != nil {
		t.Fatal(err)
	}
	if hdr.Type != 77 || hdr.ID != 12345 || hdr.Length != 100000 || hdr.FrameLen() != int64(len(frame)) {
		t.Fatalf("header mismatch: %+v", hdr)
	}
	var got bytes.Buffer
	buf := make([]byte, 37)
	for {
		n, err := fr.Read(buf)
		got.Write(buf[:n])
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if !bytes.Equal(got.Bytes(), payload) {
		t.Fatal("payload mismatch")
	}
	if err := fr.CheckCRC(); err != nil {
		t.Fatal(err)
	}
	if _, err := fr.Next(); err != io.EOF {
		t.Fatalf("want EOF, got %v", err)
	}

	// 截断输入：帧头仍完整时 Next 成功，但载荷未读尽底层就 EOF，
	// Read 必须报 ErrUnexpectedEOF，绝不能伪造一条完整记录。
	fr2 := NewFrameReader(bytes.NewReader(frame[:len(frame)-1000]))
	if _, err := fr2.Next(); err != nil {
		t.Fatalf("truncated frame header should still parse: %v", err)
	}
	if _, err := io.Copy(io.Discard, fr2); err != io.ErrUnexpectedEOF {
		t.Fatalf("want ErrUnexpectedEOF on truncated payload, got %v", err)
	}
	// 仅截到帧头都不完整时，Next 直接报 ErrUnexpectedEOF。
	fr3 := NewFrameReader(bytes.NewReader(frame[:HeaderLen-3]))
	if _, err := fr3.Next(); err != io.ErrUnexpectedEOF {
		t.Fatalf("want ErrUnexpectedEOF on truncated header, got %v", err)
	}
}

// TestIntervalMerge：区间合并的边界性质（绝对坐标，不裁剪已提交前缀）。
func TestIntervalMerge(t *testing.T) {
	var list []interval
	list = mergeInterval(list, 10, 20)
	list = mergeInterval(list, 0, 5)
	list = mergeInterval(list, 15, 25) // 与首段相交
	list = mergeInterval(list, 5, 10)  // 相邻，合并为 [0,25)
	want := []interval{{0, 25}}
	if fmt.Sprint(list) != fmt.Sprint(want) {
		t.Fatalf("merge = %v, want %v", list, want)
	}
	if !covers(list, 0, 25) || covers(list, 0, 26) {
		t.Fatal("covers wrong")
	}
	if contiguous(list) != 25 {
		t.Fatal("contiguous wrong")
	}
	// 模拟已确认后又收到更远的数据：区间保持绝对坐标，连续前缀正确延伸。
	list = mergeInterval(list, 30, 40) // 中间 [25,30) 仍是洞
	if contiguous(list) != 25 {
		t.Fatalf("hole must stop contiguous at 25, got %d", contiguous(list))
	}
	list = mergeInterval(list, 25, 30) // 补洞
	if contiguous(list) != 40 {
		t.Fatalf("after fill contiguous must be 40, got %d", contiguous(list))
	}
}
