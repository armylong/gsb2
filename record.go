package inslog

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
)

// 已知载荷的编解码错误。
var (
	// ErrTruncatedPayload 载荷长度不足以解码已知类型。
	ErrTruncatedPayload = errors.New("inslog: truncated payload")
	// ErrTrailingBytes 解码已知类型后仍有剩余字节。
	ErrTrailingBytes = errors.New("inslog: trailing bytes in payload")
)

// Sensor 是一条传感器读数（帧类型 TypeSensor）。
type Sensor struct {
	TimestampMs int64   // 采集时间，Unix 毫秒
	SensorID    string  // 传感器标识，原样往返
	Value       float64 // 读数
	Unit        string  // 计量单位，原样往返
}

// Event 是一条巡检事件（帧类型 TypeEvent）。
type Event struct {
	TimestampMs int64
	Code        uint32
	Message     string
}

// DeviceStatus 是一条设备状态（帧类型 TypeDeviceStatus）。
type DeviceStatus struct {
	TimestampMs int64
	DeviceID    string
	Online      bool
	BatteryPct  uint8
}

func putString(b []byte, s string) int {
	binary.BigEndian.PutUint32(b, uint32(len(s)))
	copy(b[4:], s)
	return 4 + len(s)
}

func getString(b []byte) (string, int, error) {
	if len(b) < 4 {
		return "", 0, ErrTruncatedPayload
	}
	n := int(binary.BigEndian.Uint32(b))
	if n > len(b)-4 {
		return "", 0, ErrTruncatedPayload
	}
	return string(b[4 : 4+n]), 4 + n, nil
}

// Marshal 实现已知类型的确定性编码。
func (s Sensor) Marshal() []byte {
	buf := make([]byte, 8+4+len(s.SensorID)+8+4+len(s.Unit))
	p := 0
	binary.BigEndian.PutUint64(buf[p:p+8], uint64(s.TimestampMs))
	p += 8
	p += putString(buf[p:], s.SensorID)
	binary.BigEndian.PutUint64(buf[p:p+8], math.Float64bits(s.Value))
	p += 8
	p += putString(buf[p:], s.Unit)
	return buf
}

// UnmarshalSensor 解码 TypeSensor 载荷。
func UnmarshalSensor(p []byte) (Sensor, error) {
	var s Sensor
	if len(p) < 8 {
		return s, ErrTruncatedPayload
	}
	s.TimestampMs = int64(binary.BigEndian.Uint64(p[:8]))
	p = p[8:]
	id, n, err := getString(p)
	if err != nil {
		return s, err
	}
	s.SensorID = id
	p = p[n:]
	if len(p) < 8 {
		return s, ErrTruncatedPayload
	}
	s.Value = math.Float64frombits(binary.BigEndian.Uint64(p[:8]))
	p = p[8:]
	unit, n, err := getString(p)
	if err != nil {
		return s, err
	}
	s.Unit = unit
	p = p[n:]
	if len(p) != 0 {
		return s, ErrTrailingBytes
	}
	return s, nil
}

// Marshal 实现已知类型的确定性编码。
func (e Event) Marshal() []byte {
	buf := make([]byte, 8+4+4+len(e.Message))
	p := 0
	binary.BigEndian.PutUint64(buf[p:p+8], uint64(e.TimestampMs))
	p += 8
	binary.BigEndian.PutUint32(buf[p:p+4], e.Code)
	p += 4
	p += putString(buf[p:], e.Message)
	return buf
}

// UnmarshalEvent 解码 TypeEvent 载荷。
func UnmarshalEvent(p []byte) (Event, error) {
	var e Event
	if len(p) < 12 {
		return e, ErrTruncatedPayload
	}
	e.TimestampMs = int64(binary.BigEndian.Uint64(p[:8]))
	e.Code = binary.BigEndian.Uint32(p[8:12])
	p = p[12:]
	msg, n, err := getString(p)
	if err != nil {
		return e, err
	}
	e.Message = msg
	p = p[n:]
	if len(p) != 0 {
		return e, ErrTrailingBytes
	}
	return e, nil
}

// Marshal 实现已知类型的确定性编码。
func (d DeviceStatus) Marshal() []byte {
	buf := make([]byte, 8+4+len(d.DeviceID)+1+1)
	p := 0
	binary.BigEndian.PutUint64(buf[p:p+8], uint64(d.TimestampMs))
	p += 8
	p += putString(buf[p:], d.DeviceID)
	flag := byte(0)
	if d.Online {
		flag = 1
	}
	buf[p] = flag
	p++
	buf[p] = d.BatteryPct
	return buf
}

// UnmarshalDeviceStatus 解码 TypeDeviceStatus 载荷。
func UnmarshalDeviceStatus(p []byte) (DeviceStatus, error) {
	var d DeviceStatus
	if len(p) < 8 {
		return d, ErrTruncatedPayload
	}
	d.TimestampMs = int64(binary.BigEndian.Uint64(p[:8]))
	p = p[8:]
	id, n, err := getString(p)
	if err != nil {
		return d, err
	}
	d.DeviceID = id
	p = p[n:]
	if len(p) != 2 {
		return d, fmt.Errorf("%w: device status: got %d tail bytes", ErrTruncatedPayload, len(p))
	}
	d.Online = p[0] != 0
	d.BatteryPct = p[1]
	return d, nil
}
