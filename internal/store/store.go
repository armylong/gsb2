// Package store 在 wal 之上实现称量批次的领域存储:
// 批次生命周期、称量索引、封存事务、崩溃恢复与归属查询。
//
// 持久化与崩溃协议(封存是一个两阶段提交式序列):
//  1. 追加 seal.begin(意图, 含本次分配的版号)并 fsync;
//  2. 把不可变清单写到 versions/vN.json.tmp, fsync 文件;
//  3. 原子 rename 为 vN.json 并 fsync 目录(清单自此耐久存在);
//  4. 追加 seal.committed(含清单字节 SHA-256)并 fsync —— 这是提交点。
//
// 恢复时: 有 committed 的封存按清单文件摘要校验后发布(已确认封存可重读);
// 只有 begin / 孤儿清单的封存视为未确认: 孤儿清单移入 quarantine, 临时文件删除,
// 批次回到事件流所表达的可收集状态, 重试同一封存复用原版号。
package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"sync"
	"time"

	"weighbatch/internal/model"
	"weighbatch/internal/wal"
)

// WAL 事件类型。
const (
	EvBatchCreated     = "batch.created"
	EvReadingAdded     = "reading.added"
	EvReadingsImported = "readings.imported"
	EvReworkStarted    = "rework.started"
	EvSealBegin        = "seal.begin"
	EvSealCommitted    = "seal.committed"
)

var batchIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)

// versionFileRe 严格匹配 v0001.json 形式的已落盘清单, 排除 v0001.json.tmp 等临时文件。
var versionFileRe = regexp.MustCompile(`^v(\d+)\.json$`)

// ErrNotFound 表示批次/版号不存在。
var ErrNotFound = errors.New("store: not found")

// CrashHook 在持久化屏障处被调用; 测试与 crash-lab 命令用它模拟断电(os.Exit)。
type CrashHook func(point string)

// Options 打开存储的选项。
type Options struct {
	Dir       string
	CrashHook CrashHook
}

// RecoveryReport 记录一次打开时的恢复动作, 供 verify/CLI/测试留存证据。
type RecoveryReport struct {
	WALRecords           int           `json:"wal_records"`
	WALSize              int64         `json:"wal_size"`
	TornBytes            int64         `json:"torn_bytes"`
	TruncatedTornTail    bool          `json:"truncated_torn_tail"`
	QuarantinedManifests []string      `json:"quarantined_manifests"`
	RemovedTempFiles     []string      `json:"removed_temp_files"`
	PendingSeals         []PendingSeal `json:"pending_seals"`
	LoadedVersions       int           `json:"loaded_versions"`
}

// PendingSeal 是恢复后发现的未确认封存意图。
type PendingSeal struct {
	BatchID    string    `json:"batch_id"`
	Key        string    `json:"key"`
	Version    int       `json:"version"`
	Generation int       `json:"generation"`
	At         time.Time `json:"at"`
}

// sealCommit 是 seal.committed 事件的内存形态。
type sealCommit struct {
	BatchID        string    `json:"batch_id"`
	Key            string    `json:"key"`
	Version        int       `json:"version"`
	Generation     int       `json:"generation"`
	ManifestPath   string    `json:"manifest_path"`
	ManifestSHA256 string    `json:"manifest_sha256"`
	DetailSHA256   string    `json:"detail_sha256"`
	ItemCount      int       `json:"item_count"`
	ReadingCount   int       `json:"reading_count"`
	SealedAt       time.Time `json:"sealed_at"`
}

type batchCreatedEvent struct {
	Batch model.Batch `json:"batch"`
}

type readingAddedEvent struct {
	Reading model.Reading `json:"reading"`
}

type readingsImportedEvent struct {
	ImportID string          `json:"import_id"`
	Readings []model.Reading `json:"readings"`
}

type reworkStartedEvent struct {
	BatchID     string    `json:"batch_id"`
	CycleID     string    `json:"cycle_id"`
	FromVersion int       `json:"from_version"`
	Generation  int       `json:"generation"`
	Reason      string    `json:"reason"`
	At          time.Time `json:"at"`
}

type sealBeginEvent struct {
	BatchID    string    `json:"batch_id"`
	Key        string    `json:"key"`
	Version    int       `json:"version"`
	Generation int       `json:"generation"`
	At         time.Time `json:"at"`
}

