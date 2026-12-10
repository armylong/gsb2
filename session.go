package inslog

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// 会话把多个连续文件作为一次巡检批次管理。每个文件拥有独立的流：
// 前一份文件的截断只影响它自己的未确认范围，下一份文件的帧解析从
// 全新状态开始；全局绝对偏移按文件声明长度累加，与实际收到多少无关。
const (
	sessionMetaName = "session.json"
	streamsDirName  = "streams"
)

// ErrFileNotFound 会话中不存在指定序号的文件。
var ErrFileNotFound = errors.New("inslog: file not found in session")

type fileMeta struct {
	Index        int    `json:"index"`
	Name         string `json:"name"`
	DeclaredSize int64  `json:"declared_size"`
	Base         int64  `json:"base"` // 该文件在会话全局字节空间中的起点
}

type sessionMeta struct {
	Version int        `json:"version"`
	Files   []fileMeta `json:"files"`
}

// Session 管理一组连续文件流。
type Session struct {
	dir string
	meta sessionMeta
}

// CreateSession 在 dir 创建新会话（目录必须不存在或为空）。
func CreateSession(dir string) (*Session, error) {
	if err := os.MkdirAll(filepath.Join(dir, streamsDirName), 0o755); err != nil {
		return nil, err
	}
	s := &Session{dir: dir, meta: sessionMeta{Version: 1}}
	if err := s.save(); err != nil {
		return nil, err
	}
	return s, nil
}

// OpenSession 打开已有会话。
func OpenSession(dir string) (*Session, error) {
	data, err := os.ReadFile(filepath.Join(dir, sessionMetaName))
	if err != nil {
		return nil, err
	}
	s := &Session{dir: dir}
	if err := json.Unmarshal(data, &s.meta); err != nil {
		return nil, fmt.Errorf("inslog: corrupt session meta: %w", err)
	}
	if s.meta.Version != 1 {
		return nil, fmt.Errorf("inslog: unsupported session version %d", s.meta.Version)
	}
	return s, nil
}

func (s *Session) save() error {
	data, err := json.MarshalIndent(&s.meta, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(s.dir, sessionMetaName+".tmp")
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(s.dir, sessionMetaName))
}

// AddFile 登记一个连续文件。base 按此前文件的声明长度累加，
// 因此即使前一份文件被截断，后续文件的绝对位置类别保持不变。
// size 为声明长度（未知传 0）；name 是终端侧文件名，仅作元数据。
func (s *Session) AddFile(name string, size int64) (index int, err error) {
	for _, f := range s.meta.Files {
		if f.Name == name {
			return f.Index, fmt.Errorf("inslog: duplicate file name %q", name)
		}
	}
	index = len(s.meta.Files)
	base := int64(0)
	if index > 0 {
		prev := s.meta.Files[index-1]
		base = prev.Base + prev.DeclaredSize
	}
	s.meta.Files = append(s.meta.Files, fileMeta{
		Index: index, Name: name, DeclaredSize: size, Base: base,
	})
	if err := s.save(); err != nil {
		return -1, err
	}
	return index, nil
}

// StreamDir 返回指定文件的流目录。
func (s *Session) StreamDir(index int) string {
	return filepath.Join(s.dir, streamsDirName, fmt.Sprintf("file-%06d", index))
}

// OpenFile 打开（或重开）指定文件的接收流。
func (s *Session) OpenFile(index int) (*Stream, error) {
	if index < 0 || index >= len(s.meta.Files) {
		return nil, ErrFileNotFound
	}
	f := s.meta.Files[index]
	return OpenStream(s.StreamDir(index), f.DeclaredSize)
}

// OpenFileReader 打开指定文件已确认日志的读取器，记录偏移使用会话全局绝对位置。
func (s *Session) OpenFileReader(index int) (*Reader, error) {
	if index < 0 || index >= len(s.meta.Files) {
		return nil, ErrFileNotFound
	}
	rd, err := OpenStream(s.StreamDir(index), s.meta.Files[index].DeclaredSize)
	if err != nil {
		return nil, err
	}
	r, err := rd.OpenReader()
	if err != nil {
		rd.Close()
		return nil, err
	}
	r.base = s.meta.Files[index].Base
	// 流的文件句柄仅用于打开日志，读取器持有独立句柄。
	_ = rd.Close()
	return r, nil
}

// FileInfo 是会话中一个文件的静态信息与实时状态。
type FileInfo struct {
	Index  int
	Name   string
	Base   int64
	Size   int64
	Status Status
}

// Files 按序返回所有文件的信息与当前确认状态。
func (s *Session) Files() ([]FileInfo, error) {
	out := make([]FileInfo, 0, len(s.meta.Files))
	for _, f := range s.meta.Files {
		st, err := func() (Status, error) {
			stream, err := OpenStream(s.StreamDir(f.Index), f.DeclaredSize)
			if err != nil {
				return Status{}, err
			}
			defer stream.Close()
			return stream.Status(), nil
		}()
		if err != nil {
			return nil, err
		}
		out = append(out, FileInfo{
			Index: f.Index, Name: f.Name, Base: f.Base,
			Size: f.DeclaredSize, Status: st,
		})
	}
	return out, nil
}
