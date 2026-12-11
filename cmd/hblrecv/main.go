// hblrecv 从文件或标准输入流式接收水位记录帧，逐事件输出 JSON Lines。
//
// 用法：
//
//	hblrecv [–in 文件]            # 默认读 stdin
//	hblrecv -in stream.hbl
//
// 输出每行一个 JSON 对象。读数事件在零点确认前 level 为 null，只给可独立
// 核对的原读数；错误事件带字节范围，进程不因单帧错误退出。
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"time"

	"harborlevel/hbl"
)

type outLine struct {
	Kind        string `json:"kind"`
	From        int64  `json:"from"`
	To          int64  `json:"to"`
	Station     string `json:"station,omitempty"`
	Unit        string `json:"unit,omitempty"`
	Gauge       string `json:"gauge,omitempty"`
	Time        string `json:"time,omitempty"`
	UTCOffset   int    `json:"utc_offset_sec,omitempty"`
	Reading     string `json:"reading,omitempty"`
	Level       string `json:"level,omitempty"`
	LevelValid  bool   `json:"level_valid"`
	Provisional bool   `json:"provisional,omitempty"`
	OldGauge    string `json:"old_gauge,omitempty"`
	NewGauge    string `json:"new_gauge,omitempty"`
	Datum       string `json:"datum,omitempty"`
	NoteBytes   int    `json:"note_bytes,omitempty"`
	ErrorCode   string `json:"error_code,omitempty"`
	ErrorMsg    string `json:"error_msg,omitempty"`
}

func main() {
	in := flag.String("in", "", "输入文件（默认 stdin）")
	flag.Parse()

	var r io.Reader = os.Stdin
	if *in != "" {
		f, err := os.Open(*in)
		if err != nil {
			fmt.Fprintf(os.Stderr, "打开输入失败: %v\n", err)
			os.Exit(2)
		}
		defer f.Close()
		r = f
	}

	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)

	p := hbl.NewParser(r)
	var failures int
	for {
		ev, err := p.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "致命错误: %v\n", err)
			os.Exit(1)
		}
		line := toLine(ev)
		if ev.Kind == hbl.EventError {
			failures++
		}
		if err := enc.Encode(line); err != nil {
			fmt.Fprintf(os.Stderr, "输出失败: %v\n", err)
			os.Exit(1)
		}
	}
	if failures > 0 {
		// 有缺损帧但流已完整处理：以退出码 3 告知调用方，数据本身未丢。
		os.Exit(3)
	}
}

func toLine(ev *hbl.Event) outLine {
	l := outLine{
		Kind: ev.Kind.String(),
		From: ev.Range.From,
		To:   ev.Range.To,
	}
	switch ev.Kind {
	case hbl.EventError:
		l.Station, l.Unit, l.Gauge = ev.Station, ev.Unit, ev.Gauge
		if ev.Err != nil {
			l.ErrorCode, l.ErrorMsg = ev.Err.Code, ev.Err.Message
		}
	case hbl.EventReading:
		l.Station, l.Unit, l.Gauge = ev.Station, ev.Unit, ev.Gauge
		l.Time = ev.Time.Format(time.RFC3339)
		l.UTCOffset = ev.TimeOffset
		l.Reading = ev.Reading.Text
		l.LevelValid = ev.LevelValid
		l.Provisional = ev.Provisional
		if ev.LevelValid {
			l.Level = ev.Level.Text
		}
	case hbl.EventGaugeChange:
		l.Station, l.Unit = ev.Station, ev.Unit
		l.OldGauge, l.NewGauge = ev.OldGauge, ev.NewGauge
	case hbl.EventDatumConfirmed:
		l.Station, l.Unit, l.Gauge = ev.Station, ev.Unit, ev.Gauge
		l.Datum = ev.Datum.Text
	case hbl.EventNote:
		l.NoteBytes = len(ev.NoteText)
	}
	return l
}
