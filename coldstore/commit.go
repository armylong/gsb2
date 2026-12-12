package coldstore

import (
	"time"

	bolt "go.etcd.io/bbolt"
)

// Apply 提交一笔签收请求。
//
// 语义：
//   - 幂等键 (StationID, StationSeq) 已存在 => 不重复生效，原样返回首次回单；
//     内容指纹不一致时返回 ErrFingerprintMismatch；
//   - 否则在单个 bbolt 写事务内完成全部索引更新，要么全生效要么全不生效，
//     因此“断在写完以后、回单之前”重开后重发只会读到同一笔，不会多算重量；
//   - 一组换库位/结账的所有箱号在同一事务、同一序列号下一起生效。
func (s *Store) Apply(r *Request) (*Receipt, error) {
	if err := r.Validate(); err != nil {
		return nil, err
	}
	fp := r.Fingerprint()

	// 快速路径：重发（幂等键已存在）走只读事务，不拿写锁、不 fsync。
	// 这是“断在写完未回单后重送”的主路径，必须又快又不增加写锁竞争。
	if rc, err := s.lookupReceipt(r.StationID, r.StationSeq, fp); err != nil {
		return nil, err
	} else if rc != nil {
		return rc, nil
	}

	var receipt *Receipt
	err := s.writeTx(func(tx *bolt.Tx) error {
		var err error
		// 事务内复查：快速路径与本事务之间可能有并发/跨进程提交插入了同一键。
		receipt, err = applyOneInTx(tx, r)
		return err
	})
	if err != nil {
		return nil, err
	}
	return receipt, nil
}

// lookupReceipt 在只读事务里按幂等键取回单。
// 返回 (nil, nil) 表示该键尚不存在，调用方需要走写事务；
// 指纹不一致直接返回 ErrFingerprintMismatch。
func (s *Store) lookupReceipt(stationID string, stationSeq uint64, fp [32]byte) (*Receipt, error) {
	var found *Receipt
	err := s.db.View(func(tx *bolt.Tx) error {
		v := tx.Bucket(bkDedup).Get(dedupKey(stationID, stationSeq))
		if v == nil {
			return nil
		}
		rc, err := decodeReceipt(v)
		if err != nil {
			return err
		}
		if rc.Fingerprint != fp {
			return ErrFingerprintMismatch
		}
		found = rc
		return nil
	})
	if err != nil {
		return nil, err
	}
	return found, nil
}

