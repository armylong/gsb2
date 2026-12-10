package psq

import (
	"bytes"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// MemoryBudgetBytes is the hard ceiling from the task: previewing the middle
// three photos of a >3 GiB shoot must stay within 96 MiB resident memory.
const MemoryBudgetBytes = int64(96 << 20)

// TestLongShootPreviewMemoryBudget builds a logically >3 GiB sparse PSQ
// archive (200 records x 16 MiB; payload extents are file holes with correct
// CRC/hash metadata), builds the real cmd/psq binary and runs
// `preview --middle 3` in a fresh process.  The CLI self-reports its peak RSS
// via getrusage; the test asserts the 96 MiB budget and that exactly the
// middle three 16 MiB payloads were streamed out.
func TestLongShootPreviewMemoryBudget(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping long-shoot memory budget test in -short mode")
	}
	if _, err := exec.LookPath("go"); err != nil {
		t.Skip("go toolchain not available on PATH")
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skipf("RSS reporting not implemented for %s", runtime.GOOS)
	}

	root := repoRoot(t)
	bin := filepath.Join(t.TempDir(), "psq")
	build := exec.Command("go", "build", "-o", bin, "./cmd/psq")
	build.Dir = root
	var buildOut bytes.Buffer
	build.Stdout = &buildOut
	build.Stderr = &buildOut
	if err := build.Run(); err != nil {
		t.Fatalf("build cmd/psq: %v\n%s", err, buildOut.String())
	}

	work := t.TempDir()
	archive := filepath.Join(work, "long-sparse.psq")
	const nRec = 200
	const payloadSize = int64(16 << 20) // 16 MiB per photo -> 3200 MiB logical
	if err := buildSparseLongArchive(archive, nRec, payloadSize); err != nil {
		t.Fatalf("build sparse archive: %v", err)
	}
	fi, err := os.Stat(archive)
	if err != nil {
		t.Fatal(err)
	}
	if fi.Size() <= 3<<30 {
		t.Fatalf("archive logical size %d is not > 3 GiB", fi.Size())
	}
	t.Logf("sparse archive logical size = %.2f GiB (physical blocks are holes)",
		float64(fi.Size())/(1<<30))

	outDir := filepath.Join(work, "middle")
	cmd := exec.Command(bin, "preview", "--archive", archive, "--middle", "3", "--out", outDir, "--json")
	var runOut bytes.Buffer
	cmd.Stdout = &runOut
	cmd.Stderr = &runOut
	if err := cmd.Run(); err != nil {
		t.Fatalf("psq preview failed: %v\n%s", err, runOut.String())
	}

	var rep struct {
		PeakRSSBytes int64 `json:"peak_rss_bytes"`
		Preview      struct {
			MiddleCount int    `json:"middle_count"`
			StartIndex  int    `json:"start_index"`
			FirstSeq    uint64 `json:"first_seq"`
			LastSeq     uint64 `json:"last_seq"`
			TotalBytes  int64  `json:"total_bytes"`
			Files       []struct {
				Seq  uint64 `json:"seq"`
				File string `json:"file"`
				Size int64  `json:"size"`
			} `json:"files"`
		} `json:"preview"`
	}
	if err := json.Unmarshal(bytes.TrimSpace(runOut.Bytes()), &rep); err != nil {
		t.Fatalf("parse preview JSON: %v\noutput: %s", err, runOut.String())
	}
	t.Logf("middle preview: start=%d seqs=%d..%d files=%d total=%d; peak RSS = %.1f MiB / budget 96 MiB",
		rep.Preview.StartIndex, rep.Preview.FirstSeq, rep.Preview.LastSeq,
		len(rep.Preview.Files), rep.Preview.TotalBytes,
		float64(rep.PeakRSSBytes)/(1<<20))

	if rep.Preview.MiddleCount != 3 || len(rep.Preview.Files) != 3 {
		t.Fatalf("expected 3 preview files, got %+v", rep.Preview)
	}
	// Middle of 200 in sequence order: start index (200-3)/2 = 98 -> seqs 99,100,101.
	if rep.Preview.FirstSeq != 99 || rep.Preview.LastSeq != 101 {
		t.Fatalf("unexpected middle selection: %d..%d", rep.Preview.FirstSeq, rep.Preview.LastSeq)
	}
	if rep.Preview.TotalBytes != 3*payloadSize {
		t.Fatalf("preview total bytes %d != %d", rep.Preview.TotalBytes, 3*payloadSize)
	}
	for _, f := range rep.Preview.Files {
		info, err := os.Stat(filepath.Join(outDir, f.File))
		if err != nil {
			t.Fatal(err)
		}
		if info.Size() != payloadSize {
			t.Fatalf("preview file %s size %d != %d", f.File, info.Size(), payloadSize)
		}
	}
	if rep.PeakRSSBytes <= 0 {
		t.Fatal("CLI did not report peak RSS")
	}
	if rep.PeakRSSBytes > MemoryBudgetBytes {
		t.Fatalf("peak RSS %d bytes (%.1f MiB) exceeds 96 MiB budget",
			rep.PeakRSSBytes, float64(rep.PeakRSSBytes)/(1<<20))
	}
}

