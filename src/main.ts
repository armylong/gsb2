import './style.css';
import { Controller } from './controller';
import { PUZZLES } from './puzzles';

function must<T>(el: T | null, name: string): T {
  if (!el) throw new Error(`页面结构缺失:${name}`);
  return el;
}

const canvas = must(document.querySelector<HTMLCanvasElement>('#board'), '#board');
const statusEl = must(document.querySelector<HTMLDivElement>('#status'), '#status');
const goalEl = must(document.querySelector<HTMLDivElement>('#goal-banner'), '#goal-banner');
const descEl = must(document.querySelector<HTMLParagraphElement>('#puzzle-desc'), '#puzzle-desc');
const selectEl = must(document.querySelector<HTMLSelectElement>('#puzzle-select'), '#puzzle-select');

for (const p of PUZZLES) {
  const opt = document.createElement('option');
  opt.value = p.id;
  opt.textContent = p.name;
  selectEl.appendChild(opt);
}

let controller: Controller | null = null;

function setStatus(text: string, tone: 'info' | 'ok' | 'warn' | 'error'): void {
  statusEl.textContent = text;
  statusEl.dataset.tone = tone;
}

function loadPuzzle(id: string): void {
  const puzzle = PUZZLES.find((p) => p.id === id) ?? PUZZLES[0];
  controller?.destroy();
  descEl.textContent = puzzle.description;
  goalEl.textContent = '';
  goalEl.classList.remove('done');
  setStatus('拖动托盘抽出/收回;点长杯转向;点托盘查看是谁挡住了它', 'info');
  controller = new Controller(canvas, puzzle, {
    onStatus: setStatus,
    onHistory: (canUndo) => {
      const btn = document.querySelector<HTMLButtonElement>('#btn-undo');
      if (btn) btn.disabled = !canUndo;
    },
    onGoal: (done) => {
      goalEl.textContent = done ? '🎉 目标达成' : '';
      goalEl.classList.toggle('done', done);
    },
  });
}

selectEl.addEventListener('change', () => loadPuzzle(selectEl.value));
document.querySelector<HTMLButtonElement>('#btn-undo')?.addEventListener('click', () => controller?.undo());
document.querySelector<HTMLButtonElement>('#btn-reset')?.addEventListener('click', () => controller?.reset());
document.querySelector<HTMLButtonElement>('#btn-check')?.addEventListener('click', () => controller?.checkLegal());
document.querySelector<HTMLButtonElement>('#btn-hint')?.addEventListener('click', () => controller?.hint());

loadPuzzle(PUZZLES[0].id);
