package protocol

import (
	"errors"
	"sync"
)

// ErrQueueClosed is returned when enqueueing after the connection stopped.
var ErrQueueClosed = errors.New("protocol: frame queue closed")

// frameQueue is the bounded outbound queue between application code and the
// connection's writer goroutine.
//
// Frames are transmitted in strict FIFO order. That is a correctness
// requirement: a HEADERS frame and its CONTINUATION frames form one atomic
// header block, and RFC 7540 forbids any other frame between them. A priority
// lane that let control frames jump ahead would split such blocks.
//
// Control frames never block on data backpressure: the data and control lanes
// have independent capacity counters, and a batch is appended atomically.
type frameQueue struct {
	mu       sync.Mutex
	notFull  *sync.Cond
	notEmpty *sync.Cond
	entries  []queueEntry
	ctrl     int
	data     int
	ctrlCap  int
	dataCap  int
	closed   bool
	flowDue  bool // owed WINDOW_UPDATEs are ready to be drained by the writer
}

type queueEntry struct {
	frame   []byte
	control bool
}

func newFrameQueue(dataCap int) *frameQueue {
	if dataCap < 1 {
		dataCap = 1
	}
	q := &frameQueue{ctrlCap: 1024, dataCap: dataCap}
	q.notFull = sync.NewCond(&q.mu)
	q.notEmpty = sync.NewCond(&q.mu)
	return q
}

// enqueueControl appends one control frame without waiting for data capacity.
func (q *frameQueue) enqueueControl(f []byte) error {
	return q.enqueueBatch([][]byte{f}, true)
}

// enqueueData blocks until the data lane has room, then appends the frame.
func (q *frameQueue) enqueueData(f []byte) bool {
	return q.enqueueBatch([][]byte{f}, false) == nil
}

// enqueueBatch appends all frames under one lock acquisition, which is what
// keeps a HEADERS + CONTINUATION group contiguous even when other goroutines
// enqueue concurrently.
func (q *frameQueue) enqueueBatch(frames [][]byte, control bool) error {
	if len(frames) == 0 {
		return nil
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	for !q.closed && !control && q.data+len(frames) > q.dataCap {
		q.notFull.Wait()
	}
	if q.closed {
		return ErrQueueClosed
	}
	if control {
		if q.ctrl+len(frames) > q.ctrlCap {
			return errors.New("protocol: control queue exhausted")
		}
		q.ctrl += len(frames)
	} else {
		q.data += len(frames)
	}
	for _, f := range frames {
		q.entries = append(q.entries, queueEntry{frame: f, control: control})
	}
	q.notEmpty.Broadcast()
	return nil
}

// pop blocks for the next frame in FIFO order, returning false once the queue
// is closed and drained. It may return (nil, true) as a "flow-control due"
// signal: entries are empty but the writer owes WINDOW_UPDATE frames, which it
// must drain from the session before blocking again.
func (q *frameQueue) pop() ([]byte, bool) {
	q.mu.Lock()
	defer q.mu.Unlock()
	for len(q.entries) == 0 && !q.flowDue && !q.closed {
		q.notEmpty.Wait()
	}
	if len(q.entries) == 0 {
		if q.flowDue {
			q.flowDue = false
			return nil, true
		}
		return nil, false
	}
	e := q.entries[0]
	q.entries[0] = queueEntry{}
	q.entries = q.entries[1:]
	if e.control {
		q.ctrl--
	} else {
		q.data--
	}
	q.notFull.Broadcast()
	return e.frame, true
}

// flowPending reports whether owed WINDOW_UPDATE frames are waiting. The writer
// polls this on every turn so a steady data backlog cannot starve flow-control
// credit (which would desynchronise the windows and deadlock the peer).
func (q *frameQueue) flowPending() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	return q.flowDue
}

// markFlow asks the writer to emit owed WINDOW_UPDATE frames on its next turn.
func (q *frameQueue) markFlow() {
	q.mu.Lock()
	q.flowDue = true
	q.notEmpty.Broadcast()
	q.mu.Unlock()
}

func (q *frameQueue) close() {
	q.mu.Lock()
	if !q.closed {
		q.closed = true
		q.notFull.Broadcast()
		q.notEmpty.Broadcast()
	}
	q.mu.Unlock()
}

func (q *frameQueue) abort() {
	q.mu.Lock()
	q.closed = true
	q.entries = nil
	q.ctrl, q.data = 0, 0
	q.notFull.Broadcast()
	q.notEmpty.Broadcast()
	q.mu.Unlock()
}

func (q *frameQueue) depth() int {
	q.mu.Lock()
	defer q.mu.Unlock()
	return len(q.entries)
}
