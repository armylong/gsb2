#!/usr/bin/env bash
# 本地可重放的一键自检：构建正常/失败两套产物，验证预算门槛的全部关键行为。
# 用法：npm run selftest
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
FAIL_LOG="check/reports/selftest-fail.log"
PASS_LOG="check/reports/selftest-pass.log"
mkdir -p check/reports

echo "════ 步骤 1/6：正常构建 + 检查应通过 ════"
node scripts/gen-fixtures.js >/dev/null
npx vite build >/dev/null
if node check/run-check.js --config check/budgets.json --json check/reports/selftest-pass.json | tee "$PASS_LOG"; then
  echo "✔ 正常产物检查通过（退出码 0）"
else
  echo "✘ 正常产物本应通过，却失败了"; exit 1
fi

echo
echo "════ 步骤 2/6：膨胀孤儿文件，门槛仍应通过 ════"
# 只改 public 孤儿（不进依赖图、无访问路径），不重新构建依赖 chunk
node -e "const fs=require('fs');fs.writeFileSync('public/gen/orphan-1.js','// bloated orphan\n'+'z'.repeat(160*1024))"
npx vite build >/dev/null
if node check/run-check.js --config check/budgets.json --json check/reports/selftest-orphan.json | tee "$PASS_LOG"; then
  echo "✔ 孤儿文件膨胀到 160KB，首屏门槛依旧通过"
else
  echo "✘ 孤儿文件不参与预算，不该导致失败"; exit 1
fi
node -e "
const r=require('./check/reports/selftest-orphan.json');
const o=r.static.orphanFiles.find(f=>f.file==='gen/orphan-1.js');
if(!o||o.raw<160*1024){console.error('✘ 孤儿文件未出现在未访问清单或大小不对');process.exit(1)}
const hit=r.static.routes.flatMap(x=>x.firstScreen.resources).some(x=>x.file==='gen/orphan-1.js');
if(hit){console.error('✘ 孤儿文件被错误计入首屏');process.exit(1)}
console.log('✔ 确认孤儿文件只出现在未访问清单、未计入任何路由首屏');
"
# 还原夹具，保证后续步骤基线一致
node scripts/gen-fixtures.js >/dev/null

echo
echo "════ 步骤 3/6：FAIL=1 回退构建，检查应失败且退出码为 1 ════"
FAIL=1 node scripts/gen-fixtures.js >/dev/null
npx vite build --outDir dist-fail --emptyOutDir >/dev/null
set +e
node check/run-check.js --config check/budgets.fail.json --json check/reports/selftest-fail.json | tee "$FAIL_LOG"
CODE=$?
set -e
if [ "$CODE" -ne 1 ]; then echo "✘ 膨胀产物本应失败（退出码 1），实际 $CODE"; exit 1; fi
grep -q "❌ 超限" "$FAIL_LOG" && grep -q "gen-home-extra" "$FAIL_LOG" \
  && echo "✔ 失败报告列出了超限资源 gen-home-extra 及其压缩大小/引入入口"

echo
echo "════ 步骤 4/6：失败必须由首页路由触发，工具页不受影响 ════"
node -e "
const r=require('./check/reports/selftest-fail.json');
const home=r.static.routes.find(x=>x.id==='home');
const tools=r.static.routes.find(x=>x.id==='tools');
if(!home.firstScreen.over){console.error('✘ home 首屏应超限');process.exit(1)}
if(tools.firstScreen.over){console.error('✘ tools 首屏不应超限');process.exit(1)}
if(!r.failed){console.error('✘ 总判定应为失败');process.exit(1)}
console.log('✔ 仅 home 首屏超限，tools 与各交互增量保持通过（按路由独立门槛生效）');
"

echo
echo "════ 步骤 5/6：双引擎对账一致 + 明细组件首页提前加载 ════"
node scripts/gen-fixtures.js >/dev/null
npx vite build >/dev/null
node check/run-check.js --config check/budgets.json --json check/reports/selftest-final.json >/dev/null
node -e "
const r=require('./check/reports/selftest-final.json');
const bad=(r.diff||[]).filter(d=>!d.consistent);
if(bad.length){console.error('✘ 双引擎存在差异:',JSON.stringify(bad,null,2));process.exit(1)}
const home=r.static.routes.find(x=>x.id==='home');
const eager=home.firstScreen.resources.some(x=>x.file.includes('DetailPanel'));
if(!eager){console.error('✘ DetailPanel 应在首页首屏提前加载');process.exit(1)}
const zeroInteraction=home.interaction.total===0;
if(!zeroInteraction){console.error('✘ 首页点明细不应有增量（已提前加载）');process.exit(1)}
console.log('✔ 静态/Chrome 两引擎资源集合与压缩大小完全一致');
console.log('✔ DetailPanel 在首页首屏即加载（提前加载构建），点击交互增量为 0');
"

echo
echo "════ 步骤 6/6：人为制造依赖图偏差，验证对账能指出哪边多算 ════"
rm -rf tmp-diff-dist && mkdir tmp-diff-dist
(cd dist && tar cf - .) | (cd tmp-diff-dist && tar xf -)
node -e "
const fs=require('fs');
const p='tmp-diff-dist/.vite/manifest.json';
const m=JSON.parse(fs.readFileSync(p,'utf8'));
// 偏差 A：静态多算 —— 给 home 凭空加一条到工具页 chunk 的静态边
m['src/pages/home.js'].imports.push('_gen-tools-extra-1-nNUsI1Op.js');
fs.writeFileSync(p, JSON.stringify(m,null,2));
"
sed 's/"distDir": "dist"/"distDir": "tmp-diff-dist"/' check/budgets.json > check/budgets.tmp.json
node check/run-check.js --config check/budgets.tmp.json --json check/reports/selftest-diff.json >/dev/null
node -e "
const r=require('./check/reports/selftest-diff.json');
const d=r.diff.find(x=>x.route==='home'&&x.phase==='firstScreen');
if(!d||d.consistent){console.error('✘ 应识别出 home 首屏差异');process.exit(1)}
if(!d.onlyStatic.some(f=>f.includes('gen-tools-extra-1'))){console.error('✘ 应判定为静态多算');process.exit(1)}
if(d.onlyChrome.length){console.error('✘ 此场景不该有 Chrome 多算项');process.exit(1)}
console.log('✔ 对账正确识别「静态多算」并点名资源（manifest 闭包有、浏览器没请求）');
"
rm -rf tmp-diff-dist check/budgets.tmp.json
rm -rf dist-fail

echo
echo "════ 全部自检通过 ════"
