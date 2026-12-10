package psq

import (
	"fmt"
	"io"
	"sort"
)

// Collection is a read-only view over a directory (or set) of PSQ files,
// typically one file per shoot.  Files that fail to open or contain damaged
// regions are recorded in the scan report; healthy files remain queryable in
// the same process.
type Collection struct {
	dir      string
	report   *ScanReport
	archives []*Archive
	byShoot  map[string][]*Archive
}

// OpenCollection scans dir for *.psq files and opens every file that produced
// a parseable header.  It never returns an error merely because a file is
// malformed; use Diagnostics() to inspect those cases.
func OpenCollection(dir string) (*Collection, error) {
	report, err := ScanDirectory(dir)
	if err != nil {
		return nil, err
	}
	c := &Collection{dir: dir, report: report, byShoot: make(map[string][]*Archive)}
	for _, fs := range report.Files {
		if fs.ScanError != "" {
			continue
		}
		a, err := OpenArchive(fs.Path)
		if err != nil {
			report.Diagnostics = append(report.Diagnostics, Diagnostic{
				Code: CodeInputUnreadable, Severity: SeverityError, File: fs.Path,
				Message: err.Error(),
			})
			continue
		}
		c.archives = append(c.archives, a)
		if h := a.Header(); h.ShootID != "" {
			c.byShoot[h.ShootID] = append(c.byShoot[h.ShootID], a)
		}
	}
	return c, nil
}

// Close closes all underlying archives.
func (c *Collection) Close() {
	for _, a := range c.archives {
		_ = a.Close()
	}
}

// Dir returns the collection directory.
func (c *Collection) Dir() string { return c.dir }

// Report returns the aggregate scan report with per-file diagnostics.
func (c *Collection) Report() *ScanReport { return c.report }

// Diagnostics returns every diagnostic across all scanned files.
func (c *Collection) Diagnostics() []Diagnostic { return c.report.Diagnostics }

// ShootIDs returns sorted shoot ids that have at least one open archive.
func (c *Collection) ShootIDs() []string {
	ids := make([]string, 0, len(c.byShoot))
	for id := range c.byShoot {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// Photo returns the committed record for shootID/seq across the collection.
func (c *Collection) Photo(shootID string, seq uint64) (*Record, *Archive, bool) {
	for _, a := range c.byShoot[shootID] {
		if r, ok := a.RecordBySeq(seq); ok {
			return r, a, true
		}
	}
	return nil, nil, false
}

// ExportPhoto streams one photo identified by shoot id and sequence to dst.
func (c *Collection) ExportPhoto(shootID string, seq uint64, dst io.Writer) error {
	r, a, ok := c.Photo(shootID, seq)
	if !ok {
		return fmt.Errorf("psq: photo shoot=%q seq=%d not found in collection %s", shootID, seq, c.dir)
	}
	return a.ExportTo(r, dst)
}
