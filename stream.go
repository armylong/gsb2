package inslog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

// 每流文件布局（位于 stream 目录内）：
//   stage.bin  收到的原始字节（可能含洞，随重传补齐）
//   log.bin    仅包含已确认帧的 append-only 日志，读取的唯一权威来源
//   checkpoint.json  原子更新的确认位置与覆盖区间
const (
	stageFileName      = "stage.bin"
	logFileName        = "log.bin"
	checkpointFileName = "checkpoint.json"
)

// copyBufSize 是所有拷贝/比对使用的固定缓冲，处理路径上的内存上限与输入大小无关。
const copyBufSize = 32 * 1024

// 流级错误。
var (
	// ErrConflict 重传字节与已暂存内容不一致，同一偏移不能承载两份不同数据。
	ErrConflict = errors.New("inslog: conflicting retransmitted bytes")
	// ErrStreamComplete 流已经收到完整的 EOF 标记/声明长度，拒绝再写入。
	ErrStreamComplete = errors.New("inslog: stream already complete")
	// ErrSizeConflict 重开流时声明的总长度与首次不一致。
	ErrSizeConflict = errors.New("inslog: declared stream size conflict")
)

// Status 描述一个流当前可确认与未确认的范围。
type Status struct {
	// Received 暂存文件中已收到的最高字节偏移（含洞）。
	Received int64
	// Confirmed 已提交到日志的连续前缀字节数（在流内的绝对偏移）。
	Confirmed int64
	// PendingStart 未确认范围起点；无未确认数据时等于 Received。
	PendingStart int64
	// PendingEnd 未确认范围终点；断尾时等于 Received。
	PendingEnd int64
	// RecordCount 已确认的业务记录数（不含 EOF 标记帧）。
	RecordCount int64
	// LastRecordID 已确认记录的最大 ID；0 表示尚无记录。
	LastRecordID uint64
	// Complete 是否已收到完整输入（EOF 标记帧或声明长度的全部字节）。
	Complete bool
	// DeclaredSize 声明的流总长度；0 表示长度未知，只能靠 EOF 标记完成。
	DeclaredSize int64
}

// Pending 返回未确认的半开区间 [start,end) 及其长度；为 nil 表示没有未确认数据。
func (s Status) Pending() (start, end int64, ok bool) {
	if s.PendingEnd <= s.PendingStart {
		return 0, 0, false
	}
	return s.PendingStart, s.PendingEnd, true
}

type checkpoint struct {
	Version      int        `json:"version"`
	Confirmed    int64      `json:"confirmed"`
	LogLen       int64      `json:"log_len"`
	RecordCount  int64      `json:"record_count"`
	LastRecordID uint64     `json:"last_record_id"`
	Complete     bool       `json:"complete"`
	DeclaredSize int64      `json:"declared_size"`
	Intervals    []interval `json:"intervals"`
}

// Stream 处理单个文件的分块接收、确认与读取。
type Stream struct {
	mu   sync.Mutex
	dir  string
	rg   *os.File // 暂存文件，允许稀疏写入
	log  *os.File // 已确认帧日志
	iv   []interval
	high int64 // 暂存文件当前大小

	cp checkpoint
}

// OpenStream 打开（或创建）位于 dir 的流。size 为声明的文件总长度，
// 长度未知时传 0（此时只能靠 EOF 标记帧判定完成）。
func OpenStream(dir string, size int64) (*Stream, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	rg, err := os.OpenFile(filepath.Join(dir, stageFileName), os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		return nil, err
	}
	lg, err := os.OpenFile(filepath.Join(dir, logFileName), os.O_RDWR|os.O_CREATE, 0o644)
	if err != nil {
		rg.Close()
		return nil, err
	}
	s := &Stream{dir: dir, rg: rg, log: lg}

	cpPath := filepath.Join(dir, checkpointFileName)
	data, err := os.ReadFile(cpPath)
	switch {
	case err == nil:
		if err := json.Unmarshal(data, &s.cp); err != nil {
			s.closeFiles()
			return nil, fmt.Errorf("inslog: corrupt checkpoint: %w", err)
		}
		if s.cp.Version != 1 {
			s.closeFiles()
			return nil, fmt.Errorf("inslog: unsupported checkpoint version %d", s.cp.Version)
		}
		if size != 0 && s.cp.DeclaredSize != 0 && size != s.cp.DeclaredSize {
			s.closeFiles()
			return nil, ErrSizeConflict
		}
		if size != 0 {
			s.cp.DeclaredSize = size
		}
		// 崩溃可能发生在日志追加后、检查点落盘前：按检查点回滚未确认尾部。
		if err := lg.Truncate(s.cp.LogLen); err != nil {
			s.closeFiles()
			return nil, err
		}
		s.iv = s.cp.Intervals
		// 历史检查点可能不携带区间表：已确认前缀必然连续，合成虚拟区间，
		// 使重开后连续前缀计算从 Confirmed 而不是 0 开始。
		if len(s.iv) == 0 && s.cp.Confirmed > 0 {
			s.iv = []interval{{Start: 0, End: s.cp.Confirmed}}
		}
	case errors.Is(err, os.ErrNotExist):
		s.cp = checkpoint{Version: 1, DeclaredSize: size}
	default:
		s.closeFiles()
		return nil, err
	}

	info, err := rg.Stat()
	if err != nil {
		s.closeFiles()
		return nil, err
	}
	s.high = info.Size()
	return s, nil
}

