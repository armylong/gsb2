// 样例共用：在慢/失败/缺稿期间，另开真实前场页验证提示牌与长节目单仍可操作，
// 且前场冷路径不请求任何场次注释 chunk。
export async function checkFohOperable({ context, base, assert, sleep }, { nextScene = 's04', pickScene = 's05' } = {}) {
  const foh = await context.newPage()
  const errors = []
  foh.on('pageerror', (e) => errors.push(String(e)))
  await foh.goto(`${base}/foh/`, { waitUntil: 'domcontentloaded' })
  await foh.waitForSelector(`[data-foh-next="${nextScene}"]`, { timeout: 8000 })
  await foh.waitForFunction(() => window.__FOH__?.getState?.().ready)

  const board = await foh.evaluate((ns) => {
    const st = window.__FOH__.getState()
    const boardEl = document.querySelector(`[data-foh-next="${ns}"]`)
    return {
      state: st,
      headline: boardEl?.querySelector('[data-cue-field="headline"]')?.textContent?.trim() ?? '',
      title: boardEl?.querySelector('.cue-title')?.textContent?.trim() ?? '',
    }
  }, nextScene)
  assert(`前场提示牌显示下一场 ${nextScene}`, board.state.nextSceneId === nextScene && board.headline.length > 10,
    `next=${board.state.nextSceneId} title="${board.title.slice(0, 24)}" headline=${board.headline.length}字`)
  assert('前场页未请求任何 scenes 注释 chunk', board.state.requestedSceneChunks.length === 0,
    `sceneChunkRequests=${board.state.requestedSceneChunks.length}`)

  // 切到长节目单并点选另一场，详情可切换
  await foh.click('[data-foh-view="program"]')
  await foh.waitForSelector(`[data-foh-scene="${pickScene}"]`)
  await foh.click(`[data-foh-scene="${pickScene}"]`)
  await sleep(120)
  const picked = await foh.evaluate((ps) => {
    const st = window.__FOH__.getState()
    const detail = document.querySelector('#scene-detail [data-cue-field="headline"]')?.textContent?.trim() ?? ''
    return { selected: st.selectedProgramSceneId, detailLen: detail.length, detailHead: detail.slice(0, 28) }
  }, pickScene)
  assert(`长节目单可切换到 ${pickScene} 并显示该场提示`, picked.selected === pickScene && picked.detailLen > 10,
    `selected=${picked.selected} detail="${picked.detailHead}…"`)

  await foh.click('[data-foh-view="board"]')
  await foh.waitForSelector(`[data-foh-next="${nextScene}"]`)
  assert('前场页切回提示牌正常', (await foh.locator(`[data-foh-next="${nextScene}"]`).count()) === 1)
  assert('前场页无未捕获脚本错误', errors.length === 0, errors.join(' | '))
  await foh.close()
  return true
}
