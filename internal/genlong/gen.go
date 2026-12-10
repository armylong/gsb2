// Package genlong produces a reproducible long-shoot input set: a manifest
// plus N deterministic raw photo files whose total size exceeds a requested
// threshold (by default > 3 GiB).  Same options and seed always yield
// byte-identical files and manifest.
package genlong

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Defaults match the delivered reproducible long-shoot fixture:
// 25 photos * 128 MiB = 3200 MiB (3.125 GiB, ~3.36 GB decimal).
const (
	DefaultSeed      int64 = 20261211
	DefaultCount           = 25
	DefaultPhotoSize       = int64(128 << 20) // 128 MiB
	DefaultShootID         = "LONG-SHOOT-20261211-3GB"
	DefaultCreatedAt       = "2026-12-11T00:00:00Z"
)

// Options parameterise Generate.
type Options struct {
	OutDir    string
	ShootID   string
	CreatedAt string
	Seed      int64
	Count     int
	PhotoSize int64
}

// PhotoInfo is one generated photo row.
type PhotoInfo struct {
	Seq         uint64            `json:"seq"`
	File        string            `json:"file"`
	PhotoID     string            `json:"photo_id"`
	ContentType string            `json:"content_type"`
	Size        int64             `json:"size"`
	SHA256      string            `json:"sha256"`
	Annotations map[string]string `json:"annotations"`
}

// Manifest is the generated manifest (same shape as psq.Manifest plus hashes).
type Manifest struct {
	ShootID    string      `json:"shoot_id"`
	CreatedAt  string      `json:"created_at"`
	Note       string      `json:"note"`
	Seed       int64       `json:"seed"`
	PhotoSize  int64       `json:"photo_size"`
	Photos     []PhotoInfo `json:"photos"`
	TotalBytes int64       `json:"total_bytes"`
}

// ParseSize parses sizes such as "130MiB", "3GiB", "500MB", "1048576".
func ParseSize(s string) (int64, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, fmt.Errorf("empty size")
	}
	units := []struct {
		suffix string
		mul    int64
	}{
		{"MiB", 1 << 20}, {"GiB", 1 << 30}, {"KiB", 1 << 10},
		{"MB", 1_000_000}, {"GB", 1_000_000_000}, {"KB", 1_000},
		{"B", 1},
	}
	for _, u := range units {
		if strings.HasSuffix(s, u.suffix) {
			n, err := strconv.ParseInt(strings.TrimSpace(strings.TrimSuffix(s, u.suffix)), 10, 64)
			if err != nil {
				return 0, err
			}
			return n * u.mul, nil
		}
	}
	return strconv.ParseInt(s, 10, 64)
}

// photoStream emits one deterministic photo payload of exactly size bytes.
// Layout: 8-byte magic "PSPHOTO1", u64 seed, u64 seq, then a repeating
// 64 KiB xorshift-derived pattern unique per (seed, seq).
type photoStream struct {
	seed, seq, size, off int64
	hdr                  []byte
	pattern              []byte
	patOff               int
}

func newPhotoStream(seed int64, seq uint64, size int64) *photoStream {
	p := &photoStream{seed: seed, seq: int64(seq), size: size}
	p.hdr = make([]byte, 24)
	copy(p.hdr[0:8], "PSPHOTO1")
	putLE64(p.hdr[8:16], uint64(seed))
	putLE64(p.hdr[16:24], seq)
	// Deterministic 64 KiB pattern from xorshift64*.
	state := uint64(seed) ^ (uint64(seq)*0x9E3779B97F4A7C15 + 0xBF58476D1CE4E5B9)
	if state == 0 {
		state = 0x123456789ABCDEF0
	}
	p.pattern = make([]byte, 64<<10)
	for i := 0; i < len(p.pattern); i += 8 {
		// xorshift64*
		x := state
		x ^= x >> 12
		x ^= x << 25
		x ^= x >> 27
		state = x
		v := x * 0x2545F4914F6CDD1D
		putLE64(p.pattern[i:i+8], v)
	}
	return p
}

