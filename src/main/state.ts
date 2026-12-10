/**
 * 主页面演示状态：摊位筛选、当前价签、角色权限、子窗体连接状态、攻击横幅。
 * 安全模式下角色只能是 clerk（消息无法修改）；漏洞模式的脆弱处理器可把它改成 admin。
 */
import { CATEGORIES, STALLS, initialTags } from '../shared/data';
import type { Mode, Role, TagPatch, TagView } from '../shared/types';

export interface ExploitBanner {
  id: string;
  tone: 'xss' | 'priv' | 'clobber' | 'chain';
  title: string;
  text: string;
}

type Listener = () => void;

export class DemoState {
  readonly stalls = STALLS;
  readonly categories = CATEGORIES;
  mode: Mode;
  query = '';
  category = '全部';
  selectedId = 'S001';
  tags: Record<string, TagView> = initialTags();
  role: Role = 'clerk';
  roleReason = '默认店员（可编辑本摊价签）';
  childConnected = false;
  popupOpen = false;
  banner: ExploitBanner | null = null;
  /** 攻击演练台最近一次运行状态（E2E 等待用） */
  labRunning = false;
  labDoneAt = 0;
  private listeners = new Set<Listener>();

  constructor(mode: Mode) {
    this.mode = mode;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    this.listeners.forEach((fn) => fn());
  }

  get selectedTag(): TagView {
    return this.tags[this.selectedId];
  }

  selectStall(id: string): boolean {
    if (!this.tags[id]) return false;
    this.selectedId = id;
    this.emit();
    return true;
  }

  setQuery(q: string) {
    this.query = q;
    this.emit();
  }

  setCategory(c: string) {
    this.category = c;
    this.emit();
  }

  /** 安全白名单补丁应用（数值/类型已在消息校验层保证；地址参数为字符串字段） */
  applyPatch(stallId: string, patch: TagPatch): TagView | undefined {
    const tag = this.tags[stallId];
    if (!tag) return undefined;
    const next: TagView = { ...tag, ...patch, stallId, updatedAt: Date.now() };
    // 价格兜底：任何途径进来都保持合法数值
    if (typeof next.price !== 'number' || !Number.isFinite(next.price) || next.price <= 0) {
      next.price = tag.price;
    }
    this.tags[stallId] = next;
    this.emit();
    return next;
  }

  /** 漏洞模式专用：全量写入（不挑字段），真实还原脆弱处理器 */
  applyUnsafePatch(stallId: string, patch: Record<string, unknown>): void {
    const tag = this.tags[stallId];
    if (!tag) return;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'stallId') continue;
      (tag as unknown as Record<string, unknown>)[k] = v;
    }
    tag.updatedAt = Date.now();
    this.emit();
  }

  setRole(role: Role, reason: string) {
    if (!['viewer', 'clerk', 'admin'].includes(role)) return;
    this.role = role;
    this.roleReason = reason;
    this.emit();
  }

  setChildConnected(v: boolean) {
    this.childConnected = v;
    this.emit();
  }

  setPopupOpen(v: boolean) {
    this.popupOpen = v;
    this.emit();
  }

  showBanner(b: ExploitBanner | null) {
    this.banner = b;
    this.emit();
  }

  /** 重置为干净的演示基线（演练台「复位」按钮 / 测试隔离用） */
  resetBaseline() {
    this.tags = initialTags();
    this.role = 'clerk';
    this.roleReason = '默认店员（可编辑本摊价签）';
    this.banner = null;
    this.selectedId = 'S001';
    this.query = '';
    this.category = '全部';
    this.emit();
  }

  /** 筛选后的摊位列表（中文子串匹配名称/品类/商品/产地/备注） */
  filteredStalls() {
    const q = this.query.trim().toLowerCase();
    return this.stalls.filter((s) => {
      if (this.category !== '全部' && s.category !== this.category) return false;
      if (!q) return true;
      const hay = `${s.name} ${s.category} ${s.product} ${s.origin} ${s.note} ${s.id}`.toLowerCase();
      return hay.includes(q);
    });
  }
}
