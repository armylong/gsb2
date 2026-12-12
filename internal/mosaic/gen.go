package mosaic

import (
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
)

// ImageSpec describes one deterministically generated image.
type ImageSpec struct {
	Width   uint32
	Height  uint32
	Seed    uint32
	Patches int
}

// ParseSpecs parses a comma-separated spec list. Each spec is
// `WxH[:seed=N][:patches=K]`, e.g. `20000x2000:seed=1:patches=2000`.
func ParseSpecs(s string) ([]ImageSpec, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return nil, fmt.Errorf("空的规格列表")
	}
	parts := strings.Split(s, ",")
	specs := make([]ImageSpec, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		fields := strings.Split(part, ":")
		dim := strings.ToLower(fields[0])
		xs := strings.Split(dim, "x")
		if len(xs) != 2 {
			return nil, fmt.Errorf("尺寸格式应为 WxH: %q", fields[0])
		}
		w64, err := strconv.ParseUint(strings.TrimSpace(xs[0]), 10, 32)
		if err != nil {
			return nil, fmt.Errorf("宽度不是整数: %q", xs[0])
		}
		h64, err := strconv.ParseUint(strings.TrimSpace(xs[1]), 10, 32)
		if err != nil {
			return nil, fmt.Errorf("高度不是整数: %q", xs[1])
		}
		sp := ImageSpec{Width: uint32(w64), Height: uint32(h64), Seed: 1}
		for _, kv := range fields[1:] {
			if kv == "" {
				continue
			}
			pair := strings.SplitN(kv, "=", 2)
			if len(pair) != 2 {
				return nil, fmt.Errorf("规格选项应为 key=value: %q", kv)
			}
			key := strings.ToLower(strings.TrimSpace(pair[0]))
			val := strings.TrimSpace(pair[1])
			n, err := strconv.Atoi(val)
			if err != nil {
				return nil, fmt.Errorf("选项 %s 不是整数: %q", key, val)
			}
			switch key {
			case "seed":
				if n < 0 || n > 1<<31 {
					return nil, fmt.Errorf("seed 越界: %d", n)
				}
				sp.Seed = uint32(n)
			case "patches", "p":
				if n < 0 || n > MaxPatchRecords {
					return nil, fmt.Errorf("patches 越界: %d", n)
				}
				sp.Patches = n
			default:
				// Unknown options are ignored for forward compatibility.
			}
		}
		if sp.Width < 1 || sp.Width > MaxDimension || sp.Height < 1 || sp.Height > MaxDimension {
			return nil, fmt.Errorf("尺寸 %dx%d 超出允许上限", sp.Width, sp.Height)
		}
		specs = append(specs, sp)
	}
	if len(specs) == 0 {
		return nil, fmt.Errorf("没有可用的图像规格")
	}
	return specs, nil
}

// SyntheticCell is the deterministic base-grid formula for generated
// images. It produces a varied tile map with a regular transparent pattern
// (id 0).
func SyntheticCell(sp ImageSpec, x, y uint32) uint32 {
	if (int(x)+2*int(y)+int(sp.Seed)*3)%13 == 0 {
		return 0 // transparent cell
	}
	v := (uint32(x)*7 + uint32(y)*13 + sp.Seed*101) % 23
	return v + 1 // tile ids 1..23
}

// SyntheticPatches returns the deterministic recolor sequence. Every fifth
// record overwrites the same center cell with a cycling color, so the last
// valid write at that position is known exactly.
func SyntheticPatches(sp ImageSpec) []Patch {
	ps := make([]Patch, 0, sp.Patches)
	for k := 0; k < sp.Patches; k++ {
		x := (uint32(k)*37 + sp.Seed*17) % sp.Width
		y := (uint32(k)*53 + sp.Seed*29) % sp.Height
		color := 1 + uint32(k*13)%23
		if k%5 == 4 {
			x = sp.Width / 2
			y = sp.Height / 2
			color = 1 + uint32(k/5)%10
		}
		ps = append(ps, Patch{X: x, Y: y, Color: color})
	}
	return ps
}

// Generate writes a deterministic multi-image package to w using the
// streaming writer (one row scratch buffer, no whole-grid materialization).
func Generate(w io.Writer, specs []ImageSpec) error {
	pw, err := NewPackageWriter(w)
	if err != nil {
		return err
	}
	for _, sp := range specs {
		fw, err := pw.BeginFrame(FrameHeader{
			Width:        sp.Width,
			Height:       sp.Height,
			Encoding:     EncUVarint,
			PatchLayout:  PatchLayoutRecords,
			DeclaredRows: sp.Height,
		})
		if err != nil {
			return err
		}
		row := make([]uint32, sp.Width)
		for y := uint32(0); y < sp.Height; y++ {
			for x := uint32(0); x < sp.Width; x++ {
				row[x] = SyntheticCell(sp, x, y)
			}
			if err := fw.WriteRow(row); err != nil {
				return err
			}
		}
		for _, p := range SyntheticPatches(sp) {
			if err := fw.WritePatch(p); err != nil {
				return err
			}
		}
		if err := fw.EndFrame(); err != nil {
			return err
		}
	}
	return nil
}

// GenerateFile creates path with the given specs.
func GenerateFile(path string, specs []ImageSpec) error {
	f, err := os.Create(path)
	if err != nil {
		return pkgError(CodeIO, SegPackageHeader, -1, "无法创建输出文件", err)
	}
	if err := Generate(f, specs); err != nil {
		f.Close()
		os.Remove(path)
		return err
	}
	if err := f.Close(); err != nil {
		return pkgError(CodeIO, SegPackageHeader, -1, "关闭输出文件失败", err)
	}
	return nil
}
