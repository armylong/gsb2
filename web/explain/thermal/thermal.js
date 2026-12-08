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

export function mount(container, ctx) {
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
