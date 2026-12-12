package coldstore

import (
	"crypto/sha256"
	"errors"
	"fmt"
)

// 操作类型。
type Op uint8

const (
	OpCheckIn Op = 1 // 称台称完一车：入库签收，记录重量与库位
	OpMove    Op = 2 // 仓内成组换库位：一组箱号的移出/移入，整体提交
	OpSettle  Op = 3 // 旧批次结账：箱号离库，库位历史仍保留，箱号可被新批次沿用
)

// 标志位（box 版本值、事件值、签收值共用低位语义，各自只取自己用到的位）。
const (
	flagAlive     = 1 << 0 // box 当前在库
	flagTombstone = 1 << 0 // 签收/事件已被留存回收，内容保留但不再参与计算
	flagCheckIn   = 1 << 1
	flagMove      = 1 << 2
	flagSettle    = 1 << 3
)

// 各 bucket 名。
var (
	bkMeta      = []byte("meta")      // kHeadSeq、kWatermark 等标量
	bkDedup     = []byte("dedup")     // 幂等键 -> Receipt
	bkEvents    = []byte("events")    // seq -> Event（提交日志）
	bkBoxCur    = []byte("boxcur")    // boxID -> 当前 BoxVersion
	bkBoxHist   = []byte("boxhist")   // boxID\0||seq -> BoxVersion
	bkLocWeight = []byte("locweight") // loc\0||seq -> 该库位截至 seq 的累计重量
	bkTotWeight = []byte("totweight") // seq -> 全库截至 seq 的总重量
	bkAnchors   = []byte("anchors")   // anchorName -> seq（要长期保留的时点）
)

// meta 标量键。
var (
	kHeadSeq   = []byte("head")  // 已提交的最大序列号（无提交时为 0）
	kWatermark = []byte("water") // 留存回收水位：seq<=watermark 的时点不再可查
	kGCPhase   = []byte("gcphase")
)

// 库级错误。调用方用 errors.Is 判断。
var (
	// ErrNotFound 箱号、签收或时点不存在。
	ErrNotFound = errors.New("coldstore: 记录不存在")
	// ErrInvalidRequest 请求字段不合法。
	ErrInvalidRequest = errors.New("coldstore: 非法请求")
	// ErrConflict 请求与库内当前状态冲突（如在库箱号重复入库、箱号不在指定库位）。
	ErrConflict = errors.New("coldstore: 状态冲突")
	// ErrFingerprintMismatch 同一幂等键重发但请求内容与首次不同。
	ErrFingerprintMismatch = errors.New("coldstore: 重发请求内容与首次签收不一致")
	// ErrSnapshotReclaimed 要查询的时点已被留存回收。
	ErrSnapshotReclaimed = errors.New("coldstore: 查询时点已被留存回收")
	// ErrAnchorExists 同名保留时点已存在。
	ErrAnchorExists = errors.New("coldstore: 保留时点已存在")
	// ErrLocked 库被其他进程以写方式占用，等待锁超时。
	ErrLocked = errors.New("coldstore: 数据库写锁被占用")
)

// MoveItem 是换库位组里的一个箱号：从 FromLocation 移到 ToLocation。
type MoveItem struct {
	BoxID        string
	FromLocation string
	ToLocation   string
}

// Request 是称台/仓内终端的一次请求。
//
// 幂等键 = (StationID, StationSeq)：StationID 是称台的唯一设备标识，
// StationNo 是可以重复的人读编号；两个称台允许使用同一个 StationNo。
// 同一台称台重发同一个 StationSeq 只生效一次。
type Request struct {
	StationID   string
	StationNo   string
	StationSeq  uint64
	Op          Op
	BoxID       string     // CheckIn 时使用
	Location    string     // CheckIn 目标库位
	WeightGrams int64      // CheckIn 重量（克），必须非负
	Items       []MoveItem // Move 的整组箱号；Settle 时只填 BoxID
	// TimeUnixNano 是业务发生时间（称台称重时刻），可选，为 0 时由库内补当前时间。
	TimeUnixNano int64
}

// Receipt 是回单：重发时原样读回的就是这份内容。
type Receipt struct {
	Reclaimed    bool   // 该签收的业务数据已被留存回收，回单仍可读回，但不会再算重量
	Seq          uint64 // 库内提交序列号（签收时点）
	StationID    string
	StationNo    string
	StationSeq   uint64
	Op           Op
	BoxID        string // CheckIn 的箱号
	Location     string // CheckIn 库位 / Move 无意义
	WeightGrams  int64
	Boxes        []string // Move/Settle 涉及的全部箱号
	TimeUnixNano int64
	Fingerprint  [32]byte
}

// Box 是某个箱号在某个时点的状态。
type Box struct {
	ID           string
	Alive        bool
	WeightGrams  int64
	Location     string
	SinceSeq     uint64 // 产生当前状态的提交序列号
	TimeUnixNano int64
}

