// 标记与备注的会话状态。所有标记以纸面坐标存储,与版本无关 ——
// 两版扫描方向、裁边再不同,同一处标记都能贴回原来的笔迹。
export interface Annotation {
  id: string;
  kind: 'point' | 'circle';
  x: number; y: number; r: number; // 纸面坐标
  text: string;                     // 已保存的备注
  saved: boolean;
}

type Listener = () => void;

const LS_KEY = 'scroll-review.annotations.v1';

class Store {
  annotations: Annotation[] = [];
  /** 未保存的备注草稿,按标记 id 留在原处;切换位置/版本/关闭对照都不丢 */
  drafts = new Map<string, string>();
  /** 当前选中的缺损 id 或标记 id */
  selected: string | null = null;
  editing: string | null = null;
  private listeners = new Set<Listener>();
  private seq = 1;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit() { for (const fn of this.listeners) fn(); }

  add(kind: 'point' | 'circle', x: number, y: number, r: number): Annotation {
    const a: Annotation = {
      id: `M${String(this.seq++).padStart(2, '0')}`,
      kind, x: Math.round(x), y: Math.round(y), r: Math.round(r),
      text: '', saved: false,
    };
    this.annotations.push(a);
    this.editing = a.id;
    this.selected = a.id;
    this.emit();
    return a;
  }

  setDraft(id: string, text: string) { this.drafts.set(id, text); this.emit(); }
  draftOf(a: Annotation): string { return this.drafts.get(a.id) ?? a.text; }

  save(id: string) {
    const a = this.annotations.find(v => v.id === id);
    if (!a) return;
    a.text = this.drafts.get(id) ?? a.text;
    a.saved = true;
    this.drafts.delete(id);
    this.persist();
    this.emit();
  }

  remove(id: string) {
    this.annotations = this.annotations.filter(v => v.id !== id);
    this.drafts.delete(id);
    if (this.selected === id) this.selected = null;
    if (this.editing === id) this.editing = null;
    this.persist();
    this.emit();
  }

  select(id: string | null) { this.selected = id; this.emit(); }

  private persist() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(this.annotations.filter(a => a.saved)));
    } catch { /* 隐私模式等场景下静默 */ }
  }
  load() {
    try {
      const raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      const arr = JSON.parse(raw) as Annotation[];
      for (const a of arr) this.annotations.push(a);
      this.seq = this.annotations.length + 1;
    } catch { /* 损坏数据忽略 */ }
  }
}

export const store = new Store();
