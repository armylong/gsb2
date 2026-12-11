package catalog

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
)

// Page header layout (16 bytes):
//
//	[0]     kind
//	[1]     level (0 for leaves)
//	[2:4]   reserved
//	[4:8]   nkeys
//	[8:12]  crc32c over the page with these four bytes treated as zero
//	[12:16] reserved
const pageHeaderSize = 16

type pageKind uint8

const (
	kindFree     pageKind = 0xff
	kindLeaf     pageKind = 1
	kindInternal pageKind = 2
)

var (
	// ErrCorruptPage is returned when a page or log record cannot be decoded.
	ErrCorruptPage = errors.New("engine: corrupt page")
	// ErrEntryTooLarge is returned when a record cannot fit into one page.
	ErrEntryTooLarge = errors.New("engine: record larger than a page")
)

// MaxKeySize is the largest key accepted by the tree.
const MaxKeySize = 1024

// MaxValueSize is the largest value accepted. Together with MaxKeySize it
// leaves comfortable room for entry framing inside one page.
const MaxValueSize = 4096

var crcTable = crc32.MakeTable(crc32.Castagnoli)

func pageChecksum(raw []byte) uint32 {
	h := crc32.New(crcTable)
	_, _ = h.Write(raw[0:8])
	_, _ = h.Write(raw[12:PageSize])
	return h.Sum32()
}

func sealPage(raw []byte) {
	binary.LittleEndian.PutUint32(raw[8:12], 0)
	binary.LittleEndian.PutUint32(raw[8:12], pageChecksum(raw))
}

type pageView struct {
	id    uint64
	kind  pageKind
	level uint8
	nkeys uint32
	raw   []byte
}

func parseView(id uint64, raw []byte) (pageView, error) {
	if len(raw) != PageSize {
		return pageView{}, fmt.Errorf("%w: page %d has length %d", ErrCorruptPage, id, len(raw))
	}
	v := pageView{
		id:    id,
		kind:  pageKind(raw[0]),
		level: raw[1],
		nkeys: binary.LittleEndian.Uint32(raw[4:8]),
		raw:   raw,
	}
	if got, want := binary.LittleEndian.Uint32(raw[8:12]), pageChecksum(raw); got != want {
		return pageView{}, fmt.Errorf("%w: page %d checksum mismatch", ErrCorruptPage, id)
	}
	switch v.kind {
	case kindLeaf, kindInternal, kindFree:
	default:
		return pageView{}, fmt.Errorf("%w: page %d has kind %d", ErrCorruptPage, id, raw[0])
	}
	if int(v.nkeys) > (PageSize-pageHeaderSize)/2 {
		return pageView{}, fmt.Errorf("%w: page %d claims %d keys", ErrCorruptPage, id, v.nkeys)
	}
	return v, nil
}

func slotOffset(raw []byte, nkeys uint32, i int) (int, error) {
	base := PageSize - int(nkeys)*2
	off := base + i*2
	if off < pageHeaderSize || off+2 > PageSize {
		return 0, fmt.Errorf("%w: slot %d out of range", ErrCorruptPage, i)
	}
	return int(binary.LittleEndian.Uint16(raw[off : off+2])), nil
}

type leafEntry struct {
	key []byte
	val []byte
}

// leafAt decodes the i-th leaf entry. Returned slices alias the page bytes and
// must be treated as read-only.
func (v pageView) leafAt(i int) (leafEntry, error) {
	off, err := slotOffset(v.raw, v.nkeys, i)
	if err != nil {
		return leafEntry{}, err
	}
	if off < pageHeaderSize || off+2 > PageSize {
		return leafEntry{}, fmt.Errorf("%w: leaf entry offset %d", ErrCorruptPage, off)
	}
	klen := int(binary.LittleEndian.Uint16(v.raw[off : off+2]))
	p := off + 2
	if klen == 0 || p+klen+4 > PageSize {
		return leafEntry{}, fmt.Errorf("%w: page %d leaf entry key length %d", ErrCorruptPage, v.id, klen)
	}
	key := v.raw[p : p+klen]
	p += klen
	vlen := int(binary.LittleEndian.Uint32(v.raw[p : p+4]))
	p += 4
	if p+vlen > PageSize {
		return leafEntry{}, fmt.Errorf("%w: page %d leaf entry value length %d (off=%d klen=%d)", ErrCorruptPage, v.id, vlen, off, klen)
	}
	var val []byte
	if vlen > 0 {
		val = v.raw[p : p+vlen]
	}
	return leafEntry{key: key, val: val}, nil
}

type internalEntry struct {
	minKey []byte
	child  uint64
}

func (v pageView) internalAt(i int) (internalEntry, error) {
	off, err := slotOffset(v.raw, v.nkeys, i)
	if err != nil {
		return internalEntry{}, err
	}
	if off < pageHeaderSize || off+2+8 > PageSize {
		return internalEntry{}, fmt.Errorf("%w: internal entry offset %d", ErrCorruptPage, off)
	}
	klen := int(binary.LittleEndian.Uint16(v.raw[off : off+2]))
	p := off + 2
	if klen == 0 || p+klen+8 > PageSize {
		return internalEntry{}, fmt.Errorf("%w: internal entry key length %d", ErrCorruptPage, klen)
	}
	return internalEntry{
		minKey: v.raw[p : p+klen],
		child:  binary.LittleEndian.Uint64(v.raw[p+klen : p+klen+8]),
	}, nil
}

