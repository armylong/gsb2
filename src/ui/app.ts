import type { LevelDef, StampPlan } from '../game/types';
import {
  applyStamp,
  canUndo,
  compilePlan,
  flipPlate,
  layersAt,
  newGameState,
  rotatePlate,
  selectInk,
  selectPlate,
  toggleMask,
  undoLastStamp,
  validate,
  type GameState,
} from '../game/engine';
import { DEFAULT_LEVEL_ID, LEVELS, PALETTE, getLevel } from '../levels/levels';
import { scriptForLevel } from '../levels/scripts';
import { runScript, type ScriptRun } from '../game/script';
import { drawBoard, hitTest, BOARD_CANVAS } from './render';

const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el as T;
};

type Notice = { tone: 'info' | 'warn' | 'ok'; text: string } | null;

interface AppSnapshot {
  board: GameState['board'];
  ink: number;
  masks: string[];
  orientations: GameState['orientations'];
  layers: GameState['layers'];
  stamps: GameState['stamps'];
  undoStack: GameState['undoStack'];
  stampSeq: number;
  selectedPlateId: string;
  selectedInk: GameState['selectedInk'];
}

interface DemoState {
  run: ScriptRun;
  cursor: number;
  before: {
    snapshot: AppSnapshot;
    checked: boolean;
    notice: Notice;
  };
}

class App {
  private levelId: string = DEFAULT_LEVEL_ID;
  private state: GameState = newGameState(getLevel(DEFAULT_LEVEL_ID));
  private hover: { row: number; col: number } | null = null;
  private checked = false;
  private previewOn = true;
  private notice: Notice = null;
  private demo: DemoState | null = null;

  private canvas = $<HTMLCanvasElement>('board');

  constructor() {
    this.buildLevelSwitch();
    this.bindCanvas();
    this.bindKeys();
    this.renderAll();
  }

  private get level(): LevelDef {
    return this.state.level;
  }

  private buildLevelSwitch(): void {
    const nav = $<HTMLElement>('level-switch');
    nav.innerHTML = '';
    for (const level of LEVELS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `level-tab${level.id === this.levelId ? ' is-active' : ''}`;
      button.innerHTML = `<span class="level-num">${level.id === 'fold' ? '01' : '02'}</span><span>${level.name.replace(/^第./, '')}</span>`;
      button.addEventListener('click', () => this.loadLevel(level.id));
      nav.appendChild(button);
    }
  }

  private loadLevel(id: string): void {
    this.stopDemo();
    this.levelId = id;
    this.state = newGameState(getLevel(id));
    this.checked = false;
    this.hover = null;
    this.notice = null;
    this.demo = null;
    this.buildLevelSwitch();
    this.renderAll();
  }