func (s *Stream) closeFiles() {
	_ = s.rg.Close()
	_ = s.log.Close()
}

// Close 落盘并释放文件句柄。
func (s *Stream) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.rg.Sync(); err != nil {
		s.closeFiles()
		return err
	}
	if err := s.log.Sync(); err != nil {
		s.closeFiles()
		return err
	}
	if err := s.saveLocked(); err != nil {
		s.closeFiles()
		return err
	}
	s.closeFiles()
	return nil
}

// WriteChunk 接收流内 [offset, offset+len(p)) 的一段字节。
// 块可任意大小、任意顺序、任意重复：
//   - 与已暂存字节重叠时逐字节比对，相同则幂等忽略，不同返回 ErrConflict；
//   - 新连续前缀上的完整帧立即确认并追加进日志；
//   - 不完整的尾部帧保留在暂存区等待后续数据，不会产生任何记录。
func (s *Stream) WriteChunk(offset int64, p []byte) error {
	if offset < 0 {
		return fmt.Errorf("inslog: negative offset %d", offset)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cp.Complete {
		return ErrStreamComplete
	}
	end := offset + int64(len(p))
	if s.cp.DeclaredSize > 0 && end > s.cp.DeclaredSize {
		return fmt.Errorf("inslog: chunk exceeds declared size: %d > %d", end, s.cp.DeclaredSize)
	}
	if len(p) == 0 {
		return nil
	}

	// 1) 与此前实际接收过的字节逐段比对（不能用文件大小 high：稀疏洞中的
	// 零字节不是有效数据）。相同则幂等忽略，不同返回 ErrConflict。
	buf := make([]byte, copyBufSize)
	for _, iv := range s.iv {
		lo := iv.Start
		if lo < offset {
			lo = offset
		}
		hi := iv.End
		if hi > end {
			hi = end
		}
		for pos := lo; pos < hi; {
			n := hi - pos
			if n > int64(len(buf)) {
				n = int64(len(buf))
			}
			if _, err := s.rg.ReadAt(buf[:n], pos); err != nil {
				return err
			}
			idx := pos - offset // 块内相对偏移
			if !bytes.Equal(buf[:n], p[idx:idx+n]) {
				return fmt.Errorf("%w at offset %d", ErrConflict, pos)
			}
			pos += n
		}
	}

	// 2) 写入新字节并扩展暂存文件（洞位置由 WriteAt 稀疏保留）。
	if end > s.high {
		if err := s.rg.Truncate(end); err != nil {
			return err
		}
	}
	// 只写区间表尚未覆盖的部分，避免对已确认字节做无意义重复写。
	for _, seg := range gaps(s.iv, offset, end) {
		if _, err := s.rg.WriteAt(p[seg[0]-offset:seg[1]-offset], seg[0]); err != nil {
			return err
		}
	}
	if end > s.high {
		s.high = end
	}

	// 3) 记录覆盖区间（稀疏洞信息），再推进连续前缀上的帧。
	s.iv = mergeInterval(s.iv, offset, end)
	if err := s.parseLocked(); err != nil {
		return err
	}
	// 热路径只更新内存状态；崩溃恢复由 Sync/Close 落盘的检查点 +
	// 重开时按检查点回滚日志尾部共同保证（见 OpenStream）。
	return nil
}

// Sync 把暂存字节、已确认日志与检查点持久化到磁盘（fsync + 原子 rename）。
// 长时间接收过程中可周期性调用；Close 会自动执行一次。
func (s *Stream) Sync() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.rg.Sync(); err != nil {
		return err
	}
	if err := s.log.Sync(); err != nil {
		return err
	}
	return s.saveLocked()
}

