/* ============================================================
   解释包 B 逻辑：绝缘电阻偏低（insulation）
   按需动态 import() 加载；只渲染并绑定本作用域根内的表格与清单。
   导出 mount(container, ctx) -> panelRoot
   ============================================================ */

const RECORDS = [
  { id: 'WL-01', path: '进线总开关 / 母排', voltage: '1000V', phase: 'A-B-C 对地', value: 42.0, limit: 10, state: 'ok', time: '09:05',
    detail: '进线侧绝缘良好，42 MΩ 远高于 10 MΩ 限值，说明柜内母排与整体绝缘体系正常，故障局限在馈线回路。' },
  { id: 'WL-02', path: '母排馈出 250A', voltage: '500V', phase: 'A 相对地', value: 18.6, limit: 10, state: 'warn', time: '09:12',
    detail: 'WL-02 的 A 相 18.6 MΩ，处于关注区间（10–20 MΩ）；与母排过热的 B 相不是同一相，需分别建单。' },
  { id: 'WL-03', path: '车间动力馈线 160A', voltage: '500V', phase: 'B 相对地', value: 0.8, limit: 10, state: 'bad', time: '09:26',
    detail: 'WL-03 B 相对地仅 0.8 MΩ，低于限值一个数量级；兆欧表 15s/60s 读数几乎不回升，判断存在持续性受潮或绝缘破损，而非表面污秽。' },
  { id: 'WL-04', path: '照明馈线 63A', voltage: '500V', phase: '三相对地', value: 65.2, limit: 10, state: 'ok', time: '09:31',
    detail: '照明回路 65.2 MΩ，正常。' },
  { id: 'WL-05', path: '备用馈线（冷备）', voltage: '500V', phase: 'B 相对地', value: 12.4, limit: 10, state: 'warn', time: '09:38',
    detail: '备用回路长期不带电，12.4 MΩ 接近下限，建议投用前先做干燥与复测。' }
];

const ACTIONS = [
  { title: '断开 WL-03 并挂牌上锁（LOTO）', text: '在 AA1 柜内断开 WL-03 馈线断路器，验电后挂「禁止合闸 有人工作」牌，通知车间停用该回路下游设备。', meta: '责任：值班电工 · 立即' },
  { title: '分段定位绝缘劣化点', text: '拆下 WL-03 电缆头，分别测量柜内分支母线、电缆本体、下游电机/配电箱的绝缘电阻，定位是电缆、接头还是负载侧。', meta: '工具：500V/1000V 兆欧表 · 30 分钟' },
  { title: '检查电缆头与受潮痕迹', text: '检查电缆终端是否有爬电痕迹、进水、护套破损；若为受潮，做热风干燥或更换电缆头后复测。', meta: '配合：电缆班' },
  { title: '处理后做耐压与绝缘复测', text: '修复后按规程做绝缘电阻复测（≥10 MΩ 为合格，关键回路建议 ≥50 MΩ），必要时做工频耐压试验。', meta: '数据录入巡检台账' },
  { title: '恢复送电并观察 24 小时', text: '合格后恢复 WL-03 送电，带载 2 小时测温、24 小时内复测绝缘，确认无反复再销单。', meta: '闭环：巡检班长复核' }
];

