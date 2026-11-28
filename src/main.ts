import { BoardRenderer, type RenderModel } from "./board";
import type { Direction } from "./engine";
import { LEVELS, getLevel, type Level } from "./levels";
import { explainBeat, PlanRunner, planLabel, pullLabel, type StepOutcome } from "./plan";
import { runPlan } from "./session";

const SPEED_MS = [2400, 1800, 1200, 900, 650, 500];

const speedToMs = (value: number): number =>
  SPEED_MS[Math.max(0, Math.min(SPEED_MS.length - 1, Math.round(value) - 1))] ?? 1200;

interface Notice {
  text: string;
  tone: "warn" | "ok" | "info";
}

class App {
  private readonly renderer: BoardRenderer;
  private level: Level;
  private runner: PlanRunner;
  private history: StepOutcome[] = [];
  private playing = false;
  private playTimer: number | null = null;
  private speed = 3;
  private notice: Notice | null = null;

  constructor() {
    const canvas = document.getElementById("board");
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error("找不到画布");
    this.renderer = new BoardRenderer(canvas);
    this.level = LEVELS[0] ?? getLevel("platform-bell");
    this.runner = new PlanRunner(this.level);
    this.bindChrome();
    this.bindKeys();
    this.selectLevel(this.level.id);
    this.loop(0);
  }

  private loop = (now: number): void => {
    const model: RenderModel = {
      level: this.level,
      state: this.runner.session.state,
      editor: this.runner.editor,
      time: now,
    };
    this.renderer.draw(model);
    window.requestAnimationFrame(this.loop);
  };

  private bindChrome(): void {
    const levelSwitch = document.getElementById("level-switch");
    if (levelSwitch) {
      for (const level of LEVELS) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "level-tab";
        button.dataset.levelId = level.id;
        button.textContent = level.name;
        button.setAttribute("role", "tab");
        button.addEventListener("click", () => {
          this.stopPlayback();
          this.selectLevel(level.id);
        });
        levelSwitch.appendChild(button);
      }
    }

    document.getElementById("clear-stage")?.addEventListener("click", () => {
      this.runner.clearEditor();
      this.afterChange();
    });

    document.getElementById("play-btn")?.addEventListener("click", () => this.togglePlay());
    document.getElementById("step-btn")?.addEventListener("click", () => this.stepBeat());
    document.getElementById("undo-btn")?.addEventListener("click", () => this.undo());
    document.getElementById("reset-btn")?.addEventListener("click", () => this.reset());
    document.getElementById("append-btn")?.addEventListener("click", () => {
      this.runner.appendEditor();
      this.afterChange();
    });
    document.getElementById("empty-btn")?.addEventListener("click", () => {
      this.runner.appendEmptyBeat();
      this.afterChange();
    });
    document.getElementById("drop-btn")?.addEventListener("click", () => {
      this.runner.removeLastFuture();
      this.afterChange();
    });
    document.getElementById("demo-btn")?.addEventListener("click", () => this.loadDemo());
    document.getElementById("verify-btn")?.addEventListener("click", () => this.verifyPlan());

