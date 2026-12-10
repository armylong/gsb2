// Command genfixtures writes a small, deterministic adversarial fixture
// tree under testdata/cases: healthy shoots, a half (truncated) photo, a
// CRC-damaged record, unknown block/annotation fields, a bad-magic file, a
// resend and a healthy file that must still be scanned after the bad ones.
//
// Run from the repository root:
//
//	go run ./cmd/genfixtures --out testdata/cases
package main

import (
	"crypto/sha256"
	"encoding/binary"
	"flag"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"time"

	"photoseries/internal/psq"
)

var fixedTime = time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)

func main() {
	out := flag.String("out", "testdata/cases", "fixture output directory")
	flag.Parse()
	if err := run(*out); err != nil {
		fmt.Fprintf(os.Stderr, "genfixtures: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("fixtures written under %s\n", *out)
}

func run(dir string) error {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	// Regenerate deterministically: remove old generated *.psq only.
	old, _ := filepath.Glob(filepath.Join(dir, "*.psq"))
	for _, p := range old {
		_ = os.Remove(p)
	}

	if err := healthyShoot(filepath.Join(dir, "01-healthy-shootA.psq"), "SHOOT-A-001",
		[]seededPhoto{
			{Seq: 1, ID: "A-0001", CT: "image/png", Payload: patternPayload(1, 1234), Anno: map[string]string{"caption": "第一张正常照片"}},
			{Seq: 2, ID: "A-0002", CT: "image/jpeg", Payload: patternPayload(2, 1_500_000), Anno: map[string]string{
				"caption": "超过 1MiB 分块的照片", "实验说明": "对准刻度 3", "camera": "PSQ-CAM-01",
			}},
			{Seq: 3, ID: "A-0003", CT: "application/x-ps-photo", Payload: patternPayload(3, 777)},
		}); err != nil {
		return err
	}

	if err := halfPhotoFile(filepath.Join(dir, "02-half-photo.psq")); err != nil {
		return err
	}
	if err := crcDamagedFile(filepath.Join(dir, "03-bad-crc.psq")); err != nil {
		return err
	}
	if err := unknownFieldsFile(filepath.Join(dir, "04-unknown-fields.psq")); err != nil {
		return err
	}
	if err := badMagicFile(filepath.Join(dir, "05-bad-magic.psq")); err != nil {
		return err
	}
	if err := healthyShoot(filepath.Join(dir, "06-next-healthy.psq"), "SHOOT-NEXT-OK",
		[]seededPhoto{
			{Seq: 1, ID: "NEXT-0001", CT: "application/x-ps-photo", Payload: patternPayload(9, 512)},
			{Seq: 2, ID: "NEXT-0002", CT: "image/png", Payload: patternPayload(10, 4096), Anno: map[string]string{"caption": "坏文件之后的健康文件"}},
		}); err != nil {
		return err
	}
	if err := resendFile(filepath.Join(dir, "07-resend.psq")); err != nil {
		return err
	}
	return nil
}

type seededPhoto struct {
	Seq     uint64
	ID      string
	CT      string
	Payload []byte
	Anno    map[string]string
}

func healthyShoot(path, shoot string, photos []seededPhoto) error {
	st, err := psq.CreateStore(path, shoot, fixedTime, "genfixtures healthy shoot")
	if err != nil {
		return err
	}
	for _, p := range photos {
		kvs := make([]psq.KV, 0, len(p.Anno))
		keys := sortedKeys(p.Anno)
		for _, k := range keys {
			kvs = append(kvs, psq.KV{Key: k, Value: p.Anno[k]})
		}
		out, err := st.Add(psq.PhotoInput{Reader: bytesReader(p.Payload), Size: int64(len(p.Payload))},
			psq.AddOptions{Seq: p.Seq, PhotoID: p.ID, ContentType: p.CT, Annotations: kvs})
		if err != nil {
			st.Close()
			return err
		}
		if out.Status != "added" {
			return fmt.Errorf("fixture %s: expected add #%d, got %s", path, p.Seq, out.Status)
		}
	}
	return st.Close()
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	for i := 0; i < len(keys); i++ {
		for j := i + 1; j < len(keys); j++ {
			if keys[j] < keys[i] {
				keys[i], keys[j] = keys[j], keys[i]
			}
		}
	}
	return keys
}

// ---- hand crafted adversarial files ---------------------------------------

func preamble() []byte {
	b := make([]byte, psq.PreambleSize)
	copy(b[0:8], psq.Magic)
	binary.LittleEndian.PutUint16(b[8:10], psq.FormatVersion)
	return b
}

func tlvString(tag uint16, s string) []byte {
	v := []byte(s)
	b := make([]byte, 6+len(v))
	binary.LittleEndian.PutUint16(b[0:2], tag)
	binary.LittleEndian.PutUint32(b[2:6], uint32(len(v)))
	copy(b[6:], v)
	return b
}

func tlvU64(tag uint16, v uint64) []byte {
	b := make([]byte, 14)
	binary.LittleEndian.PutUint16(b[0:2], tag)
	binary.LittleEndian.PutUint32(b[2:6], 8)
	binary.LittleEndian.PutUint64(b[6:14], v)
	return b
}

func kvBlock(kvs map[string]string) []byte {
	var p []byte
	for _, k := range sortedKeys(kvs) {
		v := kvs[k]
		kb, vb := []byte(k), []byte(v)
		tmp := make([]byte, 2+len(kb)+4+len(vb))
		binary.LittleEndian.PutUint16(tmp[0:2], uint16(len(kb)))
		copy(tmp[2:2+len(kb)], kb)
		binary.LittleEndian.PutUint32(tmp[2+len(kb):2+len(kb)+4], uint32(len(vb)))
		copy(tmp[2+len(kb)+4:], vb)
		p = append(p, tmp...)
	}
	return p
}

func frame(typ uint16, payload []byte) []byte {
	b := make([]byte, 0, psq.BlockHeaderSize+len(payload)+4)
	hdr := make([]byte, psq.BlockHeaderSize)
	copy(hdr[0:4], psq.BlockMagic)
	binary.LittleEndian.PutUint16(hdr[4:6], typ)
	binary.LittleEndian.PutUint16(hdr[6:8], 0)
	binary.LittleEndian.PutUint32(hdr[8:12], uint32(len(payload)))
	crc := crc32.NewIEEE()
	crc.Write(hdr)
	crc.Write(payload)
	b = append(b, hdr...)
	b = append(b, payload...)
	var c [4]byte
	binary.LittleEndian.PutUint32(c[:], crc.Sum32())
	b = append(b, c[:]...)
	return b
}

func shootHeaderBlock(shoot string) []byte {
	p := append(tlvString(1, shoot), tlvU64(2, uint64(fixedTime.UnixNano()))...)
	return frame(psq.BlockShootHeader, p)
}

// recordBlocks builds a complete record's blocks (Begin, optional Annotations,
// one Data block with the whole payload, End).
func recordBlocks(seq uint64, id, ct string, payload []byte, annos map[string]string) []byte {
	var out []byte
	begin := append(tlvU64(1, seq), tlvString(2, id)...)
	if ct != "" {
		begin = append(begin, tlvString(3, ct)...)
	}
	out = append(out, frame(psq.BlockRecordBegin, begin)...)
	if len(annos) > 0 {
		out = append(out, frame(psq.BlockAnnotations, kvBlock(annos))...)
	}
	out = append(out, frame(psq.BlockData, payload)...)
	sum := sha256.Sum256(payload)
	end := tlvU64(1, int64Size(len(payload)))
	end = append(end, tlvField(2, sum[:])...)
	end = append(end, tlvU32(3, 1)...)
	out = append(out, frame(psq.BlockRecordEnd, end)...)
	return out
}

func tlvField(tag uint16, v []byte) []byte {
	b := make([]byte, 6+len(v))
	binary.LittleEndian.PutUint16(b[0:2], tag)
	binary.LittleEndian.PutUint32(b[2:6], uint32(len(v)))
	copy(b[6:], v)
	return b
}

func tlvU32(tag uint16, v uint32) []byte {
	b := make([]byte, 10)
	binary.LittleEndian.PutUint16(b[0:2], tag)
	binary.LittleEndian.PutUint32(b[2:6], 4)
	binary.LittleEndian.PutUint32(b[6:10], v)
	return b
}

func int64Size(n int) uint64 { return uint64(n) }

// 02: two complete records followed by a record whose data frame is cut half.
func halfPhotoFile(path string) error {
	var b []byte
	b = append(b, preamble()...)
	b = append(b, shootHeaderBlock("SHOOT-HALF")...)
	b = append(b, recordBlocks(1, "HALF-0001", "application/x-ps-photo", patternPayload(11, 64), map[string]string{"caption": "完整前两张之一"})...)
	b = append(b, recordBlocks(2, "HALF-0002", "application/x-ps-photo", patternPayload(12, 4096), nil)...)

	// Half of photo #3: valid Begin, then a Data header declaring 200000
	// payload bytes but only 12345 bytes are ever written; no CRC trailer.
	begin := append(tlvU64(1, 3), tlvString(2, "HALF-0003")...)
	begin = append(begin, tlvString(3, "application/x-ps-photo")...)
	b = append(b, frame(psq.BlockRecordBegin, begin)...)

	hdr := make([]byte, psq.BlockHeaderSize)
	copy(hdr[0:4], psq.BlockMagic)
	binary.LittleEndian.PutUint16(hdr[4:6], psq.BlockData)
	binary.LittleEndian.PutUint16(hdr[6:8], 0)
	binary.LittleEndian.PutUint32(hdr[8:12], 200_000)
	b = append(b, hdr...)
	b = append(b, patternPayload(13, 12_345)...)
	return os.WriteFile(path, b, 0o644)
}

// 03: healthy file with three records; flip one payload byte in record #2's
// data block so its CRC fails while records #1 and #3 stay recoverable.
func crcDamagedFile(path string) error {
	st, err := psq.CreateStore(path, "SHOOT-CRC", fixedTime, "")
	if err != nil {
		return err
	}
	var rec2Start int64
	for _, p := range []seededPhoto{
		{Seq: 1, ID: "CRC-0001", Payload: patternPayload(21, 300)},
		{Seq: 2, ID: "CRC-0002", Payload: patternPayload(22, 5000)},
		{Seq: 3, ID: "CRC-0003", Payload: patternPayload(23, 300)},
	} {
		out, err := st.Add(psq.PhotoInput{Reader: bytesReader(p.Payload)}, psq.AddOptions{
			Seq: p.Seq, PhotoID: p.ID, ContentType: "application/x-ps-photo",
		})
		if err != nil {
			st.Close()
			return err
		}
		if p.Seq == 2 {
			rec2Start = out.Record.StartOffset
		}
	}
	if err := st.Close(); err != nil {
		return err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	// Find the first BlockData marker at or after record #2's begin offset.
	idx := -1
	for off := rec2Start; off+psq.BlockHeaderSize <= int64(len(raw)); off++ {
		if string(raw[off:off+4]) == psq.BlockMagic &&
			binary.LittleEndian.Uint16(raw[off+4:off+6]) == psq.BlockData {
			idx = int(off)
			break
		}
	}
	if idx < 0 {
		return fmt.Errorf("could not locate record #2 data block in %s", path)
	}
	raw[idx+psq.BlockHeaderSize+5] ^= 0xFF
	return os.WriteFile(path, raw, 0o644)
}

// 04: unknown annotation keys plus an unknown (but CRC-valid) block type.
func unknownFieldsFile(path string) error {
	payload := patternPayload(31, 2048)
	var b []byte
	b = append(b, preamble()...)
	b = append(b, shootHeaderBlock("SHOOT-UNKNOWN")...)
	begin := append(tlvU64(1, 1), tlvString(2, "UNKNOWN-0001")...)
	begin = append(begin, tlvString(3, "application/x-ps-photo")...)
	b = append(b, frame(psq.BlockRecordBegin, begin)...)
	b = append(b, frame(psq.BlockAnnotations, kvBlock(map[string]string{
		"caption":      "带未知说明的照片",
		"x-future-tag": "forward-compatible-value",
		"实验条件":         "气压 1013hPa",
	}))...)
	// Unknown block type 0x7777 with a valid CRC: scanner must skip+report.
	b = append(b, frame(0x7777, []byte("future-block-payload"))...)
	b = append(b, frame(psq.BlockData, payload)...)
	sum := sha256.Sum256(payload)
	end := tlvU64(1, uint64(len(payload)))
	end = append(end, tlvField(2, sum[:])...)
	end = append(end, tlvU32(3, 1)...)
	b = append(b, frame(psq.BlockRecordEnd, end)...)
	return os.WriteFile(path, b, 0o644)
}

// 05: completely wrong magic.
func badMagicFile(path string) error {
	b := []byte("this is definitely not a PSQ photo sequence file!!")
	for i := 0; i < 64; i++ {
		b = append(b, byte(0x40+(i*37)%26))
	}
	return os.WriteFile(path, b, 0o644)
}

// 07: the same photo record bytes committed twice in one file (resend).
func resendFile(path string) error {
	payload := patternPayload(41, 1024)
	rec := recordBlocks(1, "RESEND-0001", "application/x-ps-photo", payload,
		map[string]string{"caption": "重发同一张"})
	var b []byte
	b = append(b, preamble()...)
	b = append(b, shootHeaderBlock("SHOOT-RESEND")...)
	b = append(b, rec...)
	b = append(b, rec...)
	return os.WriteFile(path, b, 0o644)
}

// patternPayload returns deterministic pseudo-random bytes of length n.
func patternPayload(seed int, n int) []byte {
	out := make([]byte, n)
	state := uint64(seed)*0x9E3779B97F4A7C15 + 0xBF58476D1CE4E5B9
	for i := 0; i < n; i += 8 {
		x := state
		x ^= x >> 12
		x ^= x << 25
		x ^= x >> 27
		state = x
		v := x * 0x2545F4914F6CDD1D
		for j := 0; j < 8 && i+j < n; j++ {
			out[i+j] = byte(v >> (8 * j))
		}
	}
	return out
}

// bytesReader is a tiny io.Reader over a byte slice (avoids importing bytes
// only for one call site in this generator).
type byteReader struct {
	b []byte
	i int
}

func bytesReader(b []byte) *byteReader { return &byteReader{b: b} }

func (r *byteReader) Read(p []byte) (int, error) {
	if r.i >= len(r.b) {
		return 0, io.EOF
	}
	n := copy(p, r.b[r.i:])
	r.i += n
	return n, nil
}