  private bindCanvas(): void {
    this.canvas.addEventListener('pointermove', (event) => {
      const point = this.toCanvasPoint(event);
      const next = point ? hitTest(point.x, point.y, this.level) : null;
      const prev = this.hover;
      const changed =
        (next?.row ?? -1) !== (prev?.row ?? -1) || (next?.col ?? -1) !== (prev?.col ?? -1);
      this.hover = next;
      if (changed) this.renderInspector();
      else this.draw();
    });
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.hover) return;
      this.hover = null;
      this.draw();
      this.renderInspector();
    });
    this.canvas.addEventListener('click', (event) => {
      const point = this.toCanvasPoint(event);
      if (!point) return;
      const hit = hitTest(point.x, point.y, this.level);
      if (!hit) return;
      this.onCellClick(hit.row, hit.col);
    });
  }

  private toCanvasPoint(event: PointerEvent | MouseEvent): { x: number; y: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = BOARD_CANVAS / rect.width;
    const scaleY = BOARD_CANVAS / rect.height;
    return { x: (event.clientX - rect.left) * scaleX, y: (event.clientY - rect.top) * scaleY };
  }

  private bindKeys(): void {
    window.addEventListener('keydown', (event) => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      if (event.key === 'r' || event.key === 'R') {
        this.rotate();
        event.preventDefault();
      } else if (event.key === 'f' || event.key === 'F') {
        this.flip();
        event.preventDefault();
      } else if (event.key === 'z' || event.key === 'Z') {
        this.undo();
        event.preventDefault();
      } else if (event.key === 'p' || event.key === 'P') {
        this.previewOn = !this.previewOn;
        this.renderAll();
      } else if (event.key === 'Enter') {
        this.stamp();
        event.preventDefault();
      }
    });
  }

  private onCellClick(row: number, col: number): void {
    if (this.demo) {
      this.notice = { tone: 'warn', text: '演示模式下棋盘锁定；先“退出演示”再操作。' };
      this.renderAll();
      return;
    }
    const key = `${row},${col}`;
    const wasMasked = this.state.masks.includes(key);
    const changed = toggleMask(this.state, row, col);
    if (!changed) {
      this.notice = { tone: 'warn', text: `挡墨纸最多 ${this.level.maskQuota} 张，先撤一张。` };
    } else if (wasMasked) {
      this.notice = { tone: 'info', text: `收回 (${row},${col}) 的挡墨纸；被挡住时印上的颜色仍保留。` };
    } else {
      this.notice = { tone: 'info', text: `在 (${row},${col}) 放下挡墨纸，下一次盖印会跳过这一格。` };
    }
    this.checked = false;
    this.renderAll();
  }

  private plan(): StampPlan | null {
    if (!this.state.selectedPlateId) return null;
    return compilePlan(this.state, this.state.selectedPlateId, this.state.selectedInk);
  }

  private currentPlan(): StampPlan | null {
    if (this.demo) return null;
    return this.previewOn ? this.plan() : null;
  }

  private rotate(): void {
    rotatePlate(this.state);
    this.notice = { tone: 'info', text: '模板已转动 90°，落点跟着变，先看预览。' };
    this.checked = false;
    this.renderAll();
  }

  private flip(): void {
    flipPlate(this.state);
    const or = this.state.orientations[this.state.selectedPlateId];
    this.notice = {
      tone: 'info',
      text: `模板已${or.flipped ? '翻面' : '翻回正面'}，孔位左右镜像。`,
    };
    this.checked = false;
    this.renderAll();
  }

  private undo(): void {
    if (this.demo) return;
    const undone = undoLastStamp(this.state);
    if (!undone) {
      this.notice = { tone: 'warn', text: '没有可撤回的盖印。挡墨纸请点格撤回。' };
    } else {
      this.notice = {
        tone: 'ok',
        text: `已撤回第 ${undone.id} 次盖印（${undone.plateName} · ${PALETTE[undone.ink].name}），返还 ${undone.cost} 格墨。`,
      };
    }
    this.checked = false;
    this.renderAll();
  }

  private stamp(): void {
    if (this.demo) {
      this.notice = { tone: 'warn', text: '演示模式下不能手动盖印；先退出回放。' };
      this.renderAll();
      return;
    }
    const plateId = this.state.selectedPlateId;
    const ink = this.state.selectedInk;
    const outcome = applyStamp(this.state, plateId, ink);
    if (outcome.ok) {
      this.notice = {
        tone: 'ok',
        text: `盖下 ${outcome.plan.plateName} · ${PALETTE[ink].name}：接触 ${outcome.plan.inkCost} 格，耗墨 ${outcome.plan.inkCost}，剩 ${this.state.ink}。`,
      };
      this.checked = false;
      const result = validate(this.state);
      if (result.solved) {
        this.checked = true;
        this.notice = {
          tone: 'ok',
          text: `样图完成！剩余墨 ${this.state.ink} 格。可继续预览，或点“检查样图”复核。`,
        };
      }
    } else {
      this.notice = { tone: 'warn', text: outcome.message };
    }
    this.renderAll();
  }

  private check(): void {
    const result = validate(this.state);
    this.checked = true;
    if (result.solved) {
      this.notice = { tone: 'ok', text: `检查通过：与样图一致，剩余墨 ${this.state.ink} 格。` };
    } else {
      const parts: string[] = [];
      if (result.extraInk.length) {
        parts.push(`多墨：${result.extraInk.map((i) => `(${i.key})`).join('')}`);
      }
      const bad = result.issues.filter((i) => i.type !== 'extra-ink');
      if (bad.length) parts.push(`缺墨/错色：${bad.map((i) => `(${i.key})`).join('')}`);
      this.notice = { tone: 'warn', text: `与样图不符 — ${parts.join('；') || '未知问题'}` };
    }
    this.renderAll();
  }

  private reset(): void {
    this.stopDemo();
    this.state = newGameState(this.level);
    this.checked = false;
    this.hover = null;
    this.notice = { tone: 'info', text: '纸板和墨量已重置。' };
    this.demo = null;
    this.renderAll();
  }

  private draw(): void {
    const plan = this.currentPlan();
    const result = this.checked ? validate(this.state) : null;
    drawBoard(this.canvas, {
      level: this.level,
      board: this.state.board,
      masks: this.state.masks,
      plan,
      issueKeys: result?.issues.map((issue) => issue.key) ?? [],
      extraInkKeys: result?.extraInk.map((issue) => issue.key) ?? [],
      hover: this.hover,
      showTargets: true,
      showPreview: this.previewOn,
    });
  }

  private renderAll(): void {
    const name = $<HTMLElement>('level-name');
    const brief = $<HTMLElement>('level-brief');
    name.textContent = this.level.name;
    brief.textContent = this.level.brief;

    const top = $<HTMLElement>('top-status');
    top.innerHTML = `<span class="stat"><em>墨</em><strong>${this.state.ink}</strong><i>/${this.level.inkStart}</i></span><span class="stat"><em>挡墨</em><strong>${this.state.masks.length}</strong><i>/${this.level.maskQuota}</i></span><span class="stat"><em>盖印</em><strong>${this.state.stamps.length}</strong></span>`;

    this.draw();
    this.renderNotice();
    this.renderPanel();
    this.renderInspector();
    this.renderDock();
    this.renderDemoBanner();
    this.renderScriptDoc();
  }

  private renderNotice(): void {
    const el = $<HTMLElement>('notice');
    if (!this.notice) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    el.className = `notice notice-${this.notice.tone}`;
    el.textContent = this.notice.text;
  }

  private renderPanel(): void {
    const panel = $<HTMLElement>('panel');
    panel.innerHTML = '';
    const plan = this.currentPlan();

    // Ink picker
    const inkCard = document.createElement('section');
    inkCard.className = 'card';
    inkCard.innerHTML = `<h2>印墨</h2>`;
    const inkList = document.createElement('div');
    inkList.className = 'ink-list';
    for (const ink of this.level.inks) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `ink-chip${this.state.selectedInk === ink ? ' is-active' : ''}`;
      button.style.setProperty('--ink', PALETTE[ink].hex);
      button.innerHTML = `<span class="dot"></span><span>${PALETTE[ink].name}</span>`;
      button.addEventListener('click', () => {
        selectInk(this.state, ink);
        this.checked = false;
        this.renderAll();
      });
      inkList.appendChild(button);
    }
    inkCard.appendChild(inkList);
    panel.appendChild(inkCard);

    // Plates
    const plateCard = document.createElement('section');
    plateCard.className = 'card';
    plateCard.innerHTML = `<h2>模板</h2>`;
    const plateList = document.createElement('div');
    plateList.className = 'plate-list';
    for (const plate of this.level.plates) {
      const or = this.state.orientations[plate.id];
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `plate-card${plate.id === this.state.selectedPlateId ? ' is-active' : ''}`;
      item.innerHTML = `
        <span class="plate-preview">${plateThumb(plate.holes, plate.size, or.rotation, or.flipped)}</span>
        <span class="plate-meta">
          <strong>${plate.name}</strong>
          <em>${plateOrientationText(or.rotation, or.flipped)}</em>
          <small>${plate.hint ?? ''}</small>
        </span>`;
      item.addEventListener('click', () => {
        selectPlate(this.state, plate.id);
        this.checked = false;
        this.renderAll();
      });
      plateList.appendChild(item);
    }
    plateCard.appendChild(plateList);
    panel.appendChild(plateCard);

    // Plan summary
    const planCard = document.createElement('section');
    planCard.className = 'card plan-card';
    planCard.innerHTML = `<h2>${this.demo ? '当前演示步骤' : '本次预览'}</h2>`;
    if (this.demo) {
      const step = this.demo.cursor < 0 ? null : this.demo.run.steps[this.demo.cursor];
      planCard.innerHTML += step
        ? `<p class="plan-line"><strong>${step.ok ? '✓' : '✗'} ${step.label}</strong></p>
           <p class="plan-line">${step.detail}</p>
           <p class="plan-line muted">演示只读纸面快照，不会改动你的棋盘。</p>`
        : `<p class="muted">演示处于起始画面，点“下一步”开始回放。</p>`;
    } else if (!plan) {
      planCard.innerHTML += `<p class="muted">预览已关闭；仍可盖印，但看不到落点。</p>`;
    } else {
      const reserved = plan.reservedHits;
      planCard.innerHTML += `
        <div class="plan-grid">
          <div><em>接触格</em><strong>${plan.inkCost}</strong></div>
          <div><em>剩余墨</em><strong>${this.state.ink}</strong></div>
          <div><em>出界孔</em><strong>${plan.outOfBounds.length}</strong></div>
          <div><em>挡墨孔</em><strong>${plan.blocked.length}</strong></div>
        </div>
        <p class="plan-line">落点：${plan.prints.map((p) => `(${p.key})`).join(' ') || '无'}</p>
        ${
          reserved.length
            ? `<p class="plan-warn">会碰到保留格：${reserved.map((k) => `(${k})`).join(' ')}——盖下后检查会判多墨。</p>`
            : '<p class="plan-ok">不碰保留格。</p>'
        }
        <p class="plan-cost ${plan.affordable ? '' : 'is-short'}">${
          plan.affordable
            ? `墨量足够：${plan.inkCost} ≤ ${this.state.ink}`
            : `墨量不足：需 ${plan.inkCost}，只有 ${this.state.ink}——盖下会整次被拒`
        }</p>`;
    }
    panel.appendChild(planCard);
  }

  private renderInspector(): void {
    const el = $<HTMLElement>('inspector');
    el.innerHTML = '';
    const heading = document.createElement('h2');
    heading.textContent = '叠色与诊断';
    el.appendChild(heading);

    const stamps = document.createElement('div');
    stamps.className = 'stamp-log';
    if (this.state.stamps.length === 0) {
      stamps.innerHTML = `<p class="muted">还没有盖印。每次盖印都会在这里留下一整条记录，撤回时一并返还墨量。</p>`;
    } else {
      for (const stamp of this.state.stamps.slice().reverse()) {
        const row = document.createElement('div');
        row.className = 'stamp-row';
        row.innerHTML = `
          <span class="stamp-no">#${stamp.id}</span>
          <span class="stamp-name">${stamp.plateName}</span>
          <span class="ink-tag" style="--ink:${PALETTE[stamp.ink].hex}">${PALETTE[stamp.ink].name}</span>
          <span class="stamp-cells">${stamp.printedCells.length} 格 · 耗 ${stamp.cost}</span>
          ${stamp.reservedHits.length ? `<span class="stamp-danger">碰保留 ${stamp.reservedHits.map((k) => `(${k})`).join('')}</span>` : ''}`;
        stamps.appendChild(row);
      }
    }
    el.appendChild(stamps);

    const hoverInfo = document.createElement('div');
    hoverInfo.className = 'layer-card';
    if (!this.hover) {
      hoverInfo.innerHTML = `<p class="muted">把指针移到棋盘上，查看该格的每一层墨来自哪一次盖印。</p>`;
    } else {
      const { row, col } = this.hover;
      const layers = layersAt(this.state, row, col);
      const final = this.state.board[row][col];
      const target = this.level.target.goal[`${row},${col}`];
      const clean = this.level.target.keepClean.includes(`${row},${col}`);
      hoverInfo.innerHTML = `
        <h3>格 (${row},${col}) <span class="final-chip" style="--ink:${final ? PALETTE[final].hex : 'transparent'}">${final ? PALETTE[final].name : '未上墨'}</span></h3>
        ${
          target
            ? `<p class="target-line">样图要求：<b style="color:${PALETTE[target].hex}">${PALETTE[target].name}</b> ${final === target ? '<span class="pill ok">已达</span>' : '<span class="pill bad">未达</span>'}</p>`
            : clean
              ? '<p class="target-line">样图要求：<b>保持空白</b></p>'
              : '<p class="muted">样图不约束这一格。</p>'
        }
        <ol class="layer-list">
          ${
            layers.length
              ? layers
                  .map(
                    (layer) =>
                      `<li><span class="stamp-no">#${layer.stamp}</span> ${layer.plateName} · <span style="color:${PALETTE[layer.ink].hex}">${PALETTE[layer.ink].name}</span>：${layer.from ? PALETTE[layer.from].name : '空白'} → ${PALETTE[layer.to].name}</li>`,
                  )
                  .join('')
              : '<li class="muted">这一格仍保持空白。</li>'
          }
        </ol>`;
    }
    el.appendChild(hoverInfo);

    const overlay = document.createElement('div');
    overlay.className = 'overprint-card';
    overlay.innerHTML = `<h3>叠色关系（先印 → 后印）</h3>${overprintTable(this.level)}`;
    el.appendChild(overlay);

    const checkButton = document.createElement('button');
    checkButton.type = 'button';
    checkButton.className = 'primary';
    checkButton.textContent = '检查样图（不耗墨）';
    checkButton.addEventListener('click', () => this.check());
    el.appendChild(checkButton);

    if (this.checked) {
      const result = validate(this.state);
      const summary = document.createElement('div');
      summary.className = 'check-summary';
      summary.innerHTML = result.solved
        ? `<p class="pill ok">通过</p>`
        : `<p class="pill bad">${result.issues.length} 格不符</p>
           <p>${result.extraInk.length ? `多墨：${result.extraInk.map((i) => `(${i.key})`).join('')}` : '没有多墨格。'}</p>`;
      el.appendChild(summary);
    }
  }

  private renderDock(): void {
    const dock = $<HTMLElement>('dock');
    dock.innerHTML = '';
    const group = (title: string, buttons: HTMLElement[], hint?: string): HTMLElement => {
      const box = document.createElement('div');
      box.className = 'dock-group';
      box.innerHTML = `<em>${title}</em>`;
      const row = document.createElement('div');
      row.className = 'dock-buttons';
      buttons.forEach((button) => row.appendChild(button));
      box.appendChild(row);
      if (hint) {
        const note = document.createElement('small');
        note.className = 'dock-hint';
        note.textContent = hint;
        box.appendChild(note);
      }
      return box;
    };
    const button = (
      text: string,
      onClick: () => void,
      opts: { primary?: boolean; short?: boolean; disabled?: boolean } = {},
    ): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.className = `${opts.primary ? 'primary' : ''}${opts.short ? ' short' : ''}`.trim();
      b.disabled = !!opts.disabled;
      b.addEventListener('click', onClick);
      return b;
    };

    const orientation = this.state.orientations[this.state.selectedPlateId];
    dock.appendChild(
      group('模板', [
        button('转动 90° (R)', () => this.rotate()),
        button(`翻面 (F)${orientation.flipped ? ' · 当前翻面' : ''}`, () => this.flip()),
        button(`预览 ${this.previewOn ? '开' : '关'} (P)`, () => {
          this.previewOn = !this.previewOn;
          this.renderAll();
        }),
      ]),
    );

    dock.appendChild(
      group(
        '挡墨',
        [
          button('收回全部挡墨', () => {
            this.state.masks = [];
            this.checked = false;
            this.notice = { tone: 'info', text: '挡墨纸已全部收回（不耗墨）。' };
            this.renderAll();
          }, { disabled: this.state.masks.length === 0 || !!this.demo }),
        ],
        `直接点纸面格放/撤挡墨（${this.state.masks.length}/${this.level.maskQuota} 张）· 不耗墨`,
      ),
    );

    dock.appendChild(
      group('落印', [
        button(
          `盖印 ${this.state.selectedInk ? PALETTE[this.state.selectedInk].name : ''} (Enter)`,
          () => this.stamp(),
          { primary: true, disabled: !!this.demo },
        ),
        button(`撤回整次 (Z)`, () => this.undo(), { disabled: !canUndo(this.state) || !!this.demo }),
      ]),
    );

    dock.appendChild(
      group('演示', [
        button('回放操作串', () => this.startDemo(), { disabled: !!this.demo }),
        button('上一步', () => this.demoStep(-1), { disabled: !this.demo }),
        button('下一步', () => this.demoStep(1), { disabled: !this.demo }),
        button('退出演示', () => this.stopDemo(), { disabled: !this.demo }),
        button('重置本关', () => this.reset(), { disabled: !!this.demo }),
      ]),
    );
  }

  private renderScriptDoc(): void {
    const el = $<HTMLElement>('script-doc');
    el.innerHTML = '';
    const script = scriptForLevel(this.levelId);
    const header = document.createElement('div');
    header.className = 'script-head';
    header.innerHTML = `<h2>${script.title}</h2><p>${script.summary}</p>`;
    el.appendChild(header);

    const list = document.createElement('ol');
    list.className = 'script-steps';
    const steps = this.demo ? this.demo.run.steps : runScript(newGameState(this.level), script.ops).steps;
    for (const step of steps) {
      const li = document.createElement('li');
      li.className = `script-step${step.ok ? '' : ' is-fail'}${this.demo && this.demo.cursor === step.index ? ' is-current' : ''}`;
      li.innerHTML = `<span class="step-no">${step.index + 1}</span><span class="step-text"><strong>${step.label}</strong><br><small>${step.detail}</small></span>`;
      list.appendChild(li);
    }
    el.appendChild(list);

    const hint = document.createElement('p');
    hint.className = 'muted script-hint';
    hint.textContent =
      '操作串每一步都带预期值（墨量、落点、出界、保留格、校验结果），canonical 版本见 tests/engine.test.ts；上面的回放直接复用同一份数据。';
    el.appendChild(hint);
  }

  private renderDemoBanner(): void {
    const el = $<HTMLElement>('demo-banner');
    if (!this.demo) {
      el.hidden = true;
      el.innerHTML = '';
      $<HTMLCanvasElement>('board').classList.remove('is-demo');
      return;
    }
    el.hidden = false;
    const step = this.demo.cursor < 0 ? null : this.demo.run.steps[this.demo.cursor];
    const title = this.demo.run.steps.length;
    el.innerHTML = `
      <strong>演示中 · ${this.demo.cursor < 0 ? '起始画面' : `第 ${this.demo.cursor + 1}/${title} 步`}</strong>
      <span>${step ? `${step.ok ? '✓' : '✗'} ${step.label}` : '点击“下一步”逐步回放。'}</span>
      ${step ? `<small>${step.detail}</small>` : ''}`;
    const canvas = $<HTMLCanvasElement>('board');
    canvas.classList.add('is-demo');
  }

  private replayDemo(cursor: number): void {
    if (!this.demo) return;
    this.demo.cursor = cursor;
    const step = cursor < 0 ? null : this.demo.run.steps[cursor];
    const snap = cursor < 0 ? this.demo.run.initial : step!.snapshot;
    const fresh = newGameState(this.level);
    this.state = {
      ...fresh,
      board: snap.board.map((row) => row.slice()),
      ink: snap.ink,
      masks: snap.masks.slice(),
      orientations: structuredClone(snap.orientations),
      layers: structuredClone(snap.layers),
      stamps: structuredClone(snap.stamps),
      selectedPlateId: snap.selectedPlateId,
      selectedInk: snap.selectedInk,
    };
    this.checked = step?.kind === 'check';
    this.notice = step
      ? { tone: step.ok ? 'ok' : 'warn', text: `${step.label}：${step.detail}` }
      : { tone: 'info', text: '演示已回到起始画面。' };
    this.renderAll();
  }

  private startDemo(): void {
    if (this.demo) return;
    const script = scriptForLevel(this.levelId);
    const run = runScript(newGameState(this.level), script.ops);
    this.demo = {
      run,
      cursor: -1,
      before: { snapshot: snapshotOf(this.state), checked: this.checked, notice: this.notice },
    };
    this.replayDemo(-1);
  }

  private demoStep(direction: 1 | -1): void {
    if (!this.demo) return;
    const next = Math.min(this.demo.run.steps.length - 1, Math.max(-1, this.demo.cursor + direction));
    this.replayDemo(next);
  }

  private restoreSnapshot(snap: AppSnapshot): void {
    const fresh = newGameState(this.level);
    this.state = {
      ...fresh,
      board: snap.board.map((row) => row.slice()),
      ink: snap.ink,
      masks: snap.masks.slice(),
      orientations: structuredClone(snap.orientations),
      layers: structuredClone(snap.layers),
      stamps: structuredClone(snap.stamps),
      undoStack: snap.undoStack.map((item) => structuredClone(item)),
      stampSeq: snap.stampSeq,
      selectedPlateId: snap.selectedPlateId,
      selectedInk: snap.selectedInk,
    };
  }

  private stopDemo(): void {
    if (!this.demo) return;
    const { snapshot, checked, notice } = this.demo.before;
    this.restoreSnapshot(snapshot);
    this.checked = checked;
    this.notice = notice ?? { tone: 'info', text: '已退出演示，棋盘恢复到演示前的状态。' };
    this.demo = null;
    this.renderAll();
  }
}

const plateThumb = (
  holes: ReadonlyArray<readonly [number, number]>,
  size: number,
  rotation: number,
  flipped: boolean,
): string => {
  const cells: string[] = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      let rr = r;
      let cc = c;
      if (flipped) cc = size - 1 - cc;
      for (let i = 0; i < rotation; i += 1) {
        const nr = cc;
        const nc = size - 1 - rr;
        rr = nr;
        cc = nc;
      }
      const isHole = holes.some(([hr, hc]) => hr === rr && hc === cc);
      cells.push(`<i class="${isHole ? 'hole' : 'solid'}" style="--n:${size}"></i>`);
    }
  }
  return `<span class="thumb-grid" style="--size:${size}">${cells.join('')}</span>`;
};

const plateOrientationText = (rotation: number, flipped: boolean): string =>
  `${flipped ? '翻面' : '正面'} · ${rotation * 90}°`;

const overprintTable = (level: LevelDef): string => {
  const heads = level.inks.map((ink) => `<th><span style="color:${PALETTE[ink].hex}">${PALETTE[ink].name}</span></th>`).join('');
  const rows = level.inks
    .map((existing) => {
      const cells = level.inks
        .map((ink) => {
          const to = existing === ink ? existing : level.overprint[existing]?.[ink];
          return to
            ? `<td><span class="ov-dot" style="background:${PALETTE[to].hex}"></span>${PALETTE[to].name}</td>`
            : '<td class="ov-none">—</td>';
        })
        .join('');
      return `<tr><th><span class="ov-dot" style="background:${PALETTE[existing].hex}"></span>${PALETTE[existing].name}</th>${cells}</tr>`;
    })
    .join('');
  return `<table class="ov-table"><thead><tr><th class="ov-corner">纸上已有 ↓ / 再印 →</th>${heads}</tr></thead><tbody>${rows}</tbody></table>`;
};

const snapshotOf = (state: GameState): AppSnapshot => ({
  board: state.board.map((row) => row.slice()),
  ink: state.ink,
  masks: state.masks.slice(),
  orientations: structuredClone(state.orientations),
  layers: structuredClone(state.layers),
  stamps: structuredClone(state.stamps),
  undoStack: state.undoStack.map((snap) => structuredClone(snap)),
  stampSeq: state.stampSeq,
  selectedPlateId: state.selectedPlateId,
  selectedInk: state.selectedInk,
});

new App();