// Store 是本地称量批次存储。所有公开方法并发安全。
type Store struct {
	dir     string
	walPath string
	w       *wal.WAL
	hook    CrashHook

	mu sync.RWMutex

	batches    map[string]*model.Batch
	batchOrder []string

	// readings 是按批次组织的追加有序索引(批次 -> 全部称量, Seq 升序)。
	// 它就是批次预览使用的索引: 批次定位 O(1), 取前 N 条 O(N)。
	readings map[string][]*model.Reading
	// heap 是全局追加堆, 仅用于无索引全表扫描基线对比。
	heap []*model.Reading

	readingIDs     map[string]struct{}
	nextReadingNum int64

	commits     map[string][]*sealCommit
	commitByKey map[string]map[string]*sealCommit
	versions    map[string]map[int]*model.Manifest
	pending     map[string]*sealBeginEvent

	Recovery RecoveryReport
}

// Open 打开(或创建)数据目录并执行崩溃恢复。
func Open(opts Options) (*Store, error) {
	if opts.Dir == "" {
		return nil, errors.New("store: Options.Dir is required")
	}
	if err := os.MkdirAll(filepath.Join(opts.Dir, "wal"), 0o755); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(opts.Dir, "batches"), 0o755); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(opts.Dir, "quarantine"), 0o755); err != nil {
		return nil, err
	}

	wp := filepath.Join(opts.Dir, "wal", "000001.log")
	scan, err := wal.Scan(wp)
	if err != nil {
		return nil, err
	}
	s := &Store{
		dir:         opts.Dir,
		walPath:     wp,
		hook:        opts.CrashHook,
		batches:     map[string]*model.Batch{},
		readings:    map[string][]*model.Reading{},
		readingIDs:  map[string]struct{}{},
		commits:     map[string][]*sealCommit{},
		commitByKey: map[string]map[string]*sealCommit{},
		versions:    map[string]map[int]*model.Manifest{},
		pending:     map[string]*sealBeginEvent{},
		Recovery: RecoveryReport{
			WALRecords: len(scan.Records),
			WALSize:    scan.Size,
			TornBytes:  scan.TornBytes,
		},
	}

	if scan.Corrupt != nil {
		return nil, fmt.Errorf("store: WAL 损坏, 拒绝自动恢复: %w", scan.Corrupt)
	}
	if scan.TornBytes > 0 {
		if err := wal.TruncateTo(wp, scan.GoodBytes); err != nil {
			return nil, fmt.Errorf("store: 截断撕裂 WAL 尾部失败: %w", err)
		}
		s.Recovery.TruncatedTornTail = true
	}

	w, err := wal.Open(wp)
	if err != nil {
		return nil, err
	}
	s.w = w

	for _, env := range scan.Records {
		if err := s.applyEvent(env); err != nil {
			_ = w.Close()
			return nil, fmt.Errorf("store: 重放事件 %s 失败: %w", env.Type, err)
		}
	}

	if err := s.reconcileManifests(); err != nil {
		_ = w.Close()
		return nil, err
	}
	s.removeStaleTempFiles()

	for _, p := range s.pending {
		s.Recovery.PendingSeals = append(s.Recovery.PendingSeals, PendingSeal{
			BatchID: p.BatchID, Key: p.Key, Version: p.Version, Generation: p.Generation, At: p.At,
		})
	}
	sort.Slice(s.Recovery.PendingSeals, func(i, j int) bool {
		if s.Recovery.PendingSeals[i].BatchID != s.Recovery.PendingSeals[j].BatchID {
			return s.Recovery.PendingSeals[i].BatchID < s.Recovery.PendingSeals[j].BatchID
		}
		return s.Recovery.PendingSeals[i].Version < s.Recovery.PendingSeals[j].Version
	})
	return s, nil
}

// Close 关闭 WAL。
func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.w != nil {
		return s.w.Close()
	}
	return nil
}

// Dir 返回数据目录。
func (s *Store) Dir() string { return s.dir }

// WALPath 返回 WAL 文件绝对路径(测试/崩溃脚本使用)。
func (s *Store) WALPath() string { return s.walPath }

func (s *Store) crash(point string) {
	if s.hook != nil {
		s.hook(point)
	}
}

// ValidBatchID 校验批次编号可安全用作目录名。
func ValidBatchID(id string) bool { return batchIDRe.MatchString(id) }

