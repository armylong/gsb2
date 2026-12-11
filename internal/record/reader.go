package record

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"

	"pumprisk/internal/model"
)

// BatchReader 流式读取批量记录，支持两种输入：
//   - JSONL/NDJSON：每行一条记录（推荐，规模数据使用此格式）；
//   - 单个 JSON 数组：[ {record...}, ... ]，用 json.Decoder 逐条解码，
//     不会一次性把整个数组读进内存。
//
// 构造时会跳过开头的空白并探测第一个非空白字节。
type BatchReader struct {
	r      *bufio.Reader
	dec    *json.Decoder
	array  bool
	closed bool
	closer io.Closer

	lineNo int
}

// OpenBatch 打开批量输入。path 为 "-" 时读标准输入。
func OpenBatch(path string) (*BatchReader, error) {
	if path == "-" {
		return OpenBatchReader(os.Stdin)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, fmt.Errorf("打开批量输入 %s: %w", path, err)
	}
	br, err := OpenBatchReader(f)
	if err != nil {
		_ = f.Close()
		return nil, err
	}
	br.closer = f
	return br, nil
}

// OpenBatchReader 从任意流构造批量读取器（测试与标准输入复用）。
func OpenBatchReader(r io.Reader) (*BatchReader, error) {
	br := bufio.NewReaderSize(r, 1<<20)

	first, err := peekFirstNonSpace(br)
	if err != nil {
		if err == io.EOF {
			// 空输入：返回一个立刻结束的读取器。
			return &BatchReader{r: br}, nil
		}
		return nil, err
	}

	if first == '[' {
		dec := json.NewDecoder(io.MultiReader(bytes.NewReader([]byte{first}), br))
		if _, err := dec.Token(); err != nil { // 消费开头的 '['
			return nil, fmt.Errorf("解析批量 JSON 数组开头: %w", err)
		}
		return &BatchReader{r: br, dec: dec, array: true}, nil
	}

	// JSONL：把已读出的首个字节拼回流前面。
	lineReader := bufio.NewReaderSize(io.MultiReader(bytes.NewReader([]byte{first}), br), 1<<20)
	return &BatchReader{r: lineReader}, nil
}

func peekFirstNonSpace(br *bufio.Reader) (byte, error) {
	for {
		c, err := br.ReadByte()
		if err != nil {
			return 0, err
		}
		switch c {
		case ' ', '\t', '\n', '\r':
			continue
		default:
			return c, nil
		}
	}
}

// Close 关闭底层文件（标准输入除外）。
func (b *BatchReader) Close() error {
	if b.closer != nil {
		return b.closer.Close()
	}
	return nil
}

// Next 返回下一条记录；全部读完返回 io.EOF。
func (b *BatchReader) Next() (*Record, error) {
	if b.array {
		return b.nextArray()
	}
	return b.nextLine()
}

func (b *BatchReader) nextArray() (*Record, error) {
	if !b.dec.More() {
		// 消费结尾的 ']'（若存在）。
		_, _ = b.dec.Token()
		return nil, io.EOF
	}
	r := &Record{}
	if err := b.dec.Decode(r); err != nil {
		return nil, fmt.Errorf("批量 JSON 数组第 %d 条记录解码失败: %w", b.lineNo+1, err)
	}
	b.lineNo++
	r.Normalize()
	if r.RecordID == "" {
		return nil, fmt.Errorf("批量数组第 %d 条记录缺少 record_id", b.lineNo)
	}
	return r, nil
}

func (b *BatchReader) nextLine() (*Record, error) {
	for {
		line, err := b.r.ReadBytes('\n')
		if len(bytes.TrimSpace(line)) == 0 {
			if err != nil {
				return nil, io.EOF
			}
			b.lineNo++
			continue
		}
		b.lineNo++
		if err != nil && err != io.EOF {
			return nil, fmt.Errorf("读取批量输入第 %d 行: %w", b.lineNo, err)
		}
		r := &Record{}
		if jerr := json.Unmarshal(line, r); jerr != nil {
			return nil, fmt.Errorf("批量输入第 %d 行不是合法记录 JSON: %w", b.lineNo, jerr)
		}
		r.Normalize()
		if r.RecordID == "" {
			return nil, fmt.Errorf("批量输入第 %d 行记录缺少 record_id", b.lineNo)
		}
		return r, nil
	}
}

// JSONLSink 把每条结果编码为一行 JSON，按 Write 调用顺序交付。
type JSONLSink struct {
	w   io.Writer
	enc *json.Encoder
}

func NewJSONLSink(w io.Writer) *JSONLSink {
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	return &JSONLSink{w: w, enc: enc}
}

func (s *JSONLSink) WriteResult(r *Result) error {
	if r.Risks == nil {
		r.Risks = []model.Risk{}
	}
	return s.enc.Encode(r)
}

func (s *JSONLSink) Close() error { return nil }

// JSONArraySink 把结果写成一个 JSON 数组，仍然逐条流式写入，
// 不需要在内存中缓存全部结果。
type JSONArraySink struct {
	w     io.Writer
	first bool
}

func NewJSONArraySink(w io.Writer) (*JSONArraySink, error) {
	if _, err := io.WriteString(w, "[\n"); err != nil {
		return nil, err
	}
	return &JSONArraySink{w: w, first: true}, nil
}

func (s *JSONArraySink) WriteResult(r *Result) error {
	if r.Risks == nil {
		r.Risks = []model.Risk{}
	}
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	if !s.first {
		if _, err := io.WriteString(s.w, ",\n"); err != nil {
			return err
		}
	}
	s.first = false
	_, err = s.w.Write(data)
	if err == nil {
		_, err = io.WriteString(s.w, "\n")
	}
	return err
}

func (s *JSONArraySink) Close() error {
	_, err := io.WriteString(s.w, "]\n")
	return err
}
