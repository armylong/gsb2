package archive

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// WAL frame: payloadLen(4) crc32(payload)(4) payload. A frame is durable only
// after its fsync completes, so a torn tail frame is an unconfirmed operation
// and is truncated on recovery. The WAL only carries small metadata commits
// (segment descriptors, retractions, merges); excerpt bodies live in immutable
// segment files which are fsynced before the commit record is written.
const walFrameLen = 8

type wal struct {
	dir  string
	id   int
	f    *os.File
	size int64
}

func walPath(dir string, id int) string {
	return filepath.Join(dir, "wal", fmt.Sprintf("%04d.wal", id))
}

func openWAL(dir string, id int, startOffset int64) (*wal, error) {
	if err := os.MkdirAll(filepath.Join(dir, "wal"), 0o755); err != nil {
		return nil, err
	}
	path := walPath(dir, id)
	var f *os.File
	var err error
	flags := os.O_CREATE | os.O_RDWR
	if startOffset > 0 {
		f, err = os.OpenFile(path, flags, 0o644)
	} else {
		f, err = os.OpenFile(path, flags|os.O_TRUNC, 0o644)
		startOffset = 0
	}
	if err != nil {
		return nil, err
	}
	if startOffset > 0 {
		st, err := f.Stat()
		if err != nil {
			f.Close()
			return nil, err
		}
		if st.Size() < startOffset {
			f.Close()
			return nil, fmt.Errorf("wal file shorter than checkpoint offset")
		}
		if st.Size() > startOffset {
			// A torn tail from an unconfirmed frame: cut it back.
			if err := truncateTo(f, startOffset); err != nil {
				f.Close()
				return nil, err
			}
		}
	}
	return &wal{dir: dir, id: id, f: f, size: startOffset}, nil
}

func truncateTo(f *os.File, off int64) error {
	if err := f.Truncate(off); err != nil {
		return err
	}
	if _, err := f.Seek(off, io.SeekStart); err != nil {
		return err
	}
	return f.Sync()
}

func (w *wal) append(payload []byte) error {
	var hdr [walFrameLen]byte
	binary.LittleEndian.PutUint32(hdr[0:], uint32(len(payload)))
	binary.LittleEndian.PutUint32(hdr[4:], crc32.ChecksumIEEE(payload))
	if _, err := w.f.WriteAt(hdr[:], w.size); err != nil {
		return err
	}
	if _, err := w.f.WriteAt(payload, w.size+walFrameLen); err != nil {
		return err
	}
	if err := w.f.Sync(); err != nil {
		return err
	}
	w.size += int64(len(payload)) + walFrameLen
	return nil
}

func (w *wal) close() error { return w.f.Close() }

// walFrame is one decoded durable commit.
type walFrame struct {
	Seq          uint64       `json:"seq"`
	Kind         string       `json:"kind"`
	BizID        string       `json:"biz_id,omitempty"`
	Digest       uint64       `json:"digest,omitempty"`
	Version      uint64       `json:"version,omitempty"`
	Count        int64        `json:"count,omitempty"`
	Hidden       int64        `json:"hidden,omitempty"`
	Requested    int          `json:"requested,omitempty"`
	Segment      *SegmentMeta `json:"segment,omitempty"`
	Sources      []int64      `json:"sources,omitempty"`
	Interviewees []int64      `json:"interviewees,omitempty"`
	Deltas       []segDelta   `json:"deltas,omitempty"`
	Cumulative   []int64      `json:"cumulative,omitempty"`
}

func encodeFramePayload(f *walFrame) ([]byte, error) { return json.Marshal(f) }

// listWALIDs returns the wal file ids present, ascending.
func listWALIDs(dir string) ([]int, error) {
	ents, err := os.ReadDir(filepath.Join(dir, "wal"))
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var ids []int
	for _, e := range ents {
		name := e.Name()
		if !strings.HasSuffix(name, ".wal") {
			continue
		}
		id, err := strconv.Atoi(strings.TrimSuffix(name, ".wal"))
		if err != nil {
			continue
		}
		ids = append(ids, id)
	}
	sort.Ints(ids)
	return ids, nil
}

// walScanner reads frames from a wal file beginning at start, invoking apply
// for each. It stops at the first torn/invalid frame, truncates the file to
// the last good offset, and reports how many frames were applied. Corruption
// of a rotated (older) file is reported as an error because those frames were
// already confirmed.
func walScanner(path string, start int64, sealed bool, apply func(f *walFrame) error) (int64, error) {
	f, err := os.OpenFile(path, os.O_RDWR, 0o644)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return 0, err
	}
	size := st.Size()
	if start > size {
		return 0, fmt.Errorf("wal start offset beyond file end")
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		return 0, err
	}
	br := bufio.NewReaderSize(f, 128<<10)
	pos := start
	good := start
	var hdr [walFrameLen]byte
	for {
		n, err := io.ReadFull(br, hdr[:])
		if err == io.EOF {
			break
		}
		if err == io.ErrUnexpectedEOF || n < walFrameLen {
			break // torn tail
		}
		if err != nil {
			return good, err
		}
		plen := int64(binary.LittleEndian.Uint32(hdr[0:]))
		if plen <= 0 || plen > 32<<20 || pos+walFrameLen+plen > size {
			if sealed {
				return good, fmt.Errorf("wal corruption at %d", pos)
			}
			break
		}
		payload := make([]byte, plen)
		if _, err := io.ReadFull(br, payload); err != nil {
			if sealed {
				return good, fmt.Errorf("wal corruption at %d: %v", pos, err)
			}
			break
		}
		if crc32.ChecksumIEEE(payload) != binary.LittleEndian.Uint32(hdr[4:]) {
			if sealed {
				return good, fmt.Errorf("wal crc mismatch at %d", pos)
			}
			break
		}
		var fr walFrame
		if err := json.Unmarshal(payload, &fr); err != nil {
			if sealed {
				return good, fmt.Errorf("wal record decode at %d: %v", pos, err)
			}
			break
		}
		if err := apply(&fr); err != nil {
			return good, err
		}
		pos += walFrameLen + plen
		good = pos
	}
	if good < size && !sealed {
		if err := truncateTo(f, good); err != nil {
			return good, err
		}
	}
	return good, nil
}