// ApplyBatch 在单个写事务（一次 fsync）内顺序提交多笔请求，用于批量导入/预填。
//
// 每笔仍各自走幂等检查、各自分配序列号并生成独立事件与回单，因此：
//   - 重发其中任意一笔仍然只生效一次、读回原回单；
//   - 整批要么全部提交、要么一笔都不提交（事务原子性）；
//   - 大幅降低大批量写入的 fsync 次数。
//
// 返回与 reqs 等长的回单切片；任一笔校验或状态冲突即整批失败、零写入。
func (s *Store) ApplyBatch(reqs []*Request) ([]*Receipt, error) {
	if len(reqs) == 0 {
		return nil, errf(ErrInvalidRequest, "空批次")
	}
	for _, r := range reqs {
		if err := r.Validate(); err != nil {
			return nil, err
		}
	}
	receipts := make([]*Receipt, len(reqs))
	err := s.writeTx(func(tx *bolt.Tx) error {
		for i, r := range reqs {
			rc, err := applyOneInTx(tx, r)
			if err != nil {
				return err
			}
			receipts[i] = rc
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return receipts, nil
}

// applyOneInTx 在一个已打开的写事务内处理单笔请求，返回其回单。
// 序列号取自并推进 meta.head，保证事务内多笔严格单调。
func applyOneInTx(tx *bolt.Tx, r *Request) (*Receipt, error) {
	fp := r.Fingerprint()
	ts := r.TimeUnixNano
	if ts == 0 {
		ts = time.Now().UnixNano()
	}

	// 1) 幂等检查：重发只读回原签收，不做任何写入。
	if v := tx.Bucket(bkDedup).Get(dedupKey(r.StationID, r.StationSeq)); v != nil {
		rc, err := decodeReceipt(v)
		if err != nil {
			return nil, err
		}
		if rc.Fingerprint != fp {
			return nil, ErrFingerprintMismatch
		}
		return rc, nil
	}

	// 2) 新请求：分配序列号并做有状态校验、更新全部索引。
	seq := headSeq(tx) + 1
	rc := &Receipt{
		Seq:          seq,
		StationID:    r.StationID,
		StationNo:    r.StationNo,
		StationSeq:   r.StationSeq,
		Op:           r.Op,
		TimeUnixNano: ts,
		Fingerprint:  fp,
	}
	ev := &Event{
		Seq:          seq,
		Op:           r.Op,
		StationID:    r.StationID,
		StationNo:    r.StationNo,
		StationSeq:   r.StationSeq,
		TimeUnixNano: ts,
	}

	switch r.Op {
	case OpCheckIn:
		if err := applyCheckIn(tx, r, seq, ts, rc, ev); err != nil {
			return nil, err
		}
	case OpMove:
		if err := applyMove(tx, r, seq, ts, rc, ev); err != nil {
			return nil, err
		}
	case OpSettle:
		if err := applySettle(tx, r, seq, ts, rc, ev); err != nil {
			return nil, err
		}
	}

	if err := tx.Bucket(bkEvents).Put(u64Key(seq), encodeEvent(ev)); err != nil {
		return nil, err
	}
	if err := tx.Bucket(bkDedup).Put(dedupKey(r.StationID, r.StationSeq), encodeReceipt(rc)); err != nil {
		return nil, err
	}
	if err := tx.Bucket(bkMeta).Put(kHeadSeq, u64Key(seq)); err != nil {
		return nil, err
	}
	return rc, nil
}

func applyCheckIn(tx *bolt.Tx, r *Request, seq uint64, ts int64, rc *Receipt, ev *Event) error {
	// 在库箱号不能重复入库；已结账离库的箱号由留存回收后可被新批次沿用。
	cur, err := currentBox(tx, r.BoxID)
	if err != nil {
		return err
	}
	if cur != nil && cur.alive {
		return errf(ErrConflict, "箱号 %s 已在库（库位 %s），不能重复入库", r.BoxID, cur.location)
	}
	bv := &boxVersion{
		seq:      seq,
		alive:    true,
		op:       OpCheckIn,
		weight:   r.WeightGrams,
		location: r.Location,
		ts:       ts,
	}
	if err := putBoxVersion(tx, bv, r.BoxID); err != nil {
		return err
	}
	if err := addLocWeight(tx, r.Location, seq, r.WeightGrams); err != nil {
		return err
	}
	if err := addTotalWeight(tx, seq, r.WeightGrams); err != nil {
		return err
	}
	rc.BoxID = r.BoxID
	rc.Location = r.Location
	rc.WeightGrams = r.WeightGrams
	rc.Boxes = []string{r.BoxID}
	ev.Items = []MoveItem{{BoxID: r.BoxID, ToLocation: r.Location}}
	return nil
}

func applyMove(tx *bolt.Tx, r *Request, seq uint64, ts int64, rc *Receipt, ev *Event) error {
	// 先做整组校验：任何一个箱号不在库或不在声明的源库位，整笔失败、零写入。
	type prepared struct {
		boxID  string
		weight int64
		from   string
		to     string
	}
	prep := make([]prepared, 0, len(r.Items))
	locDelta := map[string]int64{}
	for _, it := range r.Items {
		cur, err := currentBox(tx, it.BoxID)
		if err != nil {
			return err
		}
		if cur == nil || !cur.alive {
			return errf(ErrConflict, "箱号 %s 不在库，无法换库位", it.BoxID)
		}
		if cur.location != it.FromLocation {
			return errf(ErrConflict, "箱号 %s 当前在库位 %s，与声明的源库位 %s 不符",
				it.BoxID, cur.location, it.FromLocation)
		}
		prep = append(prep, prepared{it.BoxID, cur.weight, it.FromLocation, it.ToLocation})
		locDelta[it.FromLocation] -= cur.weight
		locDelta[it.ToLocation] += cur.weight
	}

	// 校验通过后整组生效。
	boxes := make([]string, 0, len(prep))
	for _, p := range prep {
		bv := &boxVersion{
			seq:      seq,
			alive:    true,
			op:       OpMove,
			weight:   p.weight,
			location: p.to,
			ts:       ts,
		}
		if err := putBoxVersion(tx, bv, p.boxID); err != nil {
			return err
		}
		boxes = append(boxes, p.boxID)
	}
	// 同一库位在本笔的净变化只写一条累计记录，保证一个 seq 对一个库位至多一条。
	for loc, delta := range locDelta {
		if delta == 0 {
			continue
		}
		if err := addLocWeight(tx, loc, seq, delta); err != nil {
			return err
		}
	}
	// 换库位不改变全库总重，因此不写 totweight（查询时沿用上一条即可）。
	rc.Boxes = boxes
	ev.Items = append(ev.Items, r.Items...)
	return nil
}

func applySettle(tx *bolt.Tx, r *Request, seq uint64, ts int64, rc *Receipt, ev *Event) error {
	type prepared struct {
		boxID  string
		weight int64
		loc    string
	}
	prep := make([]prepared, 0, len(r.Items))
	locDelta := map[string]int64{}
	for _, it := range r.Items {
		cur, err := currentBox(tx, it.BoxID)
		if err != nil {
			return err
		}
		if cur == nil || !cur.alive {
			return errf(ErrConflict, "箱号 %s 不在库，无法结账", it.BoxID)
		}
		prep = append(prep, prepared{it.BoxID, cur.weight, cur.location})
		locDelta[cur.location] -= cur.weight
	}

	boxes := make([]string, 0, len(prep))
	var total int64
	for _, p := range prep {
		bv := &boxVersion{
			seq:      seq,
			alive:    false,
			op:       OpSettle,
			weight:   p.weight,
			location: "",
			ts:       ts,
		}
		if err := putBoxVersion(tx, bv, p.boxID); err != nil {
			return err
		}
		boxes = append(boxes, p.boxID)
		total += p.weight
	}
	for loc, delta := range locDelta {
		if err := addLocWeight(tx, loc, seq, delta); err != nil {
			return err
		}
	}
	if err := addTotalWeight(tx, seq, -total); err != nil {
		return err
	}
	rc.Boxes = boxes
	rc.WeightGrams = total
	ev.Items = make([]MoveItem, 0, len(prep))
	for _, p := range prep {
		ev.Items = append(ev.Items, MoveItem{BoxID: p.boxID, FromLocation: p.loc})
	}
	return nil
}
