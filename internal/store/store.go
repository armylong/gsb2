// Package store 存放一卷展开前的扁平 AST 节点。
//
// 有两种实现：
//   - memStore：节点常驻内存，适用于普通卷；
//   - spoolStore：节点数超过阈值后自动迁移到临时文件的定长记录里，
//     名称字符串驻留进内存小表，展开时用带缓冲的顺序窗口回读，
//     因此即使一卷有几百万织行，进程常驻内存仍然有界。
package store

import (
	"bufio"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"

	"colcheck/internal/parse"
)

// Store 是一卷节点的扁平存储，ID 即追加序号（从 0 开始）。
type Store interface {
	AppendRow(dir string, segs []parse.Segment, pos parse.Pos)
	AppendBegin(kind parse.Kind, times int64, pos parse.Pos)
	AppendEnd(endID, beginID, subRows, totalRows int64, kind parse.Kind, times int64, pos parse.Pos)
	Len() int64
	Get(id int64) (parse.Node, error)
	// Close 释放底层资源（含删除临时文件）。
	Close() error
}

// memThreshold 是仍可常驻内存的节点数上限；超过即迁移到磁盘。
var memThreshold int64 = 40000

// SetMemThreshold 调整内存->磁盘假脱机的节点数阈值，主要供测试强制
// 走磁盘路径。必须在创建任何 Store 之前调用。
func SetMemThreshold(n int64) { memThreshold = n }

// New 按节点规模自动选择实现的存储（初始为内存，超阈值自动升级）。
func New(dir string) Store {
	return &autoStore{dir: dir}
}

type autoStore struct {
	dir   string
	mem   *memStore
	spool *spoolStore
}

func (a *autoStore) ensureSpool() error {
	if a.spool != nil {
		return nil
	}
	s, err := newSpoolStore(a.dir)
	if err != nil {
		return err
	}
	// 把已在内存中的节点逐条搬到磁盘，保持 ID 连续。
	for _, n := range a.mem.nodes {
		if err := s.writeNode(n); err != nil {
			return err
		}
	}
	a.spool = s
	a.mem = nil
	return nil
}

func (a *autoStore) AppendRow(dir string, segs []parse.Segment, pos parse.Pos) {
	n := parse.Node{Dir: dir, Segs: segs, Pos: pos}
	if a.spool != nil {
		_ = a.spool.writeNode(n)
		return
	}
	a.initMem()
	if int64(len(a.mem.nodes))+1 > memThreshold {
		if err := a.ensureSpool(); err != nil {
			panic(fmt.Errorf("切换磁盘假脱机失败: %w", err))
		}
		_ = a.spool.writeNode(n)
		return
	}
	a.mem.nodes = append(a.mem.nodes, n)
}

func (a *autoStore) AppendBegin(kind parse.Kind, times int64, pos parse.Pos) {
	n := parse.Node{Kind: kind, Times: times, Pos: pos}
	if a.spool != nil {
		_ = a.spool.writeNode(n)
		return
	}
	a.initMem()
	if int64(len(a.mem.nodes))+1 > memThreshold {
		if err := a.ensureSpool(); err != nil {
			panic(fmt.Errorf("切换磁盘假脱机失败: %w", err))
		}
		_ = a.spool.writeNode(n)
		return
	}
	a.mem.nodes = append(a.mem.nodes, n)
}

func (a *autoStore) AppendEnd(endID, beginID, subRows, totalRows int64, kind parse.Kind, times int64, pos parse.Pos) {
	n := parse.Node{
		IsEnd: true, Kind: kind, Times: times, BeginID: beginID,
		SubRows: subRows, RowCount: totalRows, Pos: pos,
	}
	if a.spool != nil {
		// 先回填 Begin 的 EndID。
		_ = a.spool.patchBeginEnd(beginID, endID)
		_ = a.spool.writeNode(n)
		return
	}
	a.initMem()
	a.mem.nodes[beginID].EndID = int64(len(a.mem.nodes))
	a.mem.nodes = append(a.mem.nodes, n)
}

func (a *autoStore) initMem() {
	if a.mem == nil {
		a.mem = &memStore{}
	}
}

func (a *autoStore) Len() int64 {
	if a.spool != nil {
		return a.spool.Len()
	}
	if a.mem != nil {
		return int64(len(a.mem.nodes))
	}
	return 0
}

func (a *autoStore) Get(id int64) (parse.Node, error) {
	if a.spool != nil {
		return a.spool.Get(id)
	}
	return a.mem.Get(id)
}

func (a *autoStore) Close() error {
	if a.spool != nil {
		return a.spool.Close()
	}
	a.mem = nil
	return nil
}

// ---------------- 内存实现 ----------------

type memStore struct {
	nodes []parse.Node
}

