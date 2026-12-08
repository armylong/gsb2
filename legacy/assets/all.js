/* ============================================================
   legacy/assets/all.js —— 拆分前单体脚本（基础逻辑 + 两套解释模块，defer 首屏执行）
   由 tools/build-legacy.mjs 生成，请勿手改；源文件见 web/ 与 tools/。
   生成时间：2026-12-08T17:26:06.825Z
   ============================================================ */


/* ===== 解释包 A（原 web/explain/thermal/thermal.js，去 ESM 导出） ===== */

/* ============================================================
   解释包 A 逻辑：母排接头过热（thermal）
   按需动态 import() 加载；只操作本模块创建的、带
   [data-explain-panel="thermal"] 作用域根的 DOM，不触碰摘要页。
   导出 mount(container, ctx) -> panelRoot
   ============================================================ */

const READINGS = [
  { time: '08:00', temp: 52.1, note: '开班红外普测，B 相 52.1℃，与 A/C 相差 < 3℃，正常。' },
  { time: '08:30', temp: 55.4, note: '早高峰负荷爬升，电流 210A，温度随负荷正常抬升。' },
  { time: '09:00', temp: 58.9, note: 'B 相开始高于同回路其他接头约 5℃，记录观察。' },
  { time: '09:30', temp: 61.2, note: '测温窗口有轻微反光，已调整发射率复测，读数一致。' },
  { time: '10:00', temp: 64.7, note: '电流 286A，B 相温升速率约 3.5℃/30min，偏快。' },
  { time: '10:30', temp: 69.3, note: '逼近 70℃ 告警线，巡检卡自动置「关注」。' },
  { time: '11:00', temp: 74.0, note: '越过阈值，热像图显示接头螺栓处热点集中，疑似接触电阻增大。' },
  { time: '11:20', temp: 78.6, note: '本次巡检峰值 78.6℃，超阈 8.6℃；同排 A 相 61.2℃、C 相 60.8℃。' }
];

const STEPS = [
  { title: '立即降负荷或转移馈线', text: '将 WL-02 母排回路负荷从 312A 调整至 ≤220A，避免热点继续爬升；操作前办理倒闸操作票。' },
  { title: '带电复测并留存热像', text: '用同一台红外热像仪（发射率 0.95）对 B 相接头连拍 3 张，记录最高温点与环境温湿度。' },
  { title: '停电检查接头与螺栓', text: '安排 2 小时内停电，检查 B 相搭接面是否氧化、螺栓扭矩是否衰减，按规程力矩复紧或更换镀锡接头。' },
  { title: '接触电阻测试', text: '对 B 相接头做回路电阻测试，与 A/C 相同位置横向比对，差值超过 20% 判定为接触不良。' },
  { title: '复测闭环与台账归档', text: '处理后带载 30 分钟复测，温差回到 5℃ 以内方可销单；热像与电阻数据归入配电柜趋势台账。' }
];

function barHeight(temp) {
  const tMin = 40;
  const tMax = 90;
  const plotH = 170;
  return Math.max(8, Math.round(((temp - tMin) / (tMax - tMin)) * plotH));
}

