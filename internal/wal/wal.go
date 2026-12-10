// Package wal 实现本地追加式预写日志(WAL)。
//
// 磁盘帧格式(大端):
//
//	+----------------+------------------+------------------+
//	| payloadLen u32 | crc32-IEEE u32   | payload 字节      |
//	+----------------+------------------+------------------+
//
// payload 是一个 JSON Envelope(类型 + 事件体)。每条帧要么完整且 CRC 正确,
// 要么属于断电时写了一半的尾部: Scan 会返回最后一个完好帧的结束偏移,
// 由恢复流程截断该撕裂尾部; 完整帧 CRC 不符则视为损坏并报错, 不静默丢弃。
package wal

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sync"
)

const (
	headerSize = 8
	// MaxPayload 单帧上限 64MiB, 足够容纳一次整批旧数据导入。
	MaxPayload = 64 << 20
)

// Envelope 是帧内的逻辑记录外壳。
type Envelope struct {
	Type string          `json:"type"`
	Data json.RawMessage `json:"data"`
}

// WAL 追加日志句柄, 并发安全。
type WAL struct {
	path string
	f    *os.File
	mu   sync.Mutex
}

// Open 打开(必要时创建)WAL 文件并定位到末尾。
func Open(path string) (*WAL, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &WAL{path: path, f: f}, nil
}

// Path 返回日志文件路径。
func (w *WAL) Path() string { return w.path }

// Append 序列化 payload 为 Envelope 并追加一帧。sync=true 时落盘后 fsync,
// 保证调用返回前记录已持久化。
func (w *WAL) Append(typ string, payload any, sync bool) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("wal: marshal %s: %w", typ, err)
	}
	env := Envelope{Type: typ, Data: data}
	raw, err := json.Marshal(env)
	if err != nil {
		return fmt.Errorf("wal: marshal envelope %s: %w", typ, err)
	}
	frame, err := Frame(raw)
	if err != nil {
		return err
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if _, err := writeFull(w.f, frame); err != nil {
		return fmt.Errorf("wal: append %s: %w", typ, err)
	}
	if sync {
		if err := w.f.Sync(); err != nil {
			return fmt.Errorf("wal: sync %s: %w", typ, err)
		}
	}
	return nil
}

// Sync 强制把缓冲数据刷到磁盘。
func (w *WAL) Sync() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.f.Sync()
}

// Close 关闭文件。
func (w *WAL) Close() error {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.f.Close()
}

// Frame 把 payload 编码成完整磁盘帧。
func Frame(payload []byte) ([]byte, error) {
	if len(payload) > MaxPayload {
		return nil, fmt.Errorf("wal: payload too large: %d > %d", len(payload), MaxPayload)
	}
	frame := make([]byte, headerSize+len(payload))
	binary.BigEndian.PutUint32(frame[0:4], uint32(len(payload)))
	binary.BigEndian.PutUint32(frame[4:8], crc32.ChecksumIEEE(payload))
	copy(frame[headerSize:], payload)
	return frame, nil
}

// ScanResult 是扫描日志的结果。
type ScanResult struct {
	Records   []Envelope
	GoodBytes int64 // 最后一个完好帧结束的文件偏移
	Size      int64 // 扫描时文件大小
	TornBytes int64 // 疑似撕裂尾部字节数(Size-GoodBytes), 仅当 Corrupt==nil 时可安全截断
	// Corrupt 表示遇到完整帧但 CRC/长度非法(真正的损坏, 不能截断掩盖)。
	Corrupt error
}

// Scan 顺序读取整个 WAL, 校验每一帧。
func Scan(path string) (ScanResult, error) {
	f, err := os.Open(path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return ScanResult{}, nil
		}
		return ScanResult{}, err
	}
	defer f.Close()

	fi, err := f.Stat()
	if err != nil {
		return ScanResult{}, err
	}
	res := ScanResult{Size: fi.Size()}

	var offset int64
	header := make([]byte, headerSize)
	for {
		hStart := offset
		n, err := io.ReadFull(f, header)
		if err == io.EOF && n == 0 {
			break // 干净到达文件末尾
		}
		if errors.Is(err, io.ErrUnexpectedEOF) {
			// 帧头写了一半 -> 撕裂尾部。
			res.TornBytes = res.Size - hStart
			break
		}
		if err != nil {
			return res, err
		}
		offset += int64(n)
		payloadLen := binary.BigEndian.Uint32(header[0:4])
		wantCRC := binary.BigEndian.Uint32(header[4:8])
		if payloadLen == 0 || payloadLen > MaxPayload {
			res.Corrupt = fmt.Errorf("wal: invalid payload length %d at offset %d", payloadLen, hStart)
			break
		}
		payload := make([]byte, payloadLen)
		if _, err := io.ReadFull(f, payload); err != nil {
			if errors.Is(err, io.ErrUnexpectedEOF) {
				res.TornBytes = res.Size - hStart
				break
			}
			return res, err
		}
		offset += int64(payloadLen)
		if got := crc32.ChecksumIEEE(payload); got != wantCRC {
			res.Corrupt = fmt.Errorf("wal: crc mismatch at offset %d (want %08x got %08x)", hStart, wantCRC, got)
			break
		}
		var env Envelope
		if err := json.Unmarshal(payload, &env); err != nil {
			res.Corrupt = fmt.Errorf("wal: bad envelope json at offset %d: %w", hStart, err)
			break
		}
		res.Records = append(res.Records, env)
		res.GoodBytes = offset
	}
	if res.TornBytes > 0 && res.GoodBytes == 0 && len(res.Records) == 0 {
		// 整个文件只有撕裂数据。
		res.GoodBytes = 0
	}
	return res, nil
}

// TruncateTo 把日志截断到 size 偏移并 fsync(用于丢弃撕裂尾部)。
func TruncateTo(path string, size int64) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()
	if err := f.Truncate(size); err != nil {
		return err
	}
	return f.Sync()
}

// SyncDir fsync 目录, 保证目录项变更(rename/create)持久化。
func SyncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	return d.Sync()
}

func writeFull(f *os.File, b []byte) (int, error) {
	total := 0
	for len(b) > 0 {
		n, err := f.Write(b)
		total += n
		if err != nil {
			return total, err
		}
		if n == 0 {
			return total, io.ErrShortWrite
		}
		b = b[n:]
	}
	return total, nil
}