// Event 是提交日志中的一笔（可用于审计与对账）。
type Event struct {
	Seq          uint64
	Op           Op
	Tombstoned   bool // 已被留存回收
	StationID    string
	StationNo    string
	StationSeq   uint64
	TimeUnixNano int64
	Items        []MoveItem // CheckIn: 单条 from="" to=库位; Settle: 单/多条 to=""
}

// Fingerprint 计算请求内容的规范指纹。
// 幂等键相同但指纹不同 => 调用方编号用错，直接拒绝而不是当作重发。
func (r *Request) Fingerprint() [32]byte {
	b := make([]byte, 0, 128)
	b = encStr(b, r.StationID)
	b = encStr(b, r.StationNo)
	b = encU64(b, r.StationSeq)
	b = append(b, byte(r.Op))
	b = encI64(b, r.TimeUnixNano)
	b = encStr(b, r.BoxID)
	b = encStr(b, r.Location)
	b = encU64(b, uint64(r.WeightGrams))
	b = encU64(b, uint64(len(r.Items)))
	for _, it := range r.Items {
		b = encStr(b, it.BoxID)
		b = encStr(b, it.FromLocation)
		b = encStr(b, it.ToLocation)
	}
	return sha256.Sum256(b)
}

// Validate 在进入写事务前做无状态校验；有状态校验（在库与否、库位归属）在事务内做。
func (r *Request) Validate() error {
	if err := validateID("称台ID", r.StationID); err != nil {
		return err
	}
	if len(r.StationNo) > 64 {
		return fmt.Errorf("%w: 称台编号长度超过 64", ErrInvalidRequest)
	}
	if r.StationSeq == 0 {
		return fmt.Errorf("%w: 称台流水号必须大于 0", ErrInvalidRequest)
	}
	switch r.Op {
	case OpCheckIn:
		if err := validateID("箱号", r.BoxID); err != nil {
			return err
		}
		if err := validateID("库位", r.Location); err != nil {
			return err
		}
		if r.WeightGrams < 0 {
			return fmt.Errorf("%w: 重量不能为负", ErrInvalidRequest)
		}
	case OpMove:
		if len(r.Items) == 0 {
			return fmt.Errorf("%w: 换库位至少包含一个箱号", ErrInvalidRequest)
		}
		seen := make(map[string]struct{}, len(r.Items))
		for _, it := range r.Items {
			if err := validateID("箱号", it.BoxID); err != nil {
				return err
			}
			if err := validateID("源库位", it.FromLocation); err != nil {
				return err
			}
			if err := validateID("目标库位", it.ToLocation); err != nil {
				return err
			}
			if _, dup := seen[it.BoxID]; dup {
				return fmt.Errorf("%w: 换库位组内箱号重复: %s", ErrInvalidRequest, it.BoxID)
			}
			seen[it.BoxID] = struct{}{}
		}
	case OpSettle:
		if len(r.Items) == 0 {
			return fmt.Errorf("%w: 结账至少包含一个箱号", ErrInvalidRequest)
		}
		seen := make(map[string]struct{}, len(r.Items))
		for _, it := range r.Items {
			if err := validateID("箱号", it.BoxID); err != nil {
				return err
			}
			if _, dup := seen[it.BoxID]; dup {
				return fmt.Errorf("%w: 结账组内箱号重复: %s", ErrInvalidRequest, it.BoxID)
			}
			seen[it.BoxID] = struct{}{}
		}
	default:
		return fmt.Errorf("%w: 未知操作类型 %d", ErrInvalidRequest, r.Op)
	}
	return nil
}

// ---- Receipt 二进制编解码 ----

func encodeReceipt(rc *Receipt) []byte {
	b := make([]byte, 0, 128)
	var flags byte
	if rc.Reclaimed {
		flags |= flagTombstone
	}
	b = append(b, flags)
	b = encU64(b, rc.Seq)
	b = encStr(b, rc.StationID)
	b = encStr(b, rc.StationNo)
	b = encU64(b, rc.StationSeq)
	b = append(b, byte(rc.Op))
	b = encStr(b, rc.BoxID)
	b = encStr(b, rc.Location)
	b = encU64(b, uint64(rc.WeightGrams))
	b = encI64(b, rc.TimeUnixNano)
	b = encU64(b, uint64(len(rc.Boxes)))
	for _, id := range rc.Boxes {
		b = encStr(b, id)
	}
	b = append(b, rc.Fingerprint[:]...)
	return b
}

