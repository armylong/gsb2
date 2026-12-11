package catalog

import (
	"encoding/binary"
	"errors"
	"fmt"
	"strings"
)

// # Key space
//
// One ordered B-tree holds three record kinds, distinguished by a leading
// tag byte:
//
//	0x01 <code>                 record; value = batch id + payload
//	0x02 <batchID>              batch metadata
//	0x03 <batchID> 0x00 <code>  membership index (empty value)
//
// Records therefore sort by code, which is the order the search side pages
// through. Metadata and membership live in their own sub-ranges, so a record
// listing never steps into them.

const (
	tagRecord     = 0x01
	tagBatch      = 0x02
	tagMembership = 0x03
	sepByte       = 0x00
)

// Errors about a single code or batch.
var (
	ErrBadKey      = errors.New("catalog: invalid code")
	ErrBadBatch    = errors.New("catalog: invalid batch id")
	ErrCodeExists  = errors.New("catalog: code already exists")
	ErrBatchExists = errors.New("catalog: batch already exists")
	ErrBatchAbsent = errors.New("catalog: batch does not exist")
	ErrBadSwap     = errors.New("catalog: invalid swap")
)

const (
	maxBatchIDLen = 512
	maxBatchName  = 4096
	maxCodeLen    = MaxKeySize - 2
)

// Record is one catalog entry.
type Record struct {
	Code    string
	Batch   string
	Payload []byte
}

// Batch is batch metadata.
type Batch struct {
	ID         string
	Name       string
	Count      int
	CreatedSeq uint64
}

// NewRecord is a record supplied when creating a batch.
type NewRecord struct {
	Code    string
	Payload []byte
}

// CodePair names the code moved from batch A and the code moved from batch B.
// After the swap, InBatchA is owned by B and InBatchB by A.
type CodePair struct {
	InBatchA string
	InBatchB string
}

func recordKey(code string) []byte {
	k := make([]byte, 1+len(code))
	k[0] = tagRecord
	copy(k[1:], code)
	return k
}

func batchKey(id string) []byte {
	k := make([]byte, 1+len(id))
	k[0] = tagBatch
	copy(k[1:], id)
	return k
}

func membershipPrefix(id string) []byte {
	k := make([]byte, 0, 2+len(id))
	k = append(k, tagMembership)
	k = append(k, id...)
	k = append(k, sepByte)
	return k
}

func membershipKey(id, code string) []byte {
	return append(membershipPrefix(id), code...)
}

func recordPrefix() []byte { return []byte{tagRecord} }
func batchPrefix() []byte  { return []byte{tagBatch} }

func validateCode(code string) error {
	if code == "" || len(code) > maxCodeLen {
		return fmt.Errorf("%w: length %d", ErrBadKey, len(code))
	}
	if strings.IndexByte(code, sepByte) >= 0 {
		return fmt.Errorf("%w: contains a NUL byte", ErrBadKey)
	}
	return nil
}

func validateBatchID(id string) error {
	if id == "" || len(id) > maxBatchIDLen {
		return fmt.Errorf("%w: length %d", ErrBadBatch, len(id))
	}
	if strings.IndexByte(id, sepByte) >= 0 {
		return fmt.Errorf("%w: contains a NUL byte", ErrBadBatch)
	}
	return nil
}

func encodeRecordVal(batch string, payload []byte) []byte {
	v := make([]byte, 2, 2+len(batch)+len(payload))
	binary.LittleEndian.PutUint16(v[0:2], uint16(len(batch)))
	v = append(v, batch...)
	v = append(v, payload...)
	return v
}

func decodeRecordVal(code string, val []byte) (Record, error) {
	if len(val) < 2 {
		return Record{}, fmt.Errorf("%w: record %q has a short value", ErrCorruptPage, code)
	}
	n := int(binary.LittleEndian.Uint16(val[0:2]))
	if 2+n > len(val) {
		return Record{}, fmt.Errorf("%w: record %q has a corrupt batch length", ErrCorruptPage, code)
	}
	return Record{Code: code, Batch: string(val[2 : 2+n]), Payload: val[2+n:]}, nil
}

func encodeBatchVal(b Batch) []byte {
	v := make([]byte, 16, 16+len(b.Name))
	binary.LittleEndian.PutUint64(v[0:8], uint64(b.Count))
	binary.LittleEndian.PutUint64(v[8:16], b.CreatedSeq)
	return append(v, b.Name...)
}

func decodeBatchVal(id string, val []byte) (Batch, error) {
	if len(val) < 16 {
		return Batch{}, fmt.Errorf("%w: batch %q has a short value", ErrCorruptPage, id)
	}
	return Batch{
		ID:         id,
		Count:      int(binary.LittleEndian.Uint64(val[0:8])),
		CreatedSeq: binary.LittleEndian.Uint64(val[8:16]),
		Name:       string(val[16:]),
	}, nil
}

// prefixEnd returns the first key strictly greater than every key that starts
// with prefix, or nil when every such key is unbounded (all-0xff prefix).
func prefixEnd(prefix []byte) []byte {
	end := make([]byte, len(prefix))
	copy(end, prefix)
	for i := len(end) - 1; i >= 0; i-- {
		if end[i] != 0xff {
			end[i]++
			return end[:i+1]
		}
	}
	return nil
}

// keySuccessor returns the smallest key strictly greater than k.
func keySuccessor(k []byte) []byte {
	out := make([]byte, len(k)+1)
	copy(out, k)
	return out
}
