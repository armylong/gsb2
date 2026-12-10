# 合规版内部 Source Map（绝密 · 离线保管）

本目录由 `tools/finalize-internal-maps.ts` 在场景 06 构建后自动生成，包含与线上压缩产物
严格对应的 source map。它们**不属于发布产物**：

- `dist/scenarios/06-compliant/` 中已无任何 `.map`，JS 中也无 `sourceMappingURL` 引用；
- 本目录不得部署到 Web 服务器、不得提交到公开仓库、不得随前端包分发；
- 仅用于售后排障：把浏览器捕获的压缩堆栈交给 `npm run restore -- --stack <文件>`，
  或运行 `npm run verify:stack` 做端到端 100% 还原校验；
- 访问控制建议：仅售后诊断团队与 CI 内部制品库可读取，保留访问审计。

生成时间：2026-12-09T23:16:05.697Z
