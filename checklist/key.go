package checklist

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// keySep separates the three key components in the order-preserving canonical
// key. It is a control character that user-supplied station/date strings may
// not contain.
const keySep = "\x1f"

// frameWidth zero-pads frame numbers so lexicographic order equals numeric
// order for every non-negative int64 frame number (max 19 digits).
const frameWidth = 20

// DateLayout is the canonical observing-date layout.
const DateLayout = "2006-01-02"

// FrameKey locates one image: station (observatory code), observing date and
// frame number within that station/date sequence.
type FrameKey struct {
	Station string `json:"station"`
	Date    string `json:"date"`
	Frame   int64  `json:"frame"`
}

// Validate checks the key is usable as a store key.
func (k FrameKey) Validate() error {
	if k.Station == "" {
		return errors.New("checklist: station is required")
	}
	if k.Date == "" {
		return errors.New("checklist: date is required")
	}
	if strings.ContainsAny(k.Station, "\x00\x1f\n\r\t") {
		return fmt.Errorf("checklist: invalid character in station %q", k.Station)
	}
	if strings.ContainsAny(k.Date, "\x00\x1f\n\r\t") {
		return fmt.Errorf("checklist: invalid character in date %q", k.Date)
	}
	if _, err := time.Parse(DateLayout, k.Date); err != nil {
		return fmt.Errorf("checklist: date %q must be YYYY-MM-DD: %w", k.Date, err)
	}
	if k.Frame < 0 {
		return fmt.Errorf("checklist: frame number must be >= 0, got %d", k.Frame)
	}
	return nil
}

// Canonical returns the order-preserving internal key. All engine ordering and
// the on-disk sorted segments use this string.
func (k FrameKey) Canonical() string {
	return k.Station + keySep + k.Date + keySep + padFrame(k.Frame)
}

func padFrame(f int64) string {
	s := strconv.FormatInt(f, 10)
	if len(s) >= frameWidth {
		return s
	}
	return strings.Repeat("0", frameWidth-len(s)) + s
}

// ParseCanonical parses a key produced by Canonical.
func ParseCanonical(s string) (FrameKey, error) {
	parts := strings.Split(s, keySep)
	if len(parts) != 3 {
		return FrameKey{}, fmt.Errorf("checklist: malformed canonical key %q", s)
	}
	f, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil {
		return FrameKey{}, fmt.Errorf("checklist: malformed frame in key %q: %w", s, err)
	}
	k := FrameKey{Station: parts[0], Date: parts[1], Frame: f}
	if err := k.Validate(); err != nil {
		return FrameKey{}, err
	}
	return k, nil
}

// KeyScope restricts a page to one station/date prefix.
type KeyScope struct {
	Station string `json:"station"`
	Date    string `json:"date"`
}

func (sc KeyScope) validate() error {
	return FrameKey{Station: sc.Station, Date: sc.Date, Frame: 0}.Validate()
}

// prefix is the inclusive lower bound of every key in the scope.
func (sc KeyScope) prefix() string {
	return sc.Station + keySep + sc.Date + keySep
}

// upper is the exclusive upper bound of every key in the scope. The separator
// is followed by ASCII digits in real keys, so 0xff sorts after every
// possible continuation.
func (sc KeyScope) upper() string {
	return sc.prefix() + "\xff"
}

func (sc KeyScope) matches(canonical string) bool {
	return strings.HasPrefix(canonical, sc.prefix())
}

// FrameRange is an inclusive contiguous range of frame numbers for one
// station/date.
type FrameRange struct {
	Station string `json:"station"`
	Date    string `json:"date"`
	From    int64  `json:"from"`
	To      int64  `json:"to"`
}

func (r FrameRange) validate() error {
	first := FrameKey{Station: r.Station, Date: r.Date, Frame: r.From}
	if err := first.Validate(); err != nil {
		return err
	}
	if r.To < r.From {
		return fmt.Errorf("checklist: range from=%d is after to=%d", r.From, r.To)
	}
	return nil
}

// keys expands the range into canonical keys in ascending order.
func (r FrameRange) keys() []FrameKey {
	n := r.To - r.From + 1
	out := make([]FrameKey, 0, n)
	for f := r.From; f <= r.To; f++ {
		out = append(out, FrameKey{Station: r.Station, Date: r.Date, Frame: f})
	}
	return out
}