func (m *memStore) AppendRow(dir string, segs []parse.Segment, pos parse.Pos) {
	m.nodes = append(m.nodes, parse.Node{Dir: dir, Segs: segs, Pos: pos})
}
func (m *memStore) AppendBegin(kind parse.Kind, times int64, pos parse.Pos) {
	m.nodes = append(m.nodes, parse.Node{Kind: kind, Times: times, Pos: pos})
}
func (m *memStore) AppendEnd(endID, beginID, subRows, totalRows int64, kind parse.Kind, times int64, pos parse.Pos) {
	m.nodes[beginID].EndID = endID
	m.nodes = append(m.nodes, parse.Node{
		IsEnd: true, Kind: kind, Times: times, BeginID: beginID,
		SubRows: subRows, RowCount: totalRows, Pos: pos,
	})
}
func (m *memStore) Len() int64 { return int64(len(m.nodes)) }
func (m *memStore) Get(id int64) (parse.Node, error) {
	if id < 0 || id >= int64(len(m.nodes)) {
		return parse.Node{}, fmt.Errorf("节点 id %d 越界", id)
	}
	return m.nodes[id], nil
}
func (m *memStore) Close() error { m.nodes = nil; return nil }

// ---------------- 磁盘假脱机实现 ----------------

const (
	recSize = 96  // 定长节点记录字节数
	winSize = 512 // 顺序回读窗口（记录条数），常驻 48KiB；
	// 取较大值是因为展开在重复块重开时会回跳到块首，窗口要能容纳
	// 常见块体，避免深层嵌套重复下的窗口抖动。
)

// 记录布局（小端）：
//
//	[0]    kind(uint8)  [1] dir(uint8: 0 无/1 左/2 右) [2] segsN(uint8)
//	[3]    flags: bit0 = IsEnd
//	[4:12] times int64
//	[12:20] beginID int64
//	[20:28] endID int64
//	[28:36] subRows int64
//	[36:44] rowCount int64
//	[44:52] segBlobID int64（0 表示无）
//	[52:60] nameID int64（行级保留，色段名在 blob 内）
//	[60:68] posRoll int64 [68:76] posLine int64
//	[76:84] posOff int64  [84:92] posCol int64
//	[92:96] 保留
type spoolStore struct {
	dir      string
	recFile  *os.File
	blobFile *os.File
	namFile  *os.File
	bw       *bufio.Writer
	count    int64
	names    map[string]int64
	nameList []string
	// 顺序回读窗口
	win      [winSize]parse.Node
	winStart int64 // 窗口首条记录 ID；-1 表示未装载
	winValid bool
	winBuf   []byte
}

func newSpoolStore(dir string) (*spoolStore, error) {
	if dir == "" {
		dir = os.TempDir()
	}
	rf, err := os.CreateTemp(dir, "colcheck-rec-*.bin")
	if err != nil {
		return nil, err
	}
	bf, err := os.CreateTemp(dir, "colcheck-blob-*.bin")
	if err != nil {
		rf.Close()
		os.Remove(rf.Name())
		return nil, err
	}
	nf, err := os.CreateTemp(dir, "colcheck-name-*.bin")
	if err != nil {
		rf.Close()
		bf.Close()
		os.Remove(rf.Name())
		os.Remove(bf.Name())
		return nil, err
	}
	return &spoolStore{
		dir: dir, recFile: rf, blobFile: bf, namFile: nf,
		bw:       bufio.NewWriterSize(rf, 32*1024),
		names:    map[string]int64{},
		winStart: -1,
		winBuf:   make([]byte, recSize*winSize),
	}, nil
}

func (s *spoolStore) intern(name string) (int64, error) {
	if id, ok := s.names[name]; ok {
		return id, nil
	}
	id := int64(len(s.nameList))
	var hdr [4]byte
	nb := []byte(name)
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(nb)))
	if _, err := s.namFile.Write(hdr[:]); err != nil {
		return 0, err
	}
	if _, err := s.namFile.Write(nb); err != nil {
		return 0, err
	}
	s.names[name] = id
	s.nameList = append(s.nameList, name)
	return id, nil
}

// writeSegs 把一行的色段追加到 blob 文件，返回 blobID（字节偏移）。
func (s *spoolStore) writeSegs(segs []parse.Segment) (int64, error) {
	id, err := s.blobFile.Seek(0, io.SeekCurrent)
	if err != nil {
		return 0, err
	}
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(segs)))
	if _, err := s.blobFile.Write(hdr[:]); err != nil {
		return 0, err
	}
	for _, sg := range segs {
		nid, err := s.intern(sg.Name)
		if err != nil {
			return 0, err
		}
		var b [16]byte
		binary.LittleEndian.PutUint64(b[0:8], uint64(nid))
		binary.LittleEndian.PutUint64(b[8:16], uint64(sg.Width))
		if _, err := s.blobFile.Write(b[:]); err != nil {
			return 0, err
		}
	}
	return id, nil
}