function mountThermal(container, ctx) {
  const trace = ctx && ctx.trace;
  const panel = document.createElement('div');
  panel.className = 'ex-panel ex-thermal';
  panel.setAttribute('data-explain-panel', 'thermal');
  panel.dataset.module = 'explain/thermal';

  const barsHtml = READINGS.map((r, i) => {
    const hot = r.temp >= 70 ? ' is-hot' : '';
    const selected = i === READINGS.length - 1 ? ' is-selected' : '';
    return `
      <button type="button" class="ex-thermal__bar${hot}${selected}"
              data-idx="${i}"
              style="height:${barHeight(r.temp)}px"
              aria-label="${r.time} 温度 ${r.temp} 摄氏度">
        <span class="ex-thermal__bar-val">${r.temp.toFixed(1)}</span>
      </button>`;
  }).join('');

  const xHtml = READINGS.map((r) => `<span>${r.time}</span>`).join('');

  const stepsHtml = STEPS.map((s, i) => `
    <li class="ex-thermal__step" data-step="${i}" role="checkbox" aria-checked="false" tabindex="0">
      <span class="ex-thermal__step-check" aria-hidden="true">✓</span>
      <span class="ex-thermal__step-body">
        <p class="ex-thermal__step-title">${i + 1}. ${s.title}</p>
        <p class="ex-thermal__step-text">${s.text}</p>
      </span>
    </li>`).join('');

  panel.innerHTML = `
    <div class="ex-thermal__hero">
      <div class="ex-thermal__readout">
        <span class="ex-thermal__readout-label">B 相母排接头 · 红外峰值</span>
        <div class="ex-thermal__temp">
          <span class="ex-thermal__temp-num">78.6</span>
          <span class="ex-thermal__temp-unit">℃</span>
        </div>
        <p class="ex-thermal__temp-threshold">告警阈值 <strong>70℃</strong> · 超出 <strong>8.6℃</strong> · 同回路横向温差 <strong>17.4℃</strong></p>
      </div>
      <div class="ex-thermal__severity-badge" role="status">
        <span class="ex-thermal__severity-level">SEVERITY</span>
        <span class="ex-thermal__severity-name">Ⅱ 级 · 紧急</span>
        <span class="ex-thermal__severity-rule">≥70℃ 或横向温差 ≥15℃ 触发，2 小时内处置</span>
      </div>
    </div>

    <section class="ex-thermal__section" aria-labelledby="thermalChartTitle">
      <header class="ex-thermal__section-head">
        <span class="ex-thermal__section-no">A1</span>
        <h3 class="ex-thermal__section-title" id="thermalChartTitle">温度爬升时序（08:00–11:20）</h3>
      </header>
      <p class="ex-thermal__section-sub">点击柱体查看当时读数与判读；虚线为 70℃ 告警线。</p>
      <div class="ex-thermal__chart" style="--plot-h:170px; --t-min:40; --t-max:90;">
        <div class="ex-thermal__chart-threshold"><span>70℃ 告警线</span></div>
        ${barsHtml}
      </div>
      <div class="ex-thermal__chart-x">${xHtml}</div>
      <div class="ex-thermal__chart-detail" id="thermalChartDetail" aria-live="polite">
        <strong>11:20 · 78.6℃：</strong>${READINGS[READINGS.length - 1].note}
      </div>
    </section>

    <section class="ex-thermal__section" aria-labelledby="thermalTimelineTitle">
      <header class="ex-thermal__section-head">
        <span class="ex-thermal__section-no">A2</span>
        <h3 class="ex-thermal__section-title" id="thermalTimelineTitle">诊断时间线</h3>
      </header>
      <ol class="ex-thermal__timeline">
        <li class="ex-thermal__tl-item">
          <span class="ex-thermal__tl-dot"></span>
          <span class="ex-thermal__tl-time">T-3h40m</span>
          <p class="ex-thermal__tl-title">开班普测未见异常</p>
          <p class="ex-thermal__tl-text">08:00 红外普测 12 个接头，B 相 52.1℃，三相均衡。</p>
        </li>
        <li class="ex-thermal__tl-item">
          <span class="ex-thermal__tl-dot"></span>
          <span class="ex-thermal__tl-time">T-1h20m</span>
          <p class="ex-thermal__tl-title">温升速率加快</p>
          <p class="ex-thermal__tl-text">10:00 起每 30 分钟上升 3–4℃，与负荷增长不成比例，指向接触电阻而非单纯过载。</p>
        </li>
        <li class="ex-thermal__tl-item ex-thermal__tl-item--alarm">
          <span class="ex-thermal__tl-dot"></span>
          <span class="ex-thermal__tl-time">T-0m</span>
          <p class="ex-thermal__tl-title">越过告警线，巡检卡判 Ⅱ 级</p>
          <p class="ex-thermal__tl-text">11:20 实测 78.6℃，热像热点集中在螺栓搭接区，系统生成处置工单 GD-20261209-03。</p>
        </li>
      </ol>
    </section>

    <section class="ex-thermal__section" aria-labelledby="thermalLadderTitle">
      <header class="ex-thermal__section-head">
        <span class="ex-thermal__section-no">A3</span>
        <h3 class="ex-thermal__section-title" id="thermalLadderTitle">热成像分级判据</h3>
      </header>
      <div class="ex-thermal__ladder">
        <div class="ex-thermal__rung ex-thermal__rung--normal">
          <span class="ex-thermal__rung-dot"></span>
          <span class="ex-thermal__rung-name">Ⅰ 正常</span>
          <span class="ex-thermal__rung-range">&lt; 55℃</span>
          <span class="ex-thermal__rung-action">常规巡检周期</span>
        </div>
        <div class="ex-thermal__rung ex-thermal__rung--watch">
          <span class="ex-thermal__rung-dot"></span>
          <span class="ex-thermal__rung-name">Ⅱ 关注</span>
          <span class="ex-thermal__rung-range">55–70℃</span>
          <span class="ex-thermal__rung-action">加密测温，趋势留痕</span>
        </div>
        <div class="ex-thermal__rung ex-thermal__rung--warn">
          <span class="ex-thermal__rung-dot"></span>
          <span class="ex-thermal__rung-name">Ⅲ 预警</span>
          <span class="ex-thermal__rung-range">70–80℃</span>
          <span class="ex-thermal__rung-action">限负荷，4 小时内复查</span>
        </div>
        <div class="ex-thermal__rung ex-thermal__rung--alarm is-current">
          <span class="ex-thermal__rung-dot"></span>
          <span class="ex-thermal__rung-name">Ⅳ 紧急</span>
          <span class="ex-thermal__rung-range">≥ 80℃ 或熔断风险</span>
          <span class="ex-thermal__rung-action">立即停电处置（本项 78.6℃ 按超阈+温差升级 Ⅱ 级紧急流程）</span>
        </div>
      </div>
    </section>

    <section class="ex-thermal__section" aria-labelledby="thermalCauseTitle">
      <header class="ex-thermal__section-head">
        <span class="ex-thermal__section-no">A4</span>
        <h3 class="ex-thermal__section-title" id="thermalCauseTitle">根因假说与排除</h3>
      </header>
      <div class="ex-thermal__two-col">
        <div class="ex-thermal__cause ex-thermal__cause--suspect">
          <h4>高度怀疑：接头接触电阻增大</h4>
          <ul>
            <li>热点与<strong>螺栓搭接位置</strong>重合，呈点状集中而非整段母线发热。</li>
            <li>温升速率与电流不成线性，符合接触电阻  I²R  发热特征。</li>
            <li>近期该回路有过一次大功率设备启动冲击，可能造成螺栓微量松动。</li>
          </ul>
        </div>
        <div class="ex-thermal__cause ex-thermal__cause--ruled">
          <h4>已排除 / 暂不支持</h4>
          <ul>
            <li><strong>整体过载：</strong>电流 312A &lt; 额定 400A，且三相中仅 B 相异常。</li>
            <li><strong>环境温度：</strong>柜内 26.4℃，与其他柜一致。</li>
            <li><strong>测温误差：</strong>调整发射率复测两次，读数偏差 &lt; 0.5℃。</li>
          </ul>
        </div>
      </div>
    </section>

    <section class="ex-thermal__section" aria-labelledby="thermalStepsTitle">
      <header class="ex-thermal__section-head">
        <span class="ex-thermal__section-no">A5</span>
        <h3 class="ex-thermal__section-title" id="thermalStepsTitle">处置步骤（现场勾选，进度仅存于本次打开）</h3>
      </header>
      <ol class="ex-thermal__steps" id="thermalSteps">
        ${stepsHtml}
      </ol>
      <div class="ex-thermal__progress" aria-hidden="true"><div class="ex-thermal__progress-bar" id="thermalProgressBar"></div></div>
      <p class="ex-thermal__progress-text" id="thermalProgressText" aria-live="polite">已完成 0 / ${STEPS.length} 步</p>
      <p class="ex-thermal__footer-note">本排版为「时序诊断」型：以时间线 + 趋势图 + 分级阶梯组织长说明；样式与逻辑均来自按需加载的 explain/thermal 包。</p>
    </section>
  `;

  container.appendChild(panel);

  // 图表交互
  const detail = panel.querySelector('#thermalChartDetail');
  const bars = Array.from(panel.querySelectorAll('.ex-thermal__bar'));
  bars.forEach((bar) => {
    const activate = () => {
      bars.forEach((b) => b.classList.remove('is-selected'));
      bar.classList.add('is-selected');
      const r = READINGS[Number(bar.dataset.idx)];
      detail.innerHTML = `<strong>${r.time} · ${r.temp.toFixed(1)}℃：</strong>${r.note}`;
      if (trace) trace.event('thermal:chart-select', { idx: Number(bar.dataset.idx), temp: r.temp });
    };
    bar.addEventListener('click', activate);
    bar.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });

  // 步骤勾选 + 进度
  const stepEls = Array.from(panel.querySelectorAll('.ex-thermal__step'));
  const bar2 = panel.querySelector('#thermalProgressBar');
  const text = panel.querySelector('#thermalProgressText');
  const refreshProgress = () => {
    const done = stepEls.filter((el) => el.classList.contains('is-done')).length;
    bar2.style.width = `${(done / STEPS.length) * 100}%`;
    text.textContent = `已完成 ${done} / ${STEPS.length} 步`;
    if (trace) trace.event('thermal:steps-progress', { done, total: STEPS.length });
  };
  stepEls.forEach((el) => {
    const toggle = () => {
      const done = el.classList.toggle('is-done');
      el.setAttribute('aria-checked', String(done));
      refreshProgress();
    };
    el.addEventListener('click', toggle);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
    });
  });

  if (trace) trace.event('module:thermal:mounted', { rulesHint: 'scoped' });
  return panel;
}


