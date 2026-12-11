package rigging

import "errors"

// Position identifies one rigging point claim: a point in a stage zone,
// booked for the half-open interval [Start, End). Two positions on the same
// zone+point conflict iff their intervals overlap; touching boundaries
// (End == Start) do not conflict.
type Position struct {
	Zone  string
	Point string
	Start int64
	End   int64
}

// Status is the outcome recorded on a receipt.
type Status uint8

const (
	StatusConfirmed Status = 1 // the request holds its points
	StatusRejected  Status = 2 // the request conflicted; nothing was booked
	StatusCancelled Status = 3 // was confirmed, later cancelled by id
)

func (s Status) String() string {
	switch s {
	case StatusConfirmed:
		return "confirmed"
	case StatusRejected:
		return "rejected"
	case StatusCancelled:
		return "cancelled"
	}
	return "unknown"
}

// Receipt is the durable answer to one request id. Once issued it never
// changes meaning: re-sending the same request id returns the same receipt.
// A later Cancel appends a new version of the receipt with StatusCancelled;
// the old version remains visible to older snapshots.
type Receipt struct {
	ReqID     string
	Seq       uint64 // commit sequence of this version; totally orders all receipts
	Status    Status
	Positions []Position
	Reason    string // rejection/conflict detail, if any
	CancelSeq uint64 // set on the cancelled version
}

// Booking is one live occupancy entry as seen by a snapshot.
type Booking struct {
	Zone  string
	Point string
	Start int64
	End   int64
	ReqID string
	Seq   uint64 // sequence at which the booking was confirmed
}

var (
	// ErrNotFound is returned by Cancel for a request id that was never seen.
	ErrNotFound = errors.New("rigging: unknown request id")
	// ErrNotConfirmed is returned by Cancel for a request that was rejected
	// (there is nothing to cancel). Cancelling an already-cancelled request
	// is not an error: it returns the existing cancelled receipt.
	ErrNotConfirmed = errors.New("rigging: request is not confirmed")
	// ErrClosed is returned for operations on a closed store.
	ErrClosed = errors.New("rigging: store is closed")
	// ErrInvalid is returned for malformed requests (empty id, no
	// positions, bad interval, self-overlapping positions).
	ErrInvalid = errors.New("rigging: invalid request")
)

func overlaps(aStart, aEnd, bStart, bEnd int64) bool {
	return aStart < bEnd && bStart < aEnd
}

func posKey(zone, point string) string {
	return zone + "\x00" + point
}
