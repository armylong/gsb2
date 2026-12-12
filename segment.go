package milllog

import (
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
)

// 日志分段文件名按"首帧序号"命名，例如 0000000000000001.log / .idx。
const lenPrefixSize = 4

// indexEntry 是稀疏索引的一项：段内 offset 处的帧首序号是 Seq。
// 定长二进制，追加写；idx 文件同样靠尾部截断处理撕裂。
type indexEntry struct {
	Seq    uint64
	Offset int64
}

const indexEntrySize = 24 // magic(4)+pad(4)+seq(8)+offset(8)

var indexMagic = [4]byte{'M', 'I', 'D', 'X'}

// Segment 表示一个日志分段。活动段可追加，密封段只读。
//
// 文件名使用单调递增的段 ID（id），与段内首帧序号（minSeq）解耦：
// 滚动和压缩都会分配新 ID，因此任何时刻文件名都唯一，rename 发布
// 不会覆盖活段。
type Segment struct {
	dir     string
	id      uint64 // 段 ID（=文件名），全局单调，只增不复用
	logPath string
	idxPath string

	logFile *os.File
	idxFile *os.File

	mu sync.Mutex // 保护下面所有字段以及文件写偏移

	size        int64 // 日志有效长度（恢复后已截断撕裂尾部）
	idxEntries  []indexEntry
	lastIndexAt int64  // 上一次写索引时的日志长度
	minSeq      uint64 // 段内首帧序号（空段为 0）
	maxSeq      uint64
	active      bool
	sealed      bool
	doSync      bool

	// 读引用计数：压缩/删除前必须等待在途读结束。
	refs sync.WaitGroup
}

func segmentPaths(dir string, id uint64) (string, string) {
	name := filepath.Join(dir, u64Hex(id))
	return name + ".log", name + ".idx"
}

func u64Hex(v uint64) string {
	const hexd = "0123456789abcdef"
	var b [16]byte
	for i := 15; i >= 0; i-- {
		b[i] = hexd[v&0xf]
		v >>= 4
	}
	return string(b[:])
}

func parseHexName(name string) (uint64, bool) {
	if len(name) != 16 {
		return 0, false
	}
	var v uint64
	for i := 0; i < 16; i++ {
		c := name[i]
		var d byte
		switch {
		case c >= '0' && c <= '9':
			d = c - '0'
		case c >= 'a' && c <= 'f':
			d = c - 'a' + 10
		default:
			return 0, false
		}
		v = v<<4 | uint64(d)
	}
	return v, true
}

// createSegment 在 dir 下新建 ID 为 id 的活动分段。
func createSegment(dir string, id uint64, doSync bool) (*Segment, error) {
	logPath, idxPath := segmentPaths(dir, id)
	lf, err := os.OpenFile(logPath, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return nil, err
	}
	xf, err := os.OpenFile(idxPath, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		lf.Close()
		return nil, err
	}
	s := &Segment{
		dir:         dir,
		id:          id,
		logPath:     logPath,
		idxPath:     idxPath,
		logFile:     lf,
		idxFile:     xf,
		active:      true,
		doSync:      doSync,
		lastIndexAt: -1,
	}
	return s, nil
}

// openSegment 打开已有分段并重放：加载稀疏索引、扫描索引之后的帧、
// 截断撕裂尾部。active=true 时打开后仍可追加，否则密封只读。
func openSegment(dir string, id uint64, active bool, indexInterval int64, doSync bool) (*Segment, error) {
	logPath, idxPath := segmentPaths(dir, id)
	lf, err := os.OpenFile(logPath, os.O_RDWR, 0o644)
	if err != nil {
		return nil, err
	}
	xf, err := os.OpenFile(idxPath, os.O_RDWR, 0o644)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			lf.Close()
			return nil, err
		}
		// 索引缺失：从零重建（日志是唯一权威）。
		xf, err = os.OpenFile(idxPath, os.O_RDWR|os.O_CREATE|os.O_EXCL, 0o644)
		if err != nil {
			lf.Close()
			return nil, err
		}
	}
	s := &Segment{
		dir:         dir,
		id:          id,
		logPath:     logPath,
		idxPath:     idxPath,
		logFile:     lf,
		idxFile:     xf,
		active:      active,
		sealed:      !active,
		doSync:      doSync,
		lastIndexAt: -1,
	}
	if err := s.recover(indexInterval); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}

