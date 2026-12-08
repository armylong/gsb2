# 故意损坏的发布样例（勿用于交付）

本目录是检查器的「反面教材」：与好版本使用**同一套源码**，先按档案站子目录
基线 `/archive/flora/` 构建，再在 `assets/js/app.js` 中把两个按需加载地址
从基路径解析 `asset('assets/js/...')` 改成了硬编码根绝对路径 `'/assets/js/...'`。

## 复现

```bash
npm run serve:broken
# 浏览器打开 http://127.0.0.1:8790/archive/flora/categories/fern/
# 点击「查看图解」→ 请求 http://127.0.0.1:8790/assets/js/diagram.js → 404
```

## 期望的正确地址

- 错误：`http://<host>:<port>/assets/js/diagram.js`
- 正确：`http://<host>:<port>/archive/flora/assets/js/diagram.js`

完整证据链由 `npm run verify` 生成到 `reports/broken-diagnosis.md`。
