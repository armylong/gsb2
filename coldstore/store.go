package coldstore

import (
	"errors"
	"fmt"
	"os"
	"time"

	bolt "go.etcd.io/bbolt"
)

// defaultLockTimeout 是跨进程写锁等待时间。两个长期打开的进程交错提交时，
// 后到者会阻塞等待而不是直接失败，超过这个时间才返回 ErrLocked。
const defaultLockTimeout = 15 * time.Second

// Store 是一个本地记录库实例。多个独立进程可以同时打开同一个库：
// 读写句柄由 bbolt 文件锁在进程间串行化，只读句柄可与写句柄并存（多读单写）。
type Store struct {
	db       *bolt.DB
	readOnly bool
}

// Open 打开（或创建）本地记录库。path 一般是一个 .db 文件路径。
func Open(path string) (*Store, error) {
	return open(path, false)
}

// OpenReadOnly 以只读方式打开一个已存在的库。只读句柄不持有排他锁，
// 可以和其他进程的写句柄同时存在，适合纯查询/对账进程；写操作会返回错误。
func OpenReadOnly(path string) (*Store, error) {
	return open(path, true)
}

func open(path string, readOnly bool) (*Store, error) {
	opts := &bolt.Options{
		Timeout:  defaultLockTimeout,
		ReadOnly: readOnly,
	}
	var roFile *os.File
	if readOnly {
		// 只读句柄不修改任何文件页。打开后释放 bbolt 加的共享文件锁，
		// 使多个只读查询进程能与一个写进程同时打开同一个库；写进程之间仍靠
		// 排他锁互斥保证全局单写。见 openfile_unix.go / openfile_other.go。
		opts.OpenFile = func(p string, flag int, mode os.FileMode) (*os.File, error) {
			f, err := os.OpenFile(p, flag, mode)
			if err != nil {
				return nil, err
			}
			roFile = f
			return f, nil
		}
	}
	db, err := bolt.Open(path, 0o600, opts)
	if err != nil {
		if errors.Is(err, bolt.ErrTimeout) {
			return nil, ErrLocked
		}
		return nil, err
	}
	if readOnly && roFile != nil {
		if err := releaseReadLock(roFile); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	s := &Store{db: db, readOnly: readOnly}
	if !readOnly {
		if err := s.init(); err != nil {
			_ = db.Close()
			return nil, err
		}
	}
	return s, nil
}

// Close 关闭库，释放文件锁与 mmap。
func (s *Store) Close() error { return s.db.Close() }

func (s *Store) init() error {
	return s.db.Update(func(tx *bolt.Tx) error {
		for _, name := range [][]byte{
			bkMeta, bkDedup, bkEvents, bkBoxCur, bkBoxHist, bkLocWeight, bkTotWeight, bkAnchors,
		} {
			if _, err := tx.CreateBucketIfNotExists(name); err != nil {
				return err
			}
		}
		return nil
	})
}

// writeTx 运行一个可读写事务，把锁超时翻译成库级错误。
func (s *Store) writeTx(fn func(*bolt.Tx) error) error {
	err := s.db.Update(fn)
	if errors.Is(err, bolt.ErrTimeout) {
		return ErrLocked
	}
	return err
}

func getMeta(tx *bolt.Tx, key []byte) []byte {
	v := tx.Bucket(bkMeta).Get(key)
	if v == nil {
		return nil
	}
	out := make([]byte, len(v))
	copy(out, v)
	return out
}

// metaValue 在独立只读事务中取一个 meta 标量（不存在返回 0,nil）。
func (s *Store) metaValue(key []byte) (uint64, error) {
	var v uint64
	err := s.db.View(func(tx *bolt.Tx) error {
		if raw := getMeta(tx, key); raw != nil {
			v = decU64(raw)
		}
		return nil
	})
	return v, err
}

func headSeq(tx *bolt.Tx) uint64 {
	if v := getMeta(tx, kHeadSeq); v != nil {
		return decU64(v)
	}
	return 0
}

func watermark(tx *bolt.Tx) uint64 {
	if v := getMeta(tx, kWatermark); v != nil {
		return decU64(v)
	}
	return 0
}

// dedupKey = stationID\0 || stationSeq。
func dedupKey(stationID string, stationSeq uint64) []byte {
	return encU64(encStr(nil, stationID), stationSeq)
}

// latestLocWeight 取某库位截至当前事务（含本事务未提交的写入）最近一次累计重量。
// 键序为 loc\0 || seq(BE)，定位到 loc\0 || maxUint64 再回退，即前缀末尾。
func latestLocWeight(c *bolt.Cursor, loc string) (seq uint64, grams int64, found bool) {
	prefix := prefixOf(loc)
	seek := encU64(append([]byte{}, prefix...), ^uint64(0))
	k, v := c.Seek(seek)
	if k == nil || !hasPrefix(k, prefix) {
		k, v = c.Prev()
	}
	if k == nil || !hasPrefix(k, prefix) {
		return 0, 0, false
	}
	_, seq = splitLocWKey(k)
	return seq, int64(decU64(v)), true
}

// latestTotalWeight 取全库最近一次总重量（totweight 键即 seq，最后一条即最新）。
func latestTotalWeight(c *bolt.Cursor) (grams int64, found bool) {
	k, v := c.Last()
	if k == nil {
		return 0, false
	}
	return int64(decU64(v)), true
}

// addLocWeight 在 seq 上为库位写入 delta 后的新累计值。
// 每次取基线都新建 cursor：调用方可能在一个事务里连续写多个库位，
// 复用 cursor 会因前序 Seek 漂移而取到错误的基线。
func addLocWeight(tx *bolt.Tx, loc string, seq uint64, delta int64) error {
	_, cur, found := latestLocWeight(tx.Bucket(bkLocWeight).Cursor(), loc)
	if !found {
		cur = 0
	}
	return tx.Bucket(bkLocWeight).Put(locWKey(loc, seq), u64Key(uint64(cur+delta)))
}

// addTotalWeight 在 seq 上写入全库 delta 后的新总重。
func addTotalWeight(tx *bolt.Tx, seq uint64, delta int64) error {
	cur, found := latestTotalWeight(tx.Bucket(bkTotWeight).Cursor())
	if !found {
		cur = 0
	}
	return tx.Bucket(bkTotWeight).Put(u64Key(seq), u64Key(uint64(cur+delta)))
}

func currentBox(tx *bolt.Tx, boxID string) (*boxVersion, error) {
	v := tx.Bucket(bkBoxCur).Get([]byte(boxID))
	if v == nil {
		return nil, nil
	}
	return decodeBoxVersion(v)
}

// putBoxVersion 同时维护当前索引与历史版本。settle 时 alive=false，
// 从当前索引删除（箱号随后可被新批次沿用），历史版本永久保留到留存回收。
func putBoxVersion(tx *bolt.Tx, bv *boxVersion, boxID string) error {
	enc := encodeBoxVersion(bv)
	if err := tx.Bucket(bkBoxHist).Put(boxVerKey(boxID, bv.seq), enc); err != nil {
		return err
	}
	if bv.alive {
		return tx.Bucket(bkBoxCur).Put([]byte(boxID), enc)
	}
	return tx.Bucket(bkBoxCur).Delete([]byte(boxID))
}

// boxAt 在指定快照序列号上解析箱号状态；从未存在或在该时点尚未入库返回 (nil, nil)。
//
// boxhist 键序为 boxID\0 || seq(BE)。取「前缀内、seq<=atSeq 的最后一个键」：
// 先 Seek 到 boxID\0 || atSeq，该位置即前缀内不超过 atSeq 的最大可能键；
// 若落到下一前缀（说明 atSeq 晚于该箱号最后版本），回退一次即前缀末尾；
// 若落到的键 seq 仍大于 atSeq（atSeq 早于首个版本），继续回退直至落入前缀。
func boxAt(tx *bolt.Tx, boxID string, atSeq uint64) (*boxVersion, error) {
	c := tx.Bucket(bkBoxHist).Cursor()
	prefix := prefixOf(boxID)
	k, v := c.Seek(encU64(append([]byte{}, prefix...), atSeq))
	if k == nil || !hasPrefix(k, prefix) {
		k, v = c.Prev()
	}
	for k != nil && hasPrefix(k, prefix) {
		if _, s := splitBoxVerKey(k); s <= atSeq {
			return decodeBoxVersion(v)
		}
		k, v = c.Prev()
	}
	return nil, nil
}

func hasPrefix(b, prefix []byte) bool {
	return len(b) >= len(prefix) && string(b[:len(prefix)]) == string(prefix)
}

// locWeightAt 读某库位在快照时点的累计重量（取 <= atSeq 的最后一条）。
func locWeightAt(tx *bolt.Tx, loc string, atSeq uint64) (int64, error) {
	c := tx.Bucket(bkLocWeight).Cursor()
	prefix := prefixOf(loc)
	k, v := c.Seek(encU64(append([]byte{}, prefix...), atSeq))
	if k == nil || !hasPrefix(k, prefix) {
		k, v = c.Prev()
	}
	for k != nil && hasPrefix(k, prefix) {
		if _, s := splitLocWKey(k); s <= atSeq {
			return int64(decU64(v)), nil
		}
		k, v = c.Prev()
	}
	return 0, nil
}

// totalWeightAt 读全库在快照时点的总重量。
func totalWeightAt(tx *bolt.Tx, atSeq uint64) (int64, error) {
	c := tx.Bucket(bkTotWeight).Cursor()
	k, v := c.Seek(u64Key(atSeq))
	if k == nil {
		k, v = c.Last()
		if k == nil {
			return 0, nil
		}
	}
	for k != nil && decU64(k) > atSeq {
		k, v = c.Prev()
	}
	if k == nil {
		return 0, nil
	}
	return int64(decU64(v)), nil
}

// errf 便于在事务内构造带包装的库级错误。
func errf(base error, format string, args ...any) error {
	return fmt.Errorf("%w: %s", base, fmt.Sprintf(format, args...))
}