func (s *Segment) recover(indexInterval int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	// 1) 加载索引，损坏/撕裂则回退到最后一个合法项。
	info, err := s.idxFile.Stat()
	if err != nil {
		return err
	}
	idxSize := info.Size()
	valid := int64(0)
	for valid+indexEntrySize <= idxSize {
		var buf [indexEntrySize]byte
		if _, err := s.idxFile.ReadAt(buf[:], valid); err != nil {
			return err
		}
		var magic [4]byte
		copy(magic[:], buf[0:4])
		if magic != indexMagic {
			break
		}
		ent := indexEntry{
			Seq:    binary.BigEndian.Uint64(buf[8:16]),
			Offset: int64(binary.BigEndian.Uint64(buf[16:24])),
		}
		s.idxEntries = append(s.idxEntries, ent)
		valid += indexEntrySize
	}
	if valid != idxSize {
		if err := s.idxFile.Truncate(valid); err != nil {
			return err
		}
	}

	// 2) 从索引覆盖位置开始扫描日志，逐帧校验。
	logInfo, err := s.logFile.Stat()
	if err != nil {
		return err
	}
	logSize := logInfo.Size()
	off := int64(0)
	if n := len(s.idxEntries); n > 0 {
		off = s.idxEntries[n-1].Offset
	}
	var firstSeq, lastSeq uint64
	haveSeq := false
	// 已有索引时，最后一个索引项对应的帧不再重复建索引。
	var indexedOff int64 = -1
	if n := len(s.idxEntries); n > 0 {
		indexedOff = s.idxEntries[n-1].Offset
		s.lastIndexAt = indexedOff
	}
	for off < logSize {
		frame, n, err := s.readFrameAt(off)
		if err != nil {
			// 撕裂尾部（长度前缀不完整、帧不完整或 CRC 错）：截断丢弃。
			if errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF) ||
				errors.Is(err, errFrameShort) || errors.Is(err, errFrameCRC) ||
				errors.Is(err, errFrameMagic) || errors.Is(err, errFrameVersion) ||
				errors.Is(err, errFramePayload) {
				break
			}
			return err
		}
		dec, err := decodeBatch(frame)
		if err != nil {
			break
		}
		if !haveSeq {
			firstSeq = dec.Seq
			haveSeq = true
		}
		lastSeq = dec.Seq
		// 只给索引覆盖点之后的新帧补稀疏索引。
		if off != indexedOff && (s.lastIndexAt < 0 || off-s.lastIndexAt >= indexInterval) {
			if err := s.appendIndexLocked(indexEntry{Seq: dec.Seq, Offset: off}); err != nil {
				return err
			}
			s.lastIndexAt = off
		}
		off += n
	}

	if off != logSize {
		if err := s.logFile.Truncate(off); err != nil {
			return err
		}
		if err := syncFile(s.logFile); err != nil {
			return err
		}
	}
	s.size = off
	if haveSeq {
		s.minSeq = firstSeq
		s.maxSeq = lastSeq
	}
	return nil
}

// readFrameAt 读取 off 处的"长度前缀+帧"，返回帧体与总占用字节数。
func (s *Segment) readFrameAt(off int64) (frame []byte, total int64, err error) {
	var lenBuf [lenPrefixSize]byte
	if err = readFullAt(s.logFile, lenBuf[:], off); err != nil {
		return nil, 0, err
	}
	frameLen := int64(binary.BigEndian.Uint32(lenBuf[:]))
	if frameLen <= 0 || frameLen > maxFrameLen {
		return nil, 0, errFrameShort
	}
	frame = make([]byte, frameLen)
	if err = readFullAt(s.logFile, frame, off+lenPrefixSize); err != nil {
		return nil, 0, err
	}
	return frame, lenPrefixSize + frameLen, nil
}

