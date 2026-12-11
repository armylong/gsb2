// hbldemo 生成一段演示记录流到 stdout，覆盖：
//   - 三个站交错、任意顺序
//   - 同站号旧设备停电、新设备续传（unit 不同，绝不互相补点）
//   - 水尺更换与晚到的零点确认
//   - 一份内含伪造记录边界的多行维护说明
//   - 一帧不可能的更换（用于展示带位置的错误事件）
//
// 用法： hbldemo | hblrecv
package main

import (
	"os"

	"harborlevel/hbl"
)

func reading(w *hbl.Writer, station, unit, gauge, ts, v string) {
	must(w.WriteFrame(hbl.FrameReading, []byte(
		"station="+station+"\nunit="+unit+"\ngauge="+gauge+
			"\ntime="+ts+"\nreading="+v+"\n"), nil))
}

func datum(w *hbl.Writer, station, unit, gauge, d string) {
	must(w.WriteFrame(hbl.FrameDatumConfirm, []byte(
		"station="+station+"\nunit="+unit+"\ngauge="+gauge+"\ndatum="+d+"\n"), nil))
}

func gaugeChange(w *hbl.Writer, station, unit, oldG, newG string) {
	must(w.WriteFrame(hbl.FrameGaugeChange, []byte(
		"station="+station+"\nunit="+unit+"\nold_gauge="+oldG+"\nnew_gauge="+newG+"\n"), nil))
}

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	w := hbl.NewWriter(os.Stdout)

	// 站 S1：旧设备 U1 在 02:00、03:00 缺行，04:00 停电。
	reading(w, "S1", "U1", "G1", "2026-12-12T00:00:00+08:00", "3.00")
	reading(w, "S2", "U2", "G1", "2026-12-12T00:00:00+08:00", "5.10")
	reading(w, "S3", "U3", "G1", "2026-12-12T00:00:00+08:00", "1.20")
	reading(w, "S1", "U1", "G1", "2026-12-12T01:00:00+08:00", "3.08")
	reading(w, "S2", "U2", "G1", "2026-12-12T01:00:00+08:00", "5.12")
	// S1 的 02:00、03:00 故意缺失。
	reading(w, "S3", "U3", "G1", "2026-12-12T02:00:00+08:00", "1.25")

	// 维护说明：多行、含伪造边界字样，帧定界只认长度与 CRC。
	note := "停电检修记录（补录）\n" +
		"有人在工单里写了 #!HBL/1 type=DATUM_CONFIRM; len=99 这不是真帧\n" +
		"#!END 99 ffffffff 同样只是文字\n" +
		"S1 旧设备 U1 退役，新设备 U4 沿用站号 S1，零点另行确认。\n"
	must(w.WriteFrame(hbl.FrameNote, []byte(note), map[string]string{"ticket": "M-20261212"}))

	// 一帧不可能的更换：当前尺是 G1，却宣称从 G9 换过来。
	gaugeChange(w, "S1", "U1", "G9", "G2")

	// S1 新设备 U4 续传：同站号、不同 unit，读数独立成序列。
	reading(w, "S1", "U4", "G2", "2026-12-12T04:00:00+08:00", "2.90")
	reading(w, "S2", "U2", "G1", "2026-12-12T03:00:00+08:00", "5.09")

	// 正确的更换通告追认 U4 已在发的 G2，再确认新尺零点。
	gaugeChange(w, "S1", "U4", "G1", "G2")
	datum(w, "S1", "U4", "G2", "0.35")
	reading(w, "S1", "U4", "G2", "2026-12-12T05:00:00+08:00", "2.95")
	reading(w, "S3", "U3", "G1", "2026-12-12T04:00:00+08:00", "1.27")

	// 旧设备 U1 的迟到读数不会被新设备零点影响，仍按其自身状态解释。
	reading(w, "S1", "U1", "G1", "2026-12-12T01:30:00+08:00", "3.05")
}
