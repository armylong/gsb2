package hbl

import (
	"fmt"
)

// dispatch 对一帧通过 CRC 的记录做语义处理。语义错误同样返回错误事件，
// 且任何分支都不会删除既有状态——之前的有效读数与已确认零点始终保留。
func (p *Parser) dispatch(h FrameHeader, payload []byte, ev *Event) *Event {
	switch h.Type {
	case FrameNote:
		return p.dispatchNote(payload, ev)
	case FrameReading:
		return p.dispatchReading(payload, ev)
	case FrameGaugeChange:
		return p.dispatchGaugeChange(payload, ev)
	case FrameDatumConfirm:
		return p.dispatchDatum(payload, ev)
	default:
		return p.badRecord(ev, "未支持的记录类型 "+string(h.Type))
	}
}

func (p *Parser) dispatchNote(payload []byte, ev *Event) *Event {
	ev.Kind = EventNote
	// NOTE 的 payload 是自由文本：允许换行、允许出现任何看似记录边界
	// 的字样（#!HBL/1、#!END 等），帧定界只认长度与 CRC。
	if len(payload) <= int(p.noteRawCap) {
		ev.NoteText = payload
	}
	return ev
}

func (p *Parser) dispatchReading(payload []byte, ev *Event) *Event {
	kv, err := parseKV(payload)
	if err != nil {
		return p.badRecord(ev, err.Error())
	}
	station, unit, gauge, ierr := p.identity(kv, ev)
	if ierr != nil {
		return p.badRecord(ev, ierr.Error())
	}
	ev.Station, ev.Unit, ev.Gauge = station, unit, gauge

	t, off, err := parseLocalTime(kv["time"])
	if err != nil {
		return p.badRecord(ev, err.Error())
	}
	rd, err := parseDecimal(kv["reading"])
	if err != nil {
		return p.badRecord(ev, "reading 字段: "+err.Error())
	}
	if abs64(rd.Val) > maxAbsReading {
		return p.fieldError(ev, ErrCodeBadValue,
			fmt.Sprintf("读数 %s 超出物理保护界 ±%g", rd.Text, maxAbsReading))
	}

	u := p.getOrCreateUnit(unit, station)
	if u.station != station {
		// 同一物理设备单元宣称了不同站号：身份冲突，拒绝该读数。
		return p.fieldError(ev, ErrCodeStationConflict,
			fmt.Sprintf("单元 %s 已属于站 %s，不能再标记为站 %s",
				unit, u.station, station))
	}

	ep := u.findEpoch(gauge)
	if ep == nil {
		// 读数先于更换通告到达：建立"临时"水尺纪元。之后到达的
		// GAUGE_CHANGE 可以追认它，但在追认/确认零点前只输出原读数。
		if len(u.epochs) >= maxEpochsPerUnit {
			return p.fieldError(ev, ErrCodeDupEpoch,
				fmt.Sprintf("单元 %s 水尺纪元数超过 %d", unit, maxEpochsPerUnit))
		}
		ep = &epoch{gauge: gauge, provisional: true}
		u.epochs = append(u.epochs, ep)
	}

	ev.Kind = EventReading
	ev.Time, ev.TimeOffset, ev.Reading = t, off, rd
	ev.Provisional = ep.provisional
	if ep.confirmed {
		ev.LevelValid = true
		ev.Level = addDecimal(rd, ep.datum)
	}
	return ev
}

func (p *Parser) dispatchGaugeChange(payload []byte, ev *Event) *Event {
	kv, err := parseKV(payload)
	if err != nil {
		return p.badRecord(ev, err.Error())
	}
	station, unit, _, ierr := p.identity(kv, ev)
	if ierr != nil {
		return p.badRecord(ev, ierr.Error())
	}
	oldG, newG := kv["old_gauge"], kv["new_gauge"]
	if err := idToken("old_gauge", oldG); err != nil {
		return p.badRecord(ev, err.Error())
	}
	if err := idToken("new_gauge", newG); err != nil {
		return p.badRecord(ev, err.Error())
	}
	if oldG == newG {
		return p.fieldError(ev, ErrCodeGaugeMismatch,
			"old_gauge 与 new_gauge 相同，更换不成立")
	}

	u := p.getOrCreateUnit(unit, station)
	if u.station != station {
		return p.fieldError(ev, ErrCodeStationConflict,
			fmt.Sprintf("单元 %s 已属于站 %s，不能再标记为站 %s",
				unit, u.station, station))
	}

	existing := u.findEpoch(newG)
	if existing != nil {
		idx := indexOfEpoch(u.epochs, existing)
		// 只有当前（最后一个）纪元允许被更换通告追认；指向已退役纪元
		// 意味着水尺编号复用，零点归属将无法区分，拒绝。
		if idx != len(u.epochs)-1 {
			return p.fieldError(ev, ErrCodeDupEpoch,
				fmt.Sprintf("新尺 %s 是单元 %s 已退役的旧尺编号，不能复用", newG, unit))
		}
		// 追认当前纪元：旧尺必须与它的前一个纪元一致（若存在）。
		if idx > 0 && u.epochs[idx-1].gauge != oldG {
			return p.fieldError(ev, ErrCodeGaugeMismatch,
				fmt.Sprintf("通告旧尺 %s 与前任水尺 %s 不符",
					oldG, u.epochs[idx-1].gauge))
		}
		existing.provisional = false
		return p.changeEvent(ev, station, unit, oldG, newG)
	}

	// 新尺未知：常规更换。单元尚无纪元时，旧尺属于流开始前的历史，
	// 仍把它作为退役纪元记入链条（无零点、不会有读数挂上去），这样
	// 后续任何对该编号的复用都能被识别为 DUP_EPOCH。
	var current *epoch
	if n := len(u.epochs); n > 0 {
		current = u.epochs[n-1]
	}
	if current != nil && current.gauge != oldG {
		return p.fieldError(ev, ErrCodeGaugeMismatch,
			fmt.Sprintf("通告旧尺 %s 与当前水尺 %s 不符", oldG, current.gauge))
	}
	if len(u.epochs)+2 > maxEpochsPerUnit {
		return p.fieldError(ev, ErrCodeDupEpoch,
			fmt.Sprintf("单元 %s 水尺纪元数超过 %d", unit, maxEpochsPerUnit))
	}
	if current == nil {
		u.epochs = append(u.epochs, &epoch{gauge: oldG})
	}
	u.epochs = append(u.epochs, &epoch{gauge: newG})
	return p.changeEvent(ev, station, unit, oldG, newG)
}

