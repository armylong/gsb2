// Package transitstore 是旧版公交线路图的本地版本化存储库。
//
// 核心抽象：
//   - Stop 站点：可改名（保留同一 ID）、可临时移走（逻辑删除）。
//   - Route 线路：含一份有序站序。
//   - Connection 站间连接：两个站点之间的有向连接。
//   - Revision 修订版本：一次成功发布产生一个不可变版本，从 1 起递增。
//   - View 固定版本读视图：跨线路查询始终落在同一个版本上。
//   - Pin 命名保留点：让旧版本在历史清理后仍然可读，且跨进程持久化。
package transitstore

import "errors"

// Stop 是一个站点的当前名称与状态。
type Stop struct {
	ID   string
	Name string
	// Removed 为 true 表示该站点被临时移走（逻辑删除）。
	Removed bool
}

// Route 是一条线路及其有序站序。
type Route struct {
	ID      string
	Name    string
	StopIDs []string
}

// Connection 是两站之间的有向站间连接。
type Connection struct {
	ID     string
	FromID string
	ToID   string
}

// 领域对象键前缀。查询接口接受不带前缀的业务 ID，存储内部补前缀。
const (
	keyPrefixStop  = "s:"
	keyPrefixRoute = "r:"
	keyPrefixConn  = "c:"
)

func stopKey(id string) string       { return keyPrefixStop + id }
func routeKey(id string) string      { return keyPrefixRoute + id }
func connectionKey(id string) string { return keyPrefixConn + id }

// 常见错误。
var (
	// ErrConflict 表示编辑基于的旧版本已被其他确认发布修改，提交被整体拒绝。
	ErrConflict = errors.New("transitstore: concurrent edit conflict")
	// ErrInvalidChange 表示改动集合内部不合法（缺字段、重复键等）。
	ErrInvalidChange = errors.New("transitstore: invalid change set")
	// ErrReferentialIntegrity 表示发布后的图引用了缺失站点。
	ErrReferentialIntegrity = errors.New("transitstore: referential integrity violation")
	// ErrRevisionNotRetained 表示该版本未保留（已被历史清理回收）。
	ErrRevisionNotRetained = errors.New("transitstore: revision not retained")
	// ErrRevisionNotFound 表示该版本号从未存在。
	ErrRevisionNotFound = errors.New("transitstore: revision not found")
	// ErrPinExists 表示同名保留点已指向别的版本。
	ErrPinExists = errors.New("transitstore: pin name already exists")
	// ErrPinNotFound 表示保留点不存在。
	ErrPinNotFound = errors.New("transitstore: pin not found")
	// ErrCorrupt 表示持久化数据损坏。
	ErrCorrupt = errors.New("transitstore: corrupt storage")
)