// parseLocked 从已确认位置开始，消费连续前缀上所有 CRC 完整的帧。
func (s *Stream) parseLocked() error {
	buf := make([]byte, copyBufSize)
	for {
		confirmed := s.cp.Confirmed
		avail := contiguous(s.iv)
		if avail <= confirmed {
			return nil // 连续前缀上没有新字节
		}

		// 声明长度已全部收齐：没有更多帧，直接完成。
		if s.cp.DeclaredSize > 0 && confirmed >= s.cp.DeclaredSize {
			s.cp.Complete = true
			return nil
		}

		sr := io.NewSectionReader(s.rg, confirmed, avail-confirmed)
		fr := NewFrameReader(sr)
		hdr, err := fr.Next()
		if err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil // 帧头不完整：断尾，保留待续
			}
			return err // 魔数/版本/长度错误：数据不可信
		}
		frameEnd := confirmed + hdr.FrameLen()
		if frameEnd > avail {
			return nil // 整帧尚未收齐（可能缺载荷或 CRC 尾）
		}
		if !covers(s.iv, confirmed, frameEnd) {
			return nil // 帧字节中间有洞
		}

		// 流式读取载荷并累计 CRC，大帧也不进内存。
		// 帧字节数已由 frameEnd <= avail 保证齐全；任何提前 EOF 都属于异常。
		for fr.remain > 0 {
			if _, rerr := fr.Read(buf); rerr != nil && rerr != io.EOF {
				return rerr
			}
		}
		if err := fr.CheckCRC(); err != nil {
			return err // CRC 不匹配：坏帧，停止并把错误交给调用方
		}

		// 业务记录的 ID 必须严格递增，重复/乱序 ID 视为数据损坏。
		if hdr.Type != TypeEOF {
			if hdr.ID <= s.cp.LastRecordID {
				return fmt.Errorf("inslog: non-increasing record id %d after %d", hdr.ID, s.cp.LastRecordID)
			}
		}

		// 提交整帧到日志（逐字节拷贝，保持线格式原样）。
		if _, err := s.log.Seek(s.cp.LogLen, io.SeekStart); err != nil {
			return err
		}
		nw, err := io.CopyBuffer(s.log, io.NewSectionReader(s.rg, confirmed, hdr.FrameLen()), buf)
		if err != nil {
			return err
		}
		if nw != hdr.FrameLen() {
			return io.ErrShortWrite
		}

		s.cp.Confirmed = frameEnd
		s.cp.LogLen += nw
		if hdr.Type == TypeEOF {
			s.cp.Complete = true
			return nil
		}
		s.cp.RecordCount++
		s.cp.LastRecordID = hdr.ID

		// 收到声明长度的全部字节后即完成（即使没有 EOF 标记帧）。
		if s.cp.DeclaredSize > 0 && s.cp.Confirmed >= s.cp.DeclaredSize {
			s.cp.Complete = true
			return nil
		}
	}
}

// saveLocked 原子写入检查点（tmp + rename + 目录 fsync）。
func (s *Stream) saveLocked() error {
	s.cp.Intervals = s.iv
	data, err := json.Marshal(&s.cp)
	if err != nil {
		return err
	}
	tmp := filepath.Join(s.dir, checkpointFileName+".tmp")
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(s.dir, checkpointFileName)); err != nil {
		return err
	}
	if d, err := os.Open(s.dir); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

// Status 返回当前确认/未确认范围的快照。
func (s *Stream) Status() Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := Status{
		Received:      s.high,
		Confirmed:      s.cp.Confirmed,
		PendingStart:   s.cp.Confirmed,
		PendingEnd:     s.high,
		RecordCount:    s.cp.RecordCount,
		LastRecordID:   s.cp.LastRecordID,
		Complete:       s.cp.Complete,
		DeclaredSize:   s.cp.DeclaredSize,
	}
	if st.PendingEnd < st.PendingStart {
		st.PendingEnd = st.PendingStart
	}
	return st
}

// OpenReader 打开已确认日志的只读视图。读取器看到的永远是打开时刻已确认的内容。
func (s *Stream) OpenReader() (*Reader, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	path := filepath.Join(s.dir, logFileName)
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	return &Reader{f: f, base: 0}, nil
}

// intervalsSnapshot 供测试/诊断使用。
func (s *Stream) intervalsSnapshot() []interval {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]interval, len(s.iv))
	copy(out, s.iv)
	sort.Slice(out, func(i, j int) bool { return out[i].Start < out[j].Start })
	return out
}
