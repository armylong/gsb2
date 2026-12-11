package lamp

// EventKind identifies one callback.
type EventKind int

const (
	// EventItem is a complete record ready to be published. Its Record
	// carries the business values and byte positions.
	EventItem EventKind = iota + 1

	// EventError is a record (or a header row) rejected as inconsistent.
	EventError

	// EventPairData carries a piece of a record's remark text. Concatenating
	// every piece for one PairIdx, in order, yields the decoded remark.
	EventPairData

	// EventPairEnd closes a remark stream. It is emitted only when at least
	// one EventPairData was emitted for the pair, immediately before the
	// corresponding EventItem or EventError.
	EventPairEnd
)

func (k EventKind) String() string {
	switch k {
	case EventItem:
		return "item"
	case EventError:
		return "error"
	case EventPairData:
		return "remark"
	case EventPairEnd:
		return "remark_end"
	}
	return "unknown"
}

// Event is one callback from the reader.
//
// Batch, Source, Index, Line, RowStart and RowEnd are set on every event.
// Data is only valid for the duration of the Handler call; callers that keep
// it must copy it. Record and Err are freshly allocated per event and may be
// retained.
type Event struct {
	Kind   EventKind
	Batch  string
	Source string

	// Index is the 1-based ordinal of the record within its batch, counting
	// header and rejected rows. It is stable under any input split.
	Index int64

	// Line is the 1-based logical line the record starts on; a quoted remark
	// spanning lines advances it for later records.
	Line int

	// RowStart and RowEnd are byte offsets of the record in the batch's
	// original bytes. RowEnd excludes the terminating newline. For a record
	// cut off by end of stream RowEnd is the stream length.
	RowStart int64
	RowEnd   int64

	// Record is set for EventItem.
	Record *Record

	// Err is set for EventError.
	Err *ErrorInfo

	// PairIdx identifies the remark stream. PairStart and PairEnd are the
	// record's byte span, RemarkLen the total decoded remark bytes and Pieces
	// the number of data events; PairTruncated says the record never ended
	// properly.
	PairIdx       int64
	PairStart     int64
	PairEnd       int64
	RemarkLen     int64
	Pieces        int64
	PairTruncated bool

	// Data is set for EventPairData.
	Data []byte
}

// Item is a convenience view for callers that want the remark text in hand.
// Collect builds these; the streaming handler receives Event values instead.
type Item struct {
	Record
	Remark string `json:"remark"`
}

// Collected is the result of a call to Collect: items in delivery order,
// rejected records in delivery order, and every observation, including
// incomplete ones, for items that appeared in more than one source.
type Collected struct {
	Items    []Item
	Errors   []ErrorInfo
	Observed map[string][]Observation
}