func (s *Store) applyEvent(env wal.Envelope) error {
	switch env.Type {
	case EvBatchCreated:
		var ev batchCreatedEvent
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return err
		}
		b := ev.Batch
		if _, exists := s.batches[b.ID]; !exists {
			s.batchOrder = append(s.batchOrder, b.ID)
		}
		cp := b
		s.batches[b.ID] = &cp

	case EvReadingAdded:
		var ev readingAddedEvent
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return err
		}
		s.indexReading(&ev.Reading)

	case EvReadingsImported:
		var ev readingsImportedEvent
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return err
		}
		for i := range ev.Readings {
			s.indexReading(&ev.Readings[i])
		}

	case EvReworkStarted:
		var ev reworkStartedEvent
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return err
		}
		b, ok := s.batches[ev.BatchID]
		if !ok {
			return fmt.Errorf("rework 事件引用未知批次 %q", ev.BatchID)
		}
		b.Generation = ev.Generation
		b.Status = model.StatusRework
		b.CycleID = ev.CycleID
		b.ReworkFromVer = ev.FromVersion
		b.ReworkReason = ev.Reason

	case EvSealBegin:
		var ev sealBeginEvent
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return err
		}
		e := ev
		s.pending[ev.BatchID] = &e

	case EvSealCommitted:
		var ev sealCommit
		if err := json.Unmarshal(env.Data, &ev); err != nil {
			return err
		}
		s.commits[ev.BatchID] = append(s.commits[ev.BatchID], &ev)
		if s.commitByKey[ev.BatchID] == nil {
			s.commitByKey[ev.BatchID] = map[string]*sealCommit{}
		}
		if ev.Key != "" {
			s.commitByKey[ev.BatchID][ev.Key] = &ev
		}
		delete(s.pending, ev.BatchID)
		if b, ok := s.batches[ev.BatchID]; ok {
			b.Status = model.StatusSealed
		}

	default:
		// 前向兼容: 未知事件类型不阻断恢复。
	}
	return nil
}

// indexReading 把一条已持久化的记录放入内存索引(重放与实时写入共用)。
func (s *Store) indexReading(r *model.Reading) {
	if r == nil {
		return
	}
	s.readings[r.BatchID] = append(s.readings[r.BatchID], r)
	s.heap = append(s.heap, r)
	s.readingIDs[r.ID] = struct{}{}
	if n := readingNumSuffix(r.ID); n > s.nextReadingNum {
		s.nextReadingNum = n
	}
}

func readingNumSuffix(id string) int64 {
	// 约定 ID 形如 R-000001; 解析尾部数字。
	i := len(id)
	for i > 0 && id[i-1] >= '0' && id[i-1] <= '9' {
		i--
	}
	if i == len(id) || i == 0 {
		return 0
	}
	var n int64
	for _, c := range id[i:] {
		n = n*10 + int64(c-'0')
	}
	return n
}

func (s *Store) newReadingIDLocked() string {
	s.nextReadingNum++
	return fmt.Sprintf("R-%06d", s.nextReadingNum)
}

// ManifestRelPath 返回清单在数据目录内的相对路径。
func ManifestRelPath(batchID string, version int) string {
	return filepath.ToSlash(filepath.Join("batches", batchID, "versions", fmt.Sprintf("v%04d.json", version)))
}

// ManifestPath 返回清单绝对路径。
func (s *Store) ManifestPath(batchID string, version int) string {
	return filepath.Join(s.dir, ManifestRelPath(batchID, version))
}