func decodeReceipt(v []byte) (*Receipt, error) {
	// 最小长度：flag1+seq8+空串1+空串1+sseq8+op1+空串1+空串1+w8+ts8+n8+fp32 = 72
	if len(v) < 72 {
		return nil, errShortValue
	}
	rc := &Receipt{}
	p := 0
	rc.Reclaimed = v[p]&flagTombstone != 0
	p++
	rc.Seq = decU64(v[p:])
	p += 8
	var err error
	if rc.StationID, p, err = readStr(v, p); err != nil {
		return nil, err
	}
	if rc.StationNo, p, err = readStr(v, p); err != nil {
		return nil, err
	}
	rc.StationSeq = decU64(v[p:])
	p += 8
	rc.Op = Op(v[p])
	p++
	if rc.BoxID, p, err = readStr(v, p); err != nil {
		return nil, err
	}
	if rc.Location, p, err = readStr(v, p); err != nil {
		return nil, err
	}
	rc.WeightGrams = int64(decU64(v[p:]))
	p += 8
	rc.TimeUnixNano = decI64(v[p:])
	p += 8
	n := int(decU64(v[p:]))
	p += 8
	rc.Boxes = make([]string, 0, n)
	for i := 0; i < n; i++ {
		var s string
		if s, p, err = readStr(v, p); err != nil {
			return nil, err
		}
		rc.Boxes = append(rc.Boxes, s)
	}
	if len(v)-p < 32 {
		return nil, errShortValue
	}
	copy(rc.Fingerprint[:], v[p:p+32])
	return rc, nil
}

// ---- BoxVersion 编解码 ----

type boxVersion struct {
	seq      uint64
	alive    bool
	op       Op
	weight   int64
	location string
	ts       int64
}

func encodeBoxVersion(v *boxVersion) []byte {
	var flags byte
	if v.alive {
		flags |= flagAlive
	}
	switch v.op {
	case OpCheckIn:
		flags |= flagCheckIn
	case OpMove:
		flags |= flagMove
	case OpSettle:
		flags |= flagSettle
	}
	b := make([]byte, 0, 64)
	b = append(b, flags)
	b = encU64(b, v.seq)
	b = encU64(b, uint64(v.weight))
	b = encStr(b, v.location)
	b = encI64(b, v.ts)
	return b
}

func decodeBoxVersion(v []byte) (*boxVersion, error) {
	if len(v) < 1+8+8+1+8 {
		return nil, errShortValue
	}
	bv := &boxVersion{}
	flags := v[0]
	bv.alive = flags&flagAlive != 0
	switch {
	case flags&flagCheckIn != 0:
		bv.op = OpCheckIn
	case flags&flagMove != 0:
		bv.op = OpMove
	case flags&flagSettle != 0:
		bv.op = OpSettle
	}
	p := 1
	bv.seq = decU64(v[p:])
	p += 8
	bv.weight = int64(decU64(v[p:]))
	p += 8
	var err error
	if bv.location, p, err = readStr(v, p); err != nil {
		return nil, err
	}
	if len(v)-p < 8 {
		return nil, errShortValue
	}
	bv.ts = decI64(v[p:])
	return bv, nil
}

// ---- Event 编解码 ----

func encodeEvent(e *Event) []byte {
	b := make([]byte, 0, 128)
	var flags byte
	if e.Tombstoned {
		flags |= flagTombstone
	}
	b = append(b, flags)
	b = append(b, byte(e.Op))
	b = encU64(b, e.Seq)
	b = encStr(b, e.StationID)
	b = encStr(b, e.StationNo)
	b = encU64(b, e.StationSeq)
	b = encI64(b, e.TimeUnixNano)
	b = encU64(b, uint64(len(e.Items)))
	for _, it := range e.Items {
		b = encStr(b, it.BoxID)
		b = encStr(b, it.FromLocation)
		b = encStr(b, it.ToLocation)
	}
	return b
}

func decodeEvent(v []byte) (*Event, error) {
	if len(v) < 1+1+8+1+1+8+8+8 {
		return nil, errShortValue
	}
	e := &Event{}
	e.Tombstoned = v[0]&flagTombstone != 0
	p := 1
	e.Op = Op(v[p])
	p++
	e.Seq = decU64(v[p:])
	p += 8
	var err error
	if e.StationID, p, err = readStr(v, p); err != nil {
		return nil, err
	}
	if e.StationNo, p, err = readStr(v, p); err != nil {
		return nil, err
	}
	e.StationSeq = decU64(v[p:])
	p += 8
	e.TimeUnixNano = decI64(v[p:])
	p += 8
	n := int(decU64(v[p:]))
	p += 8
	e.Items = make([]MoveItem, 0, n)
	for i := 0; i < n; i++ {
		var it MoveItem
		if it.BoxID, p, err = readStr(v, p); err != nil {
			return nil, err
		}
		if it.FromLocation, p, err = readStr(v, p); err != nil {
			return nil, err
		}
		if it.ToLocation, p, err = readStr(v, p); err != nil {
			return nil, err
		}
		e.Items = append(e.Items, it)
	}
	return e, nil
}

// readStr 读取一个 NUL 结尾字符串字段，返回字符串与新的偏移。
func readStr(v []byte, p int) (string, int, error) {
	for i := p; i < len(v); i++ {
		if v[i] == 0 {
			return string(v[p:i]), i + 1, nil
		}
	}
	return "", 0, errShortValue
}