export function mount(container, ctx) {
  const trace = ctx && ctx.trace;
  const panel = document.createElement('div');
  panel.className = 'ex-panel ex-insulation';
  panel.setAttribute('data-explain-panel', 'insulation');
  panel.dataset.module = 'explain/insulation';

  const rowsHtml = RECORDS.map((r, i) => {
    const pillClass = r.state === 'ok' ? 'ex-ins__pill--ok' : r.state === 'warn' ? 'ex-ins__pill--warn' : 'ex-ins__pill--bad';
    const pillText = r.state === 'ok' ? '合格' : r.state === 'warn' ? '关注' : '异常';
    const selected = r.id === 'WL-03' ? ' is-selected' : '';
    return `
      <tr data-idx="${i}" class="${selected.trim()}" tabindex="0" aria-label="${r.id} ${r.path} 绝缘电阻 ${r.value} 兆欧欧，${pillText}">
        <td class="ex-ins__cell-mono">${r.id}</td>
        <td class="ex-ins__cell-path">${r.path}</td>
        <td class="ex-ins__cell-mono">${r.voltage}</td>
        <td>${r.phase}</td>
        <td class="ex-ins__cell-mono">${r.value.toFixed(1)} MΩ</td>
        <td class="ex-ins__cell-mono">≥ ${r.limit} MΩ</td>
        <td><span class="ex-ins__pill ${pillClass}">${pillText}</span></td>
        <td class="ex-ins__cell-mono">${r.time}</td>
      </tr>`;
  }).join('');

  const actionsHtml = ACTIONS.map((a, i) => `
    <div class="ex-ins__action-row" data-action="${i}" role="checkbox" aria-checked="false" tabindex="0">
      <span class="ex-ins__action-no">${String(i + 1).padStart(2, '0')}</span>
      <span class="ex-ins__action-body">
        <p class="ex-ins__action-title">${a.title}</p>
        <p class="ex-ins__action-text">${a.text}</p>
        <span class="ex-ins__action-meta">${a.meta}</span>
      </span>
      <span class="ex-ins__action-check" aria-hidden="true">✓</span>
    </div>`).join('');

  panel.innerHTML = `
    <div class="ex-ins__verdict">
      <div class="ex-ins__verdict-stamp">绝缘<br>不合格</div>
      <div>
        <h3>WL-03 馈线 B 相对地绝缘 0.8 MΩ，判定为严重异常</h3>
        <p>检测依据：DL/T 596 与企业配电柜巡检规程——低压馈线绝缘电阻限值 ≥ 10 MΩ。实测值仅为限值的 8%，须立即停电处置，不得带故障运行。</p>
      </div>
      <div class="ex-ins__verdict-nums">
        <div class="ex-ins__vnum ex-ins__vnum--bad"><b>0.8</b><span>实测 MΩ</span></div>
        <div class="ex-ins__vnum ex-ins__vnum--limit"><b>≥10</b><span>限值 MΩ</span></div>
        <div class="ex-ins__vnum"><b>500V</b><span>测试电压</span></div>
      </div>
    </div>

    <section class="ex-ins__card" aria-labelledby="insTableTitle">
      <h3 class="ex-ins__card-title" id="insTableTitle">同柜各馈线绝缘检测记录表</h3>
      <p class="ex-ins__card-sub">点击任意行查看该回路判读；表内数据为本轮 09:05–09:38 实测。</p>
      <div class="ex-ins__table-wrap">
        <table class="ex-ins__table">
          <thead>
            <tr>
              <th>回路编号</th><th>供电对象</th><th>测试电压</th><th>测量部位</th>
              <th>实测绝缘</th><th>规程限值</th><th>判定</th><th>测量时间</th>
            </tr>
          </thead>
          <tbody id="insTableBody">${rowsHtml}</tbody>
        </table>
      </div>
      <div class="ex-ins__row-detail" id="insRowDetail" aria-live="polite">
        <strong>WL-03 · 0.8 MΩ：</strong>${RECORDS[2].detail}
      </div>
    </section>

    <section class="ex-ins__card" aria-labelledby="insMatrixTitle">
      <h3 class="ex-ins__card-title" id="insMatrixTitle">绝缘电阻分级判读矩阵</h3>
      <p class="ex-ins__card-sub">单位 MΩ（500V 兆欧表，20℃ 基准）；本项落在「严重」格。</p>
      <div class="ex-ins__matrix">
        <div class="ex-ins__matrix-cell ex-ins__matrix-cell--ok">
          <span class="ex-ins__matrix-range">≥ 50</span>
          <span class="ex-ins__matrix-level">合格</span>
          <span class="ex-ins__matrix-action">正常周期巡检</span>
        </div>
        <div class="ex-ins__matrix-cell ex-ins__matrix-cell--watch">
          <span class="ex-ins__matrix-range">10 – 50</span>
          <span class="ex-ins__matrix-level">关注</span>
          <span class="ex-ins__matrix-action">记录趋势，缩短复测周期</span>
        </div>
        <div class="ex-ins__matrix-cell ex-ins__matrix-cell--bad">
          <span class="ex-ins__matrix-range">2 – 10</span>
          <span class="ex-ins__matrix-level">异常</span>
          <span class="ex-ins__matrix-action">安排停电检查，限期处理</span>
        </div>
        <div class="ex-ins__matrix-cell ex-ins__matrix-cell--critical is-current">
          <span class="ex-ins__matrix-current-tag">本项 0.8</span>
          <span class="ex-ins__matrix-range">&lt; 2</span>
          <span class="ex-ins__matrix-level">严重</span>
          <span class="ex-ins__matrix-action">立即停电，禁止送电</span>
        </div>
      </div>
    </section>

    <section class="ex-ins__card" aria-labelledby="insActionsTitle">
      <h3 class="ex-ins__card-title" id="insActionsTitle">分级处置流程（点击行勾选，进度仅存于本次打开）</h3>
      <p class="ex-ins__card-sub">表格化排版：每行一个可执行动作，含责任与工具。</p>
      <div class="ex-ins__actions" id="insActions">${actionsHtml}</div>
      <div class="ex-ins__summary-bar">
        <span id="insProgressText">已完成 0 / ${ACTIONS.length} 项处置</span>
        <span class="ex-ins__mini-track"><span class="ex-ins__mini-fill" id="insProgressFill"></span></span>
      </div>
    </section>

    <section class="ex-ins__card">
      <div class="ex-ins__grid-2">
        <div class="ex-ins__note-box">
          <h4>可能原因（按概率排序）</h4>
          <ul>
            <li><strong>电缆终端受潮/进水：</strong>电缆沟积水或封堵失效，B 相终端绝缘下降。</li>
            <li><strong>电缆护套机械破损：</strong>近期施工碾压或鼠害，造成 B 相接地通道。</li>
            <li><strong>下游电机/配电箱绝缘老化：</strong>故障点可能不在柜内，需分段测量区分。</li>
            <li><strong>污秽+凝露：</strong>柜内湿度曾达 78%RH 时表面泄漏；本轮湿度 58% 但遗留影响仍需排查。</li>
          </ul>
        </div>
        <div class="ex-ins__note-box ex-ins__note-box--safety">
          <h4>安全要点</h4>
          <ul>
            <li>测量前对回路<strong>充分放电</strong>，兆欧表测量后先断表再放电。</li>
            <li>未确认绝缘恢复前，<strong>不得强行送电</strong>，防止短路扩大。</li>
            <li>停电、验电、挂牌、装设接地线逐项执行。</li>
            <li>所有数据与处理照片回填巡检卡，形成闭环证据。</li>
          </ul>
        </div>
      </div>
      <p class="ex-ins__footer">本排版为「表格 + 判读矩阵 + 流程行」型：以数据表和分级矩阵组织长说明；样式与逻辑均来自按需加载的 explain/insulation 包，与 thermal 包、摘要页样式完全隔离。</p>
    </section>
  `;

  container.appendChild(panel);

  // 表格行选择
  const rows = Array.from(panel.querySelectorAll('#insTableBody tr'));
  const detail = panel.querySelector('#insRowDetail');
  rows.forEach((row) => {
    const activate = () => {
      rows.forEach((r) => { r.classList.remove('is-selected'); r.setAttribute('aria-selected', 'false'); });
      row.classList.add('is-selected');
      row.setAttribute('aria-selected', 'true');
      const r = RECORDS[Number(row.dataset.idx)];
      detail.innerHTML = `<strong>${r.id} · ${r.value.toFixed(1)} MΩ（${r.phase}）：</strong>${r.detail}`;
      if (trace) trace.event('insulation:row-select', { id: r.id, value: r.value });
    };
    row.setAttribute('aria-selected', row.classList.contains('is-selected') ? 'true' : 'false');
    row.addEventListener('click', activate);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });

  // 处置勾选
  const actionRows = Array.from(panel.querySelectorAll('.ex-ins__action-row'));
  const fill = panel.querySelector('#insProgressFill');
  const progText = panel.querySelector('#insProgressText');
  const refresh = () => {
    const done = actionRows.filter((r) => r.classList.contains('is-done')).length;
    fill.style.width = `${(done / ACTIONS.length) * 100}%`;
    progText.textContent = `已完成 ${done} / ${ACTIONS.length} 项处置`;
    if (trace) trace.event('insulation:actions-progress', { done, total: ACTIONS.length });
  };
  actionRows.forEach((row) => {
    const toggle = () => {
      const done = row.classList.toggle('is-done');
      row.setAttribute('aria-checked', String(done));
      refresh();
    };
    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
  });

  if (trace) trace.event('module:insulation:mounted', { rulesHint: 'scoped' });
  return panel;
}
