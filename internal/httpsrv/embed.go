package httpsrv

import _ "embed"

// indexHTML 是内嵌的单页工作台(无外部依赖, 离线可用)。
//
//go:embed web/index.html
var indexHTML string
