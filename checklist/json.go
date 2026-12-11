package checklist

import (
	"encoding/json"
	"strconv"
	"strings"
)

// JSON enum encoding keeps the line-console protocol human-readable while
// accepting both the symbolic names and the numeric wire values on decode
// (ledger records written by earlier builds, if any).

func (s Status) MarshalJSON() ([]byte, error) { return json.Marshal(s.String()) }

func (s *Status) UnmarshalJSON(b []byte) error {
	v := strings.Trim(string(b), `"`)
	switch strings.ToLower(v) {
	case "active", "":
		*s = StatusActive
		return nil
	case "void":
		*s = StatusVoid
		return nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return err
	}
	*s = Status(n)
	return nil
}

func (f FocusState) MarshalJSON() ([]byte, error) { return json.Marshal(f.String()) }

func (f *FocusState) UnmarshalJSON(b []byte) error {
	v := strings.Trim(string(b), `"`)
	switch strings.ToLower(v) {
	case "unknown", "":
		*f = FocusUnknown
		return nil
	case "sharp":
		*f = FocusSharp
		return nil
	case "corrected":
		*f = FocusCorrected
		return nil
	case "poor":
		*f = FocusPoor
		return nil
	}
	n, err := strconv.Atoi(v)
	if err != nil {
		return err
	}
	*f = FocusState(n)
	return nil
}

func (v VersionState) MarshalJSON() ([]byte, error) { return json.Marshal(v.String()) }

// UnmarshalJSON for VersionState is provided for completeness; ledger version
// events store the numeric state in a dedicated integer field.
func (v *VersionState) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(b), `"`)
	switch strings.ToLower(s) {
	case "active":
		*v = VersionActive
		return nil
	case "closed":
		*v = VersionClosed
		return nil
	case "invalid":
		*v = VersionInvalid
		return nil
	}
	n, err := strconv.Atoi(s)
	if err != nil {
		return err
	}
	*v = VersionState(n)
	return nil
}
