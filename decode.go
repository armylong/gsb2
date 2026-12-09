package auditlog

import (
	"encoding/binary"
	"math"
)

// decodeChunkPayload decodes a raw (already decompressed) payload into a
// Column.  Every length read from the payload is checked before use; a
// truncated or over-long payload is reported as ErrInvalidData.
func decodeChunkPayload(payload []byte, typ Type, rows int, flags byte, validCount int) (Column, error) {
	col := Column{Type: typ}
	if rows < 0 || rows > MaxRowGroupRows {
		return col, wrapf(ErrInvalidData, "chunk row count %d outside [0,%d]", rows, MaxRowGroupRows)
	}
	if validCount < 0 || validCount > rows {
		return col, wrapf(ErrNullCountMismatch, "valid count %d for %d rows", validCount, rows)
	}
	if flags&^byte(chunkFlagHasValid) != 0 {
		return col, wrapf(ErrInvalidData, "invalid chunk flags")
	}
	hasValid := flags&chunkFlagHasValid != 0

	var valid *Bitmap
	if hasValid {
		if validCount == rows {
			return col, wrapf(ErrInvalidData, "validity bitmap present but valid count equals row count")
		}
		nbytes := (rows + 7) / 8
		if len(payload) < nbytes {
			return col, wrapf(ErrTruncated, "validity bitmap needs %d bytes, payload has %d", nbytes, len(payload))
		}
		var err error
		valid, err = bitmapFromBytes(payload[:nbytes], rows)
		if err != nil {
			return col, err
		}
		if got := valid.CountValid(rows); got != validCount {
			return col, wrapf(ErrNullCountMismatch, "bitmap declares %d valid values, header says %d", got, validCount)
		}
		payload = payload[nbytes:]
	} else if validCount != rows {
		return col, wrapf(ErrNullCountMismatch, "no validity bitmap but %d of %d rows are valid", validCount, rows)
	}
	col.Valid = valid

	switch typ {
	case TypeInt64:
		vals := make([]int64, rows)
		prev := int64(0)
		for i := 0; i < rows; i++ {
			d, used, err := decodeUvarint(payload)
			if err != nil {
				return col, wrapf(ErrInvalidData, "int value %d: %v", i, err)
			}
			payload = payload[used:]
			if valid != nil && !valid.Get(i) {
				continue
			}
			prev += unzigzag(d)
			vals[i] = prev
		}
		if len(payload) != 0 {
			return col, wrapf(ErrInvalidData, "%d trailing bytes after int values", len(payload))
		}
		col.Int64s = vals
	case TypeFloat64:
		need := rows * 8
		if len(payload) != need {
			return col, wrapf(ErrInvalidData, "float payload is %d bytes, want %d", len(payload), need)
		}
		vals := make([]float64, rows)
		for i := 0; i < rows; i++ {
			vals[i] = math.Float64frombits(binary.LittleEndian.Uint64(payload[i*8:]))
		}
		col.Float64s = vals
	case TypeString:
		dictN, used, err := decodeUvarint(payload)
		if err != nil {
			return col, wrapf(ErrInvalidData, "string dictionary count: %v", err)
		}
		payload = payload[used:]
		// The writer only ever inserts a dictionary entry for a non-null
		// row, so a real dictionary can never hold more than rows entries.
		// Enforcing that keeps the allocation proportional to the row count;
		// every entry must also have at least its 1-byte length varint in the
		// payload.
		if dictN > uint64(rows) || dictN > uint64(len(payload)) {
			return col, wrapf(ErrInvalidIndex, "string dictionary count %d for %d rows/payload", dictN, rows)
		}
		dict := make([]string, dictN)
		for i := range dict {
			n, used, err := decodeUvarint(payload)
			if err != nil {
				return col, wrapf(ErrInvalidData, "string %d length: %v", i, err)
			}
			payload = payload[used:]
			if n > uint64(MaxValueBytes) {
				return col, wrapf(ErrTooLarge, "string %d declares %d bytes (limit %d)", i, n, MaxValueBytes)
			}
			if uint64(len(payload)) < n {
				return col, wrapf(ErrTruncated, "string %d extends past payload", i)
			}
			dict[i] = string(payload[:n])
			payload = payload[n:]
		}
		vals := make([]string, rows)
		for i := 0; i < rows; i++ {
			code, used, err := decodeUvarint(payload)
			if err != nil {
				return col, wrapf(ErrInvalidData, "string code %d: %v", i, err)
			}
			payload = payload[used:]
			if valid != nil && !valid.Get(i) {
				if code != 0 {
					return col, wrapf(ErrInvalidData, "null string row %d has code %d", i, code)
				}
				continue
			}
			if code == 0 || code > dictN {
				return col, wrapf(ErrInvalidIndex, "string code %d for row %d, dictionary has %d entries", code, i, dictN)
			}
			vals[i] = dict[code-1]
		}
		if len(payload) != 0 {
			return col, wrapf(ErrInvalidData, "%d trailing bytes after string values", len(payload))
		}
		col.Strings = vals
	case TypeBool:
		need := (rows + 7) / 8
		if len(payload) != need {
			return col, wrapf(ErrInvalidData, "bool payload is %d bytes, want %d", len(payload), need)
		}
		vals := make([]bool, rows)
		for i := 0; i < rows; i++ {
			vals[i] = payload[i/8]&(1<<(uint(i)%8)) != 0
		}
		col.Bools = vals
	default:
		return col, wrapf(ErrInvalidData, "unknown column type %d", uint8(typ))
	}
	return col, nil
}

func decodeUvarint(b []byte) (uint64, int, error) {
	v, n := binary.Uvarint(b)
	if n <= 0 {
		return 0, 0, ErrInvalidData
	}
	return v, n, nil
}