// leafSearch returns the index of the first entry with key >= target and
// whether an exact hit was found.
func (v pageView) leafSearch(target []byte) (int, bool, error) {
	lo, hi := 0, int(v.nkeys)
	for lo < hi {
		mid := (lo + hi) / 2
		e, err := v.leafAt(mid)
		if err != nil {
			return 0, false, err
		}
		if bytes.Compare(e.key, target) < 0 {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if lo >= int(v.nkeys) {
		return lo, false, nil
	}
	e, err := v.leafAt(lo)
	if err != nil {
		return 0, false, err
	}
	return lo, bytes.Equal(e.key, target), nil
}

// internalChild returns the child slot responsible for target: the right-most
// entry whose minimum key is <= target, or slot 0 for smaller keys.
func (v pageView) internalChild(target []byte) (int, error) {
	if v.nkeys == 0 {
		return 0, fmt.Errorf("%w: internal page %d has no children", ErrCorruptPage, v.id)
	}
	lo, hi := 0, int(v.nkeys)
	for lo < hi {
		mid := (lo + hi) / 2
		e, err := v.internalAt(mid)
		if err != nil {
			return 0, err
		}
		if bytes.Compare(e.minKey, target) <= 0 {
			lo = mid + 1
		} else {
			hi = mid
		}
	}
	if lo == 0 {
		return 0, nil
	}
	return lo - 1, nil
}

func leafEntrySize(klen, vlen int) int { return 2 + klen + 4 + vlen }
func internalEntrySize(klen int) int   { return 2 + klen + 8 }
func pageCapacity() int                { return PageSize - pageHeaderSize }

// pageBuilder assembles one page. Entries are appended to the body and their
// offsets recorded in a trailing slot array.
type pageBuilder struct {
	kind  pageKind
	level uint8
	body  []byte
	slots []uint16
}

func newPageBuilder(kind pageKind, level uint8) *pageBuilder {
	return &pageBuilder{kind: kind, level: level}
}

func (b *pageBuilder) nkeys() int { return len(b.slots) }

func (b *pageBuilder) fits(entrySize int) bool {
	return len(b.body)+entrySize+(len(b.slots)+1)*2 <= pageCapacity()
}

func (b *pageBuilder) addLeaf(e leafEntry) error {
	size := leafEntrySize(len(e.key), len(e.val))
	if size+2 > pageCapacity() {
		return ErrEntryTooLarge
	}
	if !b.fits(size) {
		return fmt.Errorf("%w: leaf page overflow", ErrEntryTooLarge)
	}
	b.slots = append(b.slots, uint16(pageHeaderSize+len(b.body)))
	b.body = append(b.body, 0, 0)
	binary.LittleEndian.PutUint16(b.body[len(b.body)-2:], uint16(len(e.key)))
	b.body = append(b.body, e.key...)
	b.body = append(b.body, 0, 0, 0, 0)
	binary.LittleEndian.PutUint32(b.body[len(b.body)-4:], uint32(len(e.val)))
	b.body = append(b.body, e.val...)
	return nil
}

func (b *pageBuilder) addInternal(e internalEntry) error {
	size := internalEntrySize(len(e.minKey))
	if size+2 > pageCapacity() {
		return ErrEntryTooLarge
	}
	if !b.fits(size) {
		return fmt.Errorf("%w: internal page overflow", ErrEntryTooLarge)
	}
	b.slots = append(b.slots, uint16(pageHeaderSize+len(b.body)))
	b.body = append(b.body, 0, 0)
	binary.LittleEndian.PutUint16(b.body[len(b.body)-2:], uint16(len(e.minKey)))
	b.body = append(b.body, e.minKey...)
	b.body = append(b.body, make([]byte, 8)...)
	binary.LittleEndian.PutUint64(b.body[len(b.body)-8:], e.child)
	return nil
}

func (b *pageBuilder) emit() ([]byte, error) {
	out := make([]byte, PageSize)
	out[0] = byte(b.kind)
	out[1] = b.level
	binary.LittleEndian.PutUint32(out[4:8], uint32(len(b.slots)))
	copy(out[pageHeaderSize:], b.body)
	base := PageSize - len(b.slots)*2
	for i, off := range b.slots {
		binary.LittleEndian.PutUint16(out[base+i*2:], off)
	}
	sealPage(out)
	return out, nil
}

func encodeFreePage() []byte {
	out := make([]byte, PageSize)
	out[0] = byte(kindFree)
	sealPage(out)
	return out
}

func validateKey(key []byte) error {
	if len(key) == 0 || len(key) > MaxKeySize {
		return fmt.Errorf("%w: length %d", ErrBadKey, len(key))
	}
	return nil
}

func validateValue(val []byte) error {
	if len(val) > MaxValueSize {
		return fmt.Errorf("%w: value length %d", ErrEntryTooLarge, len(val))
	}
	return nil
}