func (p *photoStream) Read(dst []byte) (int, error) {
	if p.off >= p.size {
		return 0, io.EOF
	}
	written := 0
	// header first
	if p.off < int64(len(p.hdr)) {
		n := copy(dst, p.hdr[p.off:])
		p.off += int64(n)
		written += n
		dst = dst[n:]
	}
	for len(dst) > 0 && p.off < p.size {
		avail := len(p.pattern) - p.patOff
		if int64(avail) > p.size-p.off {
			avail = int(p.size - p.off)
		}
		n := copy(dst, p.pattern[p.patOff:p.patOff+avail])
		p.patOff += n
		if p.patOff == len(p.pattern) {
			p.patOff = 0
		}
		p.off += int64(n)
		written += n
		dst = dst[n:]
	}
	if p.off >= p.size {
		return written, io.EOF
	}
	return written, nil
}

func putLE64(b []byte, v uint64) {
	for i := 0; i < 8; i++ {
		b[i] = byte(v >> (8 * i))
	}
}

// Generate writes the input set under opts.OutDir and returns its manifest.
func Generate(opts Options) (*Manifest, error) {
	if opts.OutDir == "" {
		return nil, fmt.Errorf("genlong: OutDir required")
	}
	if opts.Count <= 0 {
		return nil, fmt.Errorf("genlong: Count must be positive")
	}
	if opts.PhotoSize <= 24 {
		return nil, fmt.Errorf("genlong: PhotoSize too small")
	}
	if opts.ShootID == "" {
		opts.ShootID = DefaultShootID
	}
	if opts.CreatedAt == "" {
		opts.CreatedAt = DefaultCreatedAt
	}
	if opts.Seed == 0 {
		opts.Seed = DefaultSeed
	}
	if err := os.MkdirAll(filepath.Join(opts.OutDir, "photos"), 0o755); err != nil {
		return nil, err
	}
	m := &Manifest{
		ShootID: opts.ShootID, CreatedAt: opts.CreatedAt,
		Note: "可重现长拍摄输入: 确定性伪原始照片序列",
		Seed: opts.Seed, PhotoSize: opts.PhotoSize,
		Photos: []PhotoInfo{},
	}
	for i := 1; i <= opts.Count; i++ {
		seq := uint64(i)
		rel := filepath.Join("photos", fmt.Sprintf("%05d.photo", i))
		full := filepath.Join(opts.OutDir, rel)
		f, err := os.OpenFile(full, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
		if err != nil {
			return nil, err
		}
		h := sha256.New()
		src := newPhotoStream(opts.Seed, seq, opts.PhotoSize)
		n, err := io.Copy(io.MultiWriter(f, h), src)
		if err != nil {
			f.Close()
			return nil, fmt.Errorf("write %s: %w", rel, err)
		}
		if err := f.Close(); err != nil {
			return nil, err
		}
		if n != opts.PhotoSize {
			return nil, fmt.Errorf("%s: wrote %d bytes, want %d", rel, n, opts.PhotoSize)
		}
		m.Photos = append(m.Photos, PhotoInfo{
			Seq: seq, File: rel,
			PhotoID:     fmt.Sprintf("%s-%05d", opts.ShootID, i),
			ContentType: "application/x-ps-photo",
			Size:        n,
			SHA256:      hex.EncodeToString(h.Sum(nil)),
			Annotations: map[string]string{
				"caption":     fmt.Sprintf("长拍摄序列第 %d 张（确定性生成）", i),
				"taken_at":    opts.CreatedAt,
				"operator":    "genlong",
				"实验条件":        fmt.Sprintf("seed=%d;frame=%05d;reproducible=1", opts.Seed, i),
				"device_note": "设备补齐批次，含未知说明字段",
			},
		})
		m.TotalBytes += n
	}
	mb, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return nil, err
	}
	if err := os.WriteFile(filepath.Join(opts.OutDir, "manifest.json"), append(mb, '\n'), 0o644); err != nil {
		return nil, err
	}
	return m, nil
}