// reconcileManifests 对照 seal.committed 事件校验磁盘清单, 隔离孤儿清单。
func (s *Store) reconcileManifests() error {
	for batchID, commits := range s.commits {
		dir := filepath.Join(s.dir, "batches", batchID, "versions")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		s.versions[batchID] = map[int]*model.Manifest{}
		for _, c := range commits {
			path := filepath.Join(s.dir, filepath.FromSlash(c.ManifestPath))
			raw, err := os.ReadFile(path)
			if err != nil {
				return fmt.Errorf("已确认封存 %s@v%d 的清单缺失: %w", batchID, c.Version, err)
			}
			if got := model.SHA256Hex(raw); got != c.ManifestSHA256 {
				return fmt.Errorf("清单 %s@v%d 摘要不符(文件 %s != WAL 提交 %s), 拒绝恢复",
					batchID, c.Version, got, c.ManifestSHA256)
			}
			var m model.Manifest
			if err := json.Unmarshal(raw, &m); err != nil {
				return fmt.Errorf("清单 %s@v%d JSON 损坏: %w", batchID, c.Version, err)
			}
			if m.Header.BatchID != batchID || m.Header.Version != c.Version {
				return fmt.Errorf("清单 %s@v%d 头部版号不一致", batchID, c.Version)
			}
			if m.Summary.BatchID != batchID || m.Summary.Version != c.Version {
				return fmt.Errorf("清单 %s@v%d 汇总版号不一致", batchID, c.Version)
			}
			detailsBytes, _ := json.Marshal(m.Details)
			if model.SHA256Hex(detailsBytes) != m.Header.DetailSHA256 {
				return fmt.Errorf("清单 %s@v%d 明细摘要校验失败", batchID, c.Version)
			}
			s.versions[batchID][c.Version] = &m
			s.Recovery.LoadedVersions++
		}
	}

	// 扫描所有批次版本目录, 找出没有提交记录的孤儿清单(崩溃在 rename 后/commit 前)。
	batchDir := filepath.Join(s.dir, "batches")
	entries, err := os.ReadDir(batchDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	for _, be := range entries {
		if !be.IsDir() {
			continue
		}
		batchID := be.Name()
		vdir := filepath.Join(batchDir, batchID, "versions")
		files, err := os.ReadDir(vdir)
		if err != nil {
			if os.IsNotExist(err) {
				continue
			}
			return err
		}
		committedVer := map[int]bool{}
		for _, c := range s.commits[batchID] {
			committedVer[c.Version] = true
		}
		for _, fe := range files {
			name := fe.Name()
			if fe.IsDir() {
				continue
			}
			m := versionFileRe.FindStringSubmatch(name)
			if m == nil {
				continue // .tmp 临时文件或其他文件交给 removeStaleTempFiles/忽略
			}
			ver, err := strconv.Atoi(m[1])
			if err != nil || ver <= 0 {
				continue
			}
			if committedVer[ver] {
				continue
			}
			src := filepath.Join(vdir, name)
			dst := filepath.Join(s.dir, "quarantine",
				fmt.Sprintf("%s__v%04d__%d.json", batchID, ver, time.Now().UnixNano()))
			if err := os.Rename(src, dst); err != nil {
				return fmt.Errorf("隔离孤儿清单 %s 失败: %w", src, err)
			}
			_ = wal.SyncDir(filepath.Join(s.dir, "quarantine"))
			s.Recovery.QuarantinedManifests = append(s.Recovery.QuarantinedManifests, dst)
		}
	}
	return nil
}

// removeStaleTempFiles 删除残留的清单临时文件(它们从未被提交引用)。
func (s *Store) removeStaleTempFiles() {
	batchDir := filepath.Join(s.dir, "batches")
	_ = filepath.WalkDir(batchDir, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		name := d.Name()
		if filepath.Ext(name) == ".tmp" || containsTmpSuffix(name) {
			if rmErr := os.Remove(path); rmErr == nil {
				s.Recovery.RemovedTempFiles = append(s.Recovery.RemovedTempFiles, path)
			}
		}
		return nil
	})
}

func containsTmpSuffix(name string) bool {
	// v0001.json.tmp 这类固定临时名。
	return len(name) > 4 && name[len(name)-4:] == ".tmp"
}

// writeManifestAtomic 把清单以 临时文件+fsync+rename+目录fsync 方式原子落盘,
// 并在两个屏障点触发崩溃钩子。返回写入字节的 SHA-256。
func writeManifestAtomic(finalPath string, m *model.Manifest, hook CrashHook) (string, error) {
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return "", err
	}
	dir := filepath.Dir(finalPath)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	tmp := finalPath + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o644)
	if err != nil {
		return "", err
	}
	if _, err := writeAll(f, data); err != nil {
		_ = f.Close()
		return "", err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return "", err
	}
	if err := f.Close(); err != nil {
		return "", err
	}
	if hook != nil {
		hook("seal.after-manifest-tmp")
	}
	if err := os.Rename(tmp, finalPath); err != nil {
		return "", err
	}
	if err := wal.SyncDir(dir); err != nil {
		return "", err
	}
	if hook != nil {
		hook("seal.after-rename")
	}
	return model.SHA256Hex(data), nil
}

func writeAll(f *os.File, b []byte) (int, error) {
	total := 0
	for len(b) > 0 {
		n, err := f.Write(b)
		total += n
		if err != nil {
			return total, err
		}
		if n == 0 {
			return total, errors.New("short write")
		}
		b = b[n:]
	}
	return total, nil
}