// repoRoot walks up from this test file to the module root (go.mod).
func repoRoot(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller failed")
	}
	dir := filepath.Dir(file)
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("go.mod not found from", file)
		}
		dir = parent
	}
}

// buildSparseLongArchive writes nRec records of payloadSize bytes each.  Each
// 1 MiB Data block's payload is a seek-hole (reads back as zero) while its
// CRC and the record SHA-256 are computed over the zero bytes, so the archive
// is logically >3 GiB but physically tiny.
func buildSparseLongArchive(path string, nRec int, payloadSize int64) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	defer f.Close()

	pre := make([]byte, PreambleSize)
	copy(pre[0:8], Magic)
	binary.LittleEndian.PutUint16(pre[8:10], FormatVersion)
	if _, err := f.Write(pre); err != nil {
		return err
	}
	hp := encodeTLVString(nil, TagShootID, "SPARSE-LONG-SHOOT")
	hp = encodeTLVUint64(hp, TagCreatedAtNano, 1_765_401_600_000_000_000)
	if err := writeBlock(f, BlockShootHeader, 0, hp); err != nil {
		return err
	}

	zeroChunk := make([]byte, MaxDataChunk)
	chunksPer := int(payloadSize / MaxDataChunk)
	if payloadSize%MaxDataChunk != 0 || chunksPer == 0 {
		return fmt.Errorf("payloadSize %d must be a positive multiple of %d", payloadSize, MaxDataChunk)
	}
	for i := 1; i <= nRec; i++ {
		begin := encodeTLVUint64(nil, TagSeq, uint64(i))
		begin = encodeTLVString(begin, TagPhotoID, fmt.Sprintf("sparse-%04d", i))
		begin = encodeTLVString(begin, TagContentType, "application/x-ps-photo")
		if err := writeBlock(f, BlockRecordBegin, 0, begin); err != nil {
			return err
		}
		h := sha256.New()
		for c := 0; c < chunksPer; c++ {
			hdr := make([]byte, BlockHeaderSize)
			copy(hdr[0:4], BlockMagic)
			binary.LittleEndian.PutUint16(hdr[4:6], BlockData)
			binary.LittleEndian.PutUint16(hdr[6:8], 0)
			binary.LittleEndian.PutUint32(hdr[8:12], MaxDataChunk)
			crc := crc32.NewIEEE()
			crc.Write(hdr)
			crc.Write(zeroChunk)
			if _, err := f.Write(hdr); err != nil {
				return err
			}
			// Leave the 1 MiB payload as a sparse hole.
			if _, err := f.Seek(MaxDataChunk, io.SeekCurrent); err != nil {
				return err
			}
			var crcBuf [CRCTrailerSize]byte
			binary.LittleEndian.PutUint32(crcBuf[:], crc.Sum32())
			if _, err := f.Write(crcBuf[:]); err != nil {
				return err
			}
			h.Write(zeroChunk)
		}
		end := encodeTLVUint64(nil, TagPayloadSize, uint64(payloadSize))
		end = encodeTLV(end, TagPayloadSHA256, h.Sum(nil))
		end = encodeTLVUint32(end, TagChunkCount, uint32(chunksPer))
		if err := writeBlock(f, BlockRecordEnd, 0, end); err != nil {
			return err
		}
	}
	return nil
}

// TestSparseArchiveActuallyScans guards the helper itself: the sparse fixture
// must scan as nRec complete records with matching hashes.
func TestSparseArchiveActuallyScans(t *testing.T) {
	if testing.Short() {
		t.Skip()
	}
	path := filepath.Join(t.TempDir(), "sparse.psq")
	const nRec = 5
	const size = int64(4 << 20)
	if err := buildSparseLongArchive(path, nRec, size); err != nil {
		t.Fatal(err)
	}
	res, err := ScanFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Records) != nRec {
		t.Fatalf("want %d records, got %d; diagnostics=%+v", nRec, len(res.Records), res.Diagnostics)
	}
	if res.HasErrors() {
		t.Fatalf("sparse archive should be healthy: %+v", res.ErrorDiagnostics())
	}
	for _, r := range res.Records {
		if r.Size != size {
			t.Fatalf("record %d size %d", r.Seq, r.Size)
		}
		if !strings.HasPrefix(r.SHA256, "") || len(r.SHA256) != 64 {
			t.Fatalf("bad hash %q", r.SHA256)
		}
	}
}