/* ===== 解释包 B（原 web/explain/insulation/insulation.js，去 ESM 导出） ===== */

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

function mountInsulation(container, ctx) {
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


/* ===== 旧版引导 ===== */


/* ===== 旧版引导：首屏即构建两套解释面板，切换只做显隐 ===== */
(function () {
  var trace = window.__BENCH_TRACE__ || (window.__BENCH_TRACE__ = {
    events: [], samples: [], marks: {},
    event: function (t, d) { var r = { t: Math.round(performance.now() * 100) / 100, type: t }; if (d) Object.assign(r, d); this.events.push(r); },
    mark: function (n) { this.marks[n] = Math.round(performance.now() * 100) / 100; this.event('mark:' + n); }
  });
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function markSummaryVisible() {
    var rootEl = $('#summaryPage');
    if (!rootEl) return false;
    var rect = rootEl.getBoundingClientRect();
    var cs = getComputedStyle(rootEl);
    if (rect.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden') {
      trace.mark('summary-visible');
      trace.event('baseline-captured', { variant: 'legacy' });
      return true;
    }
    return false;
  }

  document.addEventListener('DOMContentLoaded', function () {
    // 旧架构：两套解释的 DOM 与交互逻辑在首屏全部执行/构建
    var tSlot = $('#legacyThermalSlot');
    var iSlot = $('#legacyInsulationSlot');
    var tPanel = mountThermal(tSlot, { trace: trace });
    var iPanel = mountInsulation(iSlot, { trace: trace });
    trace.event('legacy:both-panels-eager-mounted', {
      thermal: !!tPanel, insulation: !!iPanel, t: Math.round(performance.now() * 100) / 100
    });

    var drawer = $('#explainDrawer'), scrim = $('#drawerScrim');
    var drawerTitle = $('#drawerTitle'), drawerKind = $('#drawerKind');
    var META = {
      thermal: { kind: '解释包 A · 时序诊断排版（首屏已含）', title: '母排接头过热 · 故障解释' },
      insulation: { kind: '解释包 B · 表格分级处置排版（首屏已含）', title: '绝缘电阻偏低 · 故障解释' }
    };
    function openKind(kind) {
      drawer.hidden = false; scrim.hidden = false;
      document.body.style.overflow = 'hidden';
      tSlot.hidden = kind !== 'thermal';
      iSlot.hidden = kind !== 'insulation';
      drawerKind.textContent = META[kind].kind;
      drawerTitle.textContent = META[kind].title;
      $$('.switch-btn[data-switch]').forEach(function (b) {
        b.classList.toggle('is-active', b.dataset.switch === kind);
      });
      trace.event('legacy:open', { kind: kind, t: Math.round(performance.now() * 100) / 100 });
    }
    function closeDrawer() {
      drawer.hidden = true; scrim.hidden = true;
      document.body.style.overflow = '';
      $$('.switch-btn[data-switch]').forEach(function (b) { b.classList.remove('is-active'); });
      trace.event('legacy:close', { t: Math.round(performance.now() * 100) / 100 });
    }
    $$('[data-open]').forEach(function (btn) { btn.addEventListener('click', function () { openKind(btn.dataset.open); }); });
    $$('.switch-btn[data-switch]').forEach(function (btn) { btn.addEventListener('click', function () { openKind(btn.dataset.switch); }); });
    $('#drawerClose').addEventListener('click', closeDrawer);
    scrim.addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !drawer.hidden) closeDrawer(); });

    var lightToggle = $('#lightToggle'), lightNote = $('#lightNote');
    lightToggle.addEventListener('click', function () {
      var next = lightToggle.getAttribute('aria-expanded') !== 'true';
      lightToggle.setAttribute('aria-expanded', String(next));
      lightNote.hidden = !next;
      lightToggle.innerHTML = next
        ? '<span class="btn-light__plus" aria-hidden="true">－</span>收起轻量说明'
        : '<span class="btn-light__plus" aria-hidden="true">＋</span>展开轻量说明';
    });

    requestAnimationFrame(function () {
      requestAnimationFrame(function () { if (!markSummaryVisible()) setTimeout(markSummaryVisible, 50); });
    });
    window.addEventListener('load', function () {
      if (trace.marks['summary-visible'] == null) markSummaryVisible();
      trace.mark('window-load');
    });
    trace.event('legacy:ready');
  });
})();