    const speedInput = document.getElementById("speed");
    if (speedInput instanceof HTMLInputElement) {
      this.speed = Number(speedInput.value);
      speedInput.addEventListener("input", () => {
        this.speed = Number(speedInput.value);
        this.updateSpeedLabel();
        if (this.playing) this.scheduleNext();
      });
    }
    this.updateSpeedLabel();
  }

  private bindKeys(): void {
    window.addEventListener("keydown", (event) => {
      if (event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLElement && /input|textarea|select/i.test(target.tagName)) return;
      if (event.key === " ") {
        event.preventDefault();
        this.togglePlay();
      } else if (event.key === "Enter") {
        event.preventDefault();
        this.stepBeat();
      } else if (event.key.toLowerCase() === "z" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        this.undo();
      } else if (
        (event.key.toLowerCase() === "r" || event.key === "R") &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        this.reset();
      } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        event.preventDefault();
        const dir: Direction = event.key === "ArrowRight" ? 1 : -1;
        const leverId = this.nextLeverToFocus();
        if (leverId) {
          this.runner.setStage(leverId, dir);
          this.afterChange();
        }
      }
    });
  }

  private nextLeverToFocus(): string | null {
    for (const lever of this.level.levers) {
      if (this.runner.editor[lever.id] === null) return lever.id;
    }
    return this.level.levers[0]?.id ?? null;
  }

  private selectLevel(id: string): void {
    this.stopPlayback();
    this.level = getLevel(id);
    this.runner = new PlanRunner(this.level);
    this.history = [];
    this.notice = null;
    for (const tab of document.querySelectorAll<HTMLButtonElement>(".level-tab")) {
      tab.setAttribute("aria-selected", tab.dataset.levelId === id ? "true" : "false");
    }
    const hint = document.getElementById("hint");
    if (hint) hint.textContent = this.level.hint;
    const hintCard = document.getElementById("hint-card");
    if (hintCard instanceof HTMLDetailsElement) hintCard.open = false;
    this.buildLeverControls();
    this.afterChange();
  }

  private buildLeverControls(): void {
    const container = document.getElementById("lever-controls");
    if (!container) return;
    container.innerHTML = "";
    for (const lever of this.level.levers) {
      const row = document.createElement("div");
      row.className = "lever-row";

      const name = document.createElement("div");
      name.className = "lever-name";
      const strong = document.createElement("strong");
      strong.textContent = lever.label;
      const span = document.createElement("span");
      const destinations = lever.flaps
        .map((flap) => {
          const spec = this.level.flaps.find((candidate) => candidate.id === flap.flapId);
          const invert = flap.invertDirection ? "（反送）" : "";
          return `${spec?.label ?? flap.flapId}${invert}`;
        })
        .join(" · ");
      span.textContent = destinations;
      name.append(strong, span);

      const buttons = document.createElement("div");
      buttons.className = "lever-buttons";
      for (const dir of [-1, 1] as const) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "dir-btn";
        button.dataset.leverId = lever.id;
        button.dataset.dir = String(dir);
        button.textContent = dir === -1 ? "←" : "→";
        button.title = `${lever.label} ${dir === -1 ? "反拨" : "正拨"}（本拍登记）`;
        button.setAttribute("aria-pressed", "false");
        button.addEventListener("click", () => {
          this.runner.stage(lever.id, dir);
          this.afterChange();
        });
        buttons.appendChild(button);
      }

      row.append(name, buttons);
      container.appendChild(row);
    }
  }

  private togglePlay(): void {
    if (this.playing) {
      this.stopPlayback();
      this.afterChange();
      return;
    }
    if (this.runner.won) return;
    if (!this.runner.nextBeat) {
      this.setNotice("计划表是空的。先在左边扳杆暂存一拍，或者用「＋ 空拍」让牌继续转。", "warn");
      this.afterChange();
      return;
    }
    this.playing = true;
    this.notice = null;
    this.afterChange();
    this.scheduleNext(0);
  }

  private scheduleNext(delay = speedToMs(this.speed)): void {
    if (this.playTimer !== null) window.clearTimeout(this.playTimer);
    this.playTimer = window.setTimeout(() => {
      this.playTimer = null;
      if (!this.playing) return;
      const outcome = this.runner.step();
      if (outcome) this.recordOutcome(outcome);
      this.afterChange();
      if (this.runner.won || !this.runner.nextBeat) {
        this.finishPlayback();
        return;
      }
      this.scheduleNext();
    }, delay);
  }

  private finishPlayback(): void {
    this.playing = false;
    if (this.playTimer !== null) {
      window.clearTimeout(this.playTimer);
      this.playTimer = null;
    }
    if (!this.runner.won && !this.notice) {
      this.setNotice(
        "计划已经走完，还没过关。撤一步看看，或者在「这一拍扳什么」里接着暂存新的动作。",
        "warn",
      );
    }
    this.afterChange();
  }

  private stopPlayback(): void {
    this.playing = false;
    if (this.playTimer !== null) window.clearTimeout(this.playTimer);
    this.playTimer = null;
  }

  private stepBeat(): void {
    if (this.playing) this.stopPlayback();
    if (this.runner.won) {
      this.setNotice("本关已经过关。用「撤销」或「重置」再试。", "ok");
      this.afterChange();
      return;
    }
    if (!this.runner.nextBeat) {
      this.setNotice("计划表是空的：先扳杆暂存动作，或加一个空拍。", "warn");
      this.afterChange();
      return;
    }
    const outcome = this.runner.step();
    if (outcome) this.recordOutcome(outcome);
    this.afterChange();
  }

  private recordOutcome(outcome: StepOutcome): void {
    this.history.push(outcome);
    if (outcome.won) {
      this.notice = {
        text: `第 ${outcome.state.tick} 拍同拍停稳：三块牌都在目标图案，等待位已清空。`,
        tone: "ok",
      };
    } else if (this.notice?.tone === "ok") {
      this.notice = null;
    }
  }

  private undo(): void {
    if (this.playing) this.stopPlayback();
    const undone = this.runner.undo();
    if (!undone) {
      this.setNotice("没有可以撤销的回合。", "warn");
      this.afterChange();
      return;
    }
    this.history.pop();
    this.notice = null;
    this.afterChange();
  }

  private reset(): void {
    this.stopPlayback();
    this.runner.reset(true);
    this.history = [];
    this.notice = null;
    this.afterChange();
  }

  /** Loads the built-in reference plan; the player can then press 播放. */
  private loadDemo(): void {
    this.stopPlayback();
    this.history = [];
    this.notice = {
      text: `已载入本关的参考计划（${this.level.solution.length} 拍）。按「播放」逐拍证明它正好在最后一拍过关。`,
      tone: "info",
    };
    this.runner.loadPlan(this.level.solution, true);
    this.afterChange();
  }

  /**
   * Replays the current plan from scratch in a throwaway session and reports
   * the beat on which it wins. This is the "同一套动作会在同一拍过关" proof.
   */
  private verifyPlan(): void {
    const plan = this.runner.plan.slice();
    if (plan.length === 0) {
      this.setNotice("计划表是空的，没有可校验的动作。先扳几拍或载入参考计划。", "warn");
      this.afterChange();
      return;
    }
    const runs = [runPlan(this.level, plan), runPlan(this.level, plan), runPlan(this.level, plan)];
    const ticks = runs.map((run) => run.wonAtTick);
    const fingerprints = runs.map((run) => run.session.fingerprint());
    const consistent = new Set(ticks).size === 1 && new Set(fingerprints).size === 1;
    const won = ticks[0];
    if (!consistent) {
      this.setNotice("三次重放结果不一致——这在确定性引擎里不该发生，请检查计划。", "warn");
    } else if (won === null) {
      this.setNotice(
        `这套 ${plan.length} 拍的动作三次重放都没有过关。`,
        "warn",
      );
    } else {
      this.setNotice(
        `校验通过：同一套 ${plan.length} 拍动作，三次重放都在第 ${won} 拍过关，终局指纹一致。`,
        "ok",
      );
    }
    this.afterChange();
  }

  private setNotice(text: string, tone: "warn" | "ok" | "info"): void {
    this.notice = { text, tone };
  }

  private updateSpeedLabel(): void {
    const label = document.getElementById("speed-label");
    if (label) label.textContent = `每拍 ${(speedToMs(this.speed) / 1000).toFixed(1)} 秒`;
  }

  /** Repaints every DOM panel from the single source of truth. */
  private afterChange(): void {
    this.updateTicker();
    this.updateLeverButtons();
    this.updatePlan();
    this.updateLog();
    this.updateBanner();
    this.updateButtons();
  }

  private updateTicker(): void {
    const tick = this.runner.session.state.tick;
    const number = document.getElementById("tick-number");
    if (number) number.textContent = String(tick);
    const phase = document.getElementById("phase-line");
    if (!phase) return;
    const staged = this.level.levers.filter((lever) => this.runner.editor[lever.id] !== null);
    if (this.runner.won) {
      phase.textContent = `已过关 · 停在第 ${tick} 拍`;
    } else if (staged.length > 0) {
      const names = staged.map((lever) => lever.label).join("、");
      phase.textContent = `登记阶段 · 已暂存 ${names}；走一拍才会立刻生效`;
    } else {
      const turning = this.level.flaps.filter((flap) => {
        const state = this.runner.session.state.flaps[flap.id];
        return state && state.active !== null;
      });
      phase.textContent =
        turning.length > 0
          ? `登记阶段 · 空的；${turning.length} 块牌还在转`
          : "登记阶段 · 空的；三块牌都静止";
    }
  }

  private updateLeverButtons(): void {
    for (const button of document.querySelectorAll<HTMLButtonElement>(".dir-btn")) {
      const leverId = button.dataset.leverId ?? "";
      const dir = Number(button.dataset.dir) as Direction;
      const staged = this.runner.editor[leverId];
      button.setAttribute("aria-pressed", staged === dir ? "true" : "false");
      button.disabled = this.runner.won;
    }
    const note = document.getElementById("beat-note");
    if (!note) return;
    if (this.runner.won) {
      note.textContent = "拨杆已锁住。用「撤销」或「重置」再试，或换一关。";
      return;
    }
    const next = this.runner.nextBeat;
    if (!next) {
      note.textContent = "扳杆后按「走一拍」或「播放」，让动作进入传动。";
      return;
    }
    note.innerHTML = `下一拍将执行：<strong>${
      next.source === "planned" ? planLabel(this.level, next.beat) : "（你暂存的这一拍）"
    }</strong>`;
  }

  private updatePlan(): void {
    const list = document.getElementById("plan-list");
    if (!list) return;
    list.innerHTML = "";
    const executed = this.runner.executed;
    const plan = this.runner.plan;
    if (plan.length === 0) {
      const empty = document.createElement("li");
      empty.className = "plan-empty";
      empty.textContent = "计划表是空的。扳杆暂存一拍，或点「＋ 空拍」。";
      list.appendChild(empty);
    }
    plan.forEach((beat, index) => {
      const item = document.createElement("li");
      item.className = "plan-item";
      if (index < executed) item.classList.add("done");
      if (index === executed && !this.runner.won) item.classList.add("current");
      const idx = document.createElement("span");
      idx.className = "idx";
      idx.textContent = String(index + 1);
      const beats = document.createElement("span");
      beats.className = "beats";
      beats.textContent = planLabel(this.level, beat);
      const stamp = document.createElement("span");
      stamp.className = "stamp";
      if (index < executed) {
        const record = this.runner.session.records[index];
        stamp.textContent = record?.won ? `✓ 拍${record.tick}过关` : `拍${record?.tick ?? "?"}`;
        if (record?.won) item.classList.add("won");
      } else {
        stamp.textContent = "待走";
      }
      item.append(idx, beats, stamp);
      list.appendChild(item);
    });
    if (this.runner.hasEditor) {
      const item = document.createElement("li");
      item.className = "plan-item current";
      item.style.borderStyle = "dashed";
      const idx = document.createElement("span");
      idx.className = "idx";
      idx.textContent = "＋";
      const beats = document.createElement("span");
      beats.className = "beats";
      beats.textContent = planLabel(this.level, this.runner.nextBeat?.beat ?? {});
      const stamp = document.createElement("span");
      stamp.className = "stamp";
      stamp.textContent = "暂存中";
      item.append(idx, beats, stamp);
      list.appendChild(item);
    }
    const foot = document.getElementById("plan-foot");
    if (foot) {
      const remaining = plan.length - executed;
      foot.textContent =
        `${plan.length} 拍计划 · 已走 ${executed} 拍` +
        (remaining > 0 ? ` · 余 ${remaining} 拍` : " · 计划已走完") +
        (this.runner.won ? ` · 第 ${this.runner.session.state.winTick} 拍过关` : "");
    }
  }

  private updateLog(): void {
    const log = document.getElementById("log");
    const lastBeat = document.getElementById("last-beat");
    const tag = document.getElementById("last-beat-tag");
    if (!log || !lastBeat || !tag) return;
    log.innerHTML = "";
    const records = this.runner.session.records;
    const last = records[records.length - 1];
    if (!last) {
      lastBeat.innerHTML = '<div class="lb-note">还没有走过任何一拍。扳杆暂存后按「走一拍」。</div>';
      tag.textContent = "尚无记录";
    } else {
      const pills = last.pulls
        .map((pull) => {
          const cls = pull.result.ok ? "lb-pill" : "lb-pill bad";
          return `<span class="${cls}">${pullLabel(this.level, pull)}</span>`;
        })
        .join("");
      const source =
        last.pulls.length === 0
          ? "空拍：没有动作进入登记"
          : last.pulls.every((pull) => pull.result.ok)
            ? "全部登记成功"
            : "有动作被拒绝（看下方解说）";
      lastBeat.innerHTML =
        `<div class="lb-title">第 <em>${last.tick}</em> 拍 · ${source}${last.won ? " · 过关" : ""}</div>` +
        `<div class="lb-pills">${pills || '<span class="lb-pill">空拍</span>'}</div>`;
      tag.textContent = last.won ? `第 ${last.tick} 拍过关` : `刚走完第 ${last.tick} 拍`;
    }

    const entries = this.history.slice().reverse();
    if (entries.length === 0) {
      const p = document.createElement("p");
      p.className = "log-entry";
      p.textContent = "逐拍解说会出现在这里。";
      log.appendChild(p);
      return;
    }
    for (const outcome of entries) {
      const record = outcome.record;
      const item = document.createElement("li");
      item.className = "log-entry" + (record.won ? " won" : "");
      const head = document.createElement("div");
      head.className = "log-head";
      const title = document.createElement("span");
      title.className = "log-title";
      title.textContent = `第 ${record.tick} 拍`;
      const src = document.createElement("span");
      src.className = "log-src";
      src.textContent =
        outcome.source === "staged" ? "现场暂存" : record.pulls.length === 0 ? "空拍" : "计划表";
      head.append(title, src);
      item.appendChild(head);
      const lines = explainBeat(this.level, record, outcome.state);
      for (const line of lines) {
        const p = document.createElement("p");
        if (line.startsWith("判定")) p.className = "judge";
        p.textContent = line;
        item.appendChild(p);
      }
      log.appendChild(item);
    }
  }

  private updateBanner(): void {
    const banner = document.getElementById("banner");
    if (!banner) return;
    banner.className = "banner";
    if (this.runner.won) {
      const tick = this.runner.session.state.winTick ?? this.runner.session.state.tick;
      banner.classList.add("ok");
      banner.innerHTML =
        `<b>第 ${tick} 拍 · 同拍停稳</b>` +
        `三块牌同时停在目标图案，所有等待位都空了。` +
        `可以「撤销」回退一拍，或换一关。`;
      return;
    }
    if (this.notice) {
      if (this.notice.tone === "warn") banner.classList.add("warn");
      const title = this.notice.tone === "warn" ? "机台提示" : this.notice.tone === "info" ? "示范" : "校验";
      banner.innerHTML = `<span class="banner-title">${title}</span>${this.notice.text}`;
      return;
    }
    const next = this.runner.nextBeat;
    banner.innerHTML = next
      ? `<span class="banner-title">下一拍</span>${
          next.source === "planned"
            ? `将执行计划表第 ${next.index + 1} 拍：<b>${planLabel(this.level, next.beat)}</b>`
            : "将执行你刚暂存的这一拍"
        }`
      : `<span class="banner-title">现在可以做的</span>扳杆暂存一拍，或者用「＋ 空拍」让还在转的牌继续走。`;
  }

  private updateButtons(): void {
    const play = document.getElementById("play-btn") as HTMLButtonElement | null;
    if (play) {
      play.disabled = this.runner.won;
      const glyph = play.querySelector("span.glyph");
      const textNode = play.lastChild;
      if (glyph) glyph.textContent = this.playing ? "❚❚" : "▶";
      if (textNode && textNode.nodeType === Node.TEXT_NODE) {
        textNode.textContent = this.playing ? " 暂停" : " 播放";
      }
    }
    const step = document.getElementById("step-btn") as HTMLButtonElement | null;
    if (step) step.disabled = this.runner.won;
    const undo = document.getElementById("undo-btn") as HTMLButtonElement | null;
    if (undo) undo.disabled = !this.runner.canUndo;
    const drop = document.getElementById("drop-btn") as HTMLButtonElement | null;
    if (drop) drop.disabled = !this.runner.hasFuturePlan;
    const append = document.getElementById("append-btn") as HTMLButtonElement | null;
    if (append) append.disabled = !this.runner.hasEditor;
    const clear = document.getElementById("clear-stage") as HTMLButtonElement | null;
    if (clear) clear.disabled = !this.runner.hasEditor;
  }
}

new App();