// appendFrame 向活动段追加一帧（长度前缀+体），fsync 后更新索引。
// crashHook（测试用）在帧体只写了一半时触发，用于模拟进程被杀留下
// 的半批撕裂尾部：磁盘上有完整长度前缀 + 残缺帧体，恢复时必须截断。
func (s *Segment) appendFrame(frame []byte, indexInterval int64, crashHook func()) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.active || s.sealed {
		return errors.New("milllog: segment is not active")
	}
	off := s.size
	var lenBuf [lenPrefixSize]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(frame)))
	if _, err := s.logFile.WriteAt(lenBuf[:], off); err != nil {
		return err
	}
	if crashHook != nil && len(frame) > 2 {
		// 先写一半帧体并强制落盘，再触发崩溃 → 稳定复现撕裂帧。
		half := len(frame) / 2
		if _, err := s.logFile.WriteAt(frame[:half], off+lenPrefixSize); err != nil {
			return err
		}
		_ = syncFile(s.logFile)
		crashHook()
		// 钩子若返回（测试未真正退出），继续写完，逻辑上仍是一次完整追加。
		if _, err := s.logFile.WriteAt(frame[half:], off+lenPrefixSize+int64(half)); err != nil {
			return err
		}
	} else {
		if _, err := s.logFile.WriteAt(frame, off+lenPrefixSize); err != nil {
			return err
		}
	}
	if err := s.syncData(); err != nil {
		return err
	}
	newSize := off + lenPrefixSize + int64(len(frame))
	s.size = newSize
	dec, err := decodeBatch(frame)
	if err != nil {
		return err
	}
	if s.minSeq == 0 {
		s.minSeq = dec.Seq
	}
	s.maxSeq = dec.Seq
	if s.lastIndexAt < 0 || off-s.lastIndexAt >= indexInterval {
		if err := s.appendIndexLocked(indexEntry{Seq: dec.Seq, Offset: off}); err != nil {
			return err
		}
		s.lastIndexAt = off
	}
	return nil
}

func (s *Segment) appendIndexLocked(ent indexEntry) error {
	var buf [indexEntrySize]byte
	copy(buf[0:4], indexMagic[:])
	binary.BigEndian.PutUint64(buf[8:16], ent.Seq)
	binary.BigEndian.PutUint64(buf[16:24], uint64(ent.Offset))
	if _, err := s.idxFile.WriteAt(buf[:], int64(len(s.idxEntries))*indexEntrySize); err != nil {
		return err
	}
	// 索引是日志的派生物，恢复时可从日志重新扫描，因此不随每项 fsync；
	// 撕裂的索引尾部在 openSegment.recover 中按 magic 截断重建。
	// 周期性落盘仅为缩短重开时的扫描距离。
	if len(s.idxEntries)%64 == 63 {
		_ = syncFile(s.idxFile)
	}
	s.idxEntries = append(s.idxEntries, ent)
	return nil
}

// seekOffset 返回序号 seq 所在或之前最近索引项的文件偏移，
// 调用方从该偏移顺序扫描即可定位。
func (s *Segment) seekOffset(seq uint64) int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	off := int64(0)
	for _, ent := range s.idxEntries {
		if ent.Seq > seq {
			break
		}
		off = ent.Offset
	}
	return off
}

// snapshotState 返回段 ID、首帧序号、末帧序号、字节大小、是否活动。
func (s *Segment) snapshotState() (id, minSeq, maxSeq uint64, size int64, active bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.id, s.minSeq, s.maxSeq, s.size, s.active && !s.sealed
}

// syncData 在启用持久同步时 fsync 日志文件；关闭同步时为空操作。
// 恢复截断等必须落盘的路径直接调用 syncFile，不走这个开关。
func (s *Segment) syncData() error {
	if !s.doSync {
		return nil
	}
	return syncFile(s.logFile)
}

// seal 把活动段转为只读密封段。
func (s *Segment) seal() {
	s.mu.Lock()
	s.active = false
	s.sealed = true
	s.mu.Unlock()
}

func (s *Segment) hold()        { s.refs.Add(1) }
func (s *Segment) release()     { s.refs.Done() }
func (s *Segment) waitReaders() { s.refs.Wait() }

func (s *Segment) removeFiles() error {
	err1 := os.Remove(s.logPath)
	err2 := os.Remove(s.idxPath)
	if err1 != nil && !errors.Is(err1, os.ErrNotExist) {
		return err1
	}
	return err2
}

func (s *Segment) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	err1 := s.logFile.Close()
	err2 := s.idxFile.Close()
	if err1 != nil {
		return err1
	}
	return err2
}