func (s *spoolStore) writeNode(n parse.Node) error {
	var rec [recSize]byte
	rec[0] = uint8(n.Kind)
	switch n.Dir {
	case "左":
		rec[1] = 1
	case "右":
		rec[1] = 2
	}
	if len(n.Segs) > 255 {
		return fmt.Errorf("单行色段数 %d 超过 255", len(n.Segs))
	}
	rec[2] = uint8(len(n.Segs))
	if n.IsEnd {
		rec[3] = 1
	}
	putI64(rec[4:12], n.Times)
	putI64(rec[12:20], n.BeginID)
	putI64(rec[20:28], n.EndID)
	putI64(rec[28:36], n.SubRows)
	putI64(rec[36:44], n.RowCount)
	blobID := int64(0)
	if len(n.Segs) > 0 {
		bid, err := s.writeSegs(n.Segs)
		if err != nil {
			return err
		}
		blobID = bid + 1 // 0 保留为“无色段”
	}
	putI64(rec[44:52], blobID)
	putI64(rec[52:60], 0)
	putI64(rec[60:68], int64(n.Pos.Roll))
	putI64(rec[68:76], n.Pos.Line)
	putI64(rec[76:84], n.Pos.Offset)
	putI64(rec[84:92], int64(n.Pos.Col))
	if _, err := s.bw.Write(rec[:]); err != nil {
		return err
	}
	s.count++
	return nil
}

func (s *spoolStore) patchBeginEnd(beginID, endID int64) error {
	if err := s.bw.Flush(); err != nil {
		return err
	}
	var b [8]byte
	putI64(b[:], endID)
	_, err := s.recFile.WriteAt(b[:], beginID*recSize+20)
	return err
}

func (s *spoolStore) Len() int64 { return s.count }

// readSegs 从 blob 回读一行色段（名称通过驻留表还原）。
func (s *spoolStore) readSegs(blobID int64) ([]parse.Segment, error) {
	off := blobID - 1
	var hdr [4]byte
	if _, err := s.blobFile.ReadAt(hdr[:], off); err != nil {
		return nil, err
	}
	n := binary.LittleEndian.Uint32(hdr[:])
	segs := make([]parse.Segment, 0, n)
	pos := off + 4
	var b [16]byte
	for i := uint32(0); i < n; i++ {
		if _, err := s.blobFile.ReadAt(b[:], pos); err != nil {
			return nil, err
		}
		pos += 16
		nid := int64(binary.LittleEndian.Uint64(b[0:8]))
		w := int64(binary.LittleEndian.Uint64(b[8:16]))
		if nid < 0 || int(nid) >= len(s.nameList) {
			return nil, fmt.Errorf("色段名称 id %d 越界", nid)
		}
		segs = append(segs, parse.Segment{Name: s.nameList[nid], Width: w})
	}
	return segs, nil
}

func (s *spoolStore) decode(rec []byte) (parse.Node, error) {
	var n parse.Node
	n.IsEnd = rec[3]&1 != 0
	n.Kind = parse.Kind(rec[0])
	switch rec[1] {
	case 1:
		n.Dir = "左"
	case 2:
		n.Dir = "右"
	}
	n.Times = getI64(rec[4:12])
	n.BeginID = getI64(rec[12:20])
	n.EndID = getI64(rec[20:28])
	n.SubRows = getI64(rec[28:36])
	n.RowCount = getI64(rec[36:44])
	blobID := getI64(rec[44:52])
	n.Pos = parse.Pos{
		Roll:   int(getI64(rec[60:68])),
		Line:   getI64(rec[68:76]),
		Offset: getI64(rec[76:84]),
		Col:    int(getI64(rec[84:92])),
	}
	if blobID > 0 {
		segs, err := s.readSegs(blobID)
		if err != nil {
			return n, err
		}
		n.Segs = segs
	}
	return n, nil
}

func (s *spoolStore) Get(id int64) (parse.Node, error) {
	if id < 0 || id >= s.count {
		return parse.Node{}, fmt.Errorf("节点 id %d 越界(共 %d)", id, s.count)
	}
	// 命中顺序窗口则零系统调用。
	if s.winValid && id >= s.winStart && id < s.winStart+winSize {
		return s.win[id-s.winStart], nil
	}
	if err := s.bw.Flush(); err != nil {
		return parse.Node{}, err
	}
	// 窗口对齐到 winSize 边界，展开为顺序访问，命中率接近 100%。
	start := (id / winSize) * winSize
	n := s.count - start
	if n > winSize {
		n = winSize
	}
	buf := s.winBuf[:n*recSize]
	if _, err := s.recFile.ReadAt(buf, start*recSize); err != nil && !errors.Is(err, io.EOF) {
		return parse.Node{}, err
	}
	for i := int64(0); i < n; i++ {
		node, err := s.decode(buf[i*recSize : (i+1)*recSize])
		if err != nil {
			return parse.Node{}, err
		}
		s.win[i] = node
	}
	s.winStart = start
	s.winValid = true
	return s.win[id-start], nil
}

func (s *spoolStore) Close() error {
	var first error
	for _, f := range []*os.File{s.recFile, s.blobFile, s.namFile} {
		if f == nil {
			continue
		}
		name := f.Name()
		if err := f.Close(); err != nil && first == nil {
			first = err
		}
		if err := os.Remove(name); err != nil && first == nil && !os.IsNotExist(err) {
			first = err
		}
	}
	return first
}

func putI64(b []byte, v int64) { binary.LittleEndian.PutUint64(b, uint64(v)) }
func getI64(b []byte) int64    { return int64(binary.LittleEndian.Uint64(b)) }