func indexOfEpoch(epochs []*epoch, target *epoch) int {
	for i, e := range epochs {
		if e == target {
			return i
		}
	}
	return -1
}

func (p *Parser) dispatchDatum(payload []byte, ev *Event) *Event {
	kv, err := parseKV(payload)
	if err != nil {
		return p.badRecord(ev, err.Error())
	}
	station, unit, gauge, ierr := p.identity(kv, ev)
	if ierr != nil {
		return p.badRecord(ev, ierr.Error())
	}
	d, err := parseDecimal(kv["datum"])
	if err != nil {
		return p.badRecord(ev, "datum 字段: "+err.Error())
	}

	u := p.getOrCreateUnit(unit, station)
	if u.station != station {
		return p.fieldError(ev, ErrCodeStationConflict,
			fmt.Sprintf("单元 %s 已属于站 %s，不能再标记为站 %s",
				unit, u.station, station))
	}
	ep := u.findEpoch(gauge)
	if ep == nil {
		// 零点确认是权威维护事件：它本身就证明该水尺存在（停电恢复时
		// 常见顺序是先确认零点、遥测后恢复）。按水尺号建立独立的已确认
		// 纪元，不与任何其他尺共享状态。
		if len(u.epochs) >= maxEpochsPerUnit {
			return p.fieldError(ev, ErrCodeDupEpoch,
				fmt.Sprintf("单元 %s 水尺纪元数超过 %d", unit, maxEpochsPerUnit))
		}
		ep = &epoch{gauge: gauge}
		u.epochs = append(u.epochs, ep)
	}
	if ep.confirmed && ep.datum.Text != d.Text {
		// 已确认的零点不可被晚到记录悄悄改写。
		return p.fieldError(ev, ErrCodeDupEpoch,
			fmt.Sprintf("水尺 %s 零点已确认为 %s，与晚到值 %s 冲突，保留原值",
				gauge, ep.datum.Text, d.Text))
	}
	// 同值重复确认幂等：直接重写为相同值，仍产出确认事件供下游核对。
	ep.confirmed, ep.datum = true, d
	ev.Kind = EventDatumConfirmed
	ev.Station, ev.Unit, ev.Gauge = station, unit, gauge
	ev.Datum = d
	return ev
}

// identity 提取并校验 station/unit/gauge（gauge 对 GAUGE_CHANGE 可缺省，
// 该类型自己读 old/new_gauge）。
func (p *Parser) identity(kv map[string]string, ev *Event) (station, unit, gauge string, err error) {
	station, unit = kv["station"], kv["unit"]
	gauge = kv["gauge"]
	if e := idToken("station", station); e != nil {
		return "", "", "", e
	}
	if e := idToken("unit", unit); e != nil {
		return "", "", "", e
	}
	if ev.Type != FrameGaugeChange {
		if e := idToken("gauge", gauge); e != nil {
			return "", "", "", e
		}
	}
	return station, unit, gauge, nil
}

func (p *Parser) getOrCreateUnit(unit, station string) *unitState {
	u := p.units[unit]
	if u == nil {
		u = &unitState{station: station}
		p.units[unit] = u
	}
	return u
}

func (p *Parser) changeEvent(ev *Event, station, unit, oldG, newG string) *Event {
	ev.Kind = EventGaugeChange
	ev.Station, ev.Unit = station, unit
	ev.OldGauge, ev.NewGauge = oldG, newG
	return ev
}

func (p *Parser) badRecord(ev *Event, msg string) *Event {
	return p.fieldError(ev, ErrCodeBadRecord, msg)
}

func (p *Parser) fieldError(ev *Event, code, msg string) *Event {
	return p.errorEvent(code, msg, ev.Range, ev.Type, nil)
}

func abs64(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}
