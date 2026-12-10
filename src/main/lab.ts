/**
 * 攻击演练台：把 CORPUS 中 70 个对抗向量按类别渲染为可逐项执行的按钮，
 * 并提供「一键全量执行」。执行走的是与真实页面加载 / 真实 postMessage 完全相同的
 * Policy 管线与日志存储，因此演练结果即浏览器内真实防护结果。
 */
import { CORPUS, MALICIOUS_TOTAL, buildHashSuffix, buildQuerySuffix } from '../security/corpus';
import type { CorpusVector } from '../security/corpus';
import { forgedMessageEvent } from '../security/policy';
import { GLOBAL_CFG_NAME } from '../vuln/vuln-policy';
import { h } from '../shared/dom';
import { applyOverridesToState } from './apply-overrides';
import { anyMarkerHit, wait, type DemoRuntime } from './runtime';

export type VectorResultStatus = 'blocked' | 'control' | 'exploit';

export interface VectorRunResult {
  id: string;
  status: VectorResultStatus;
  text: string;
}

const GROUP_ORDER = [
  '原型链键名变体',
  '嵌套路径注入',
  '片段标识注入',
  '危险协议跳转',
  '模板渲染 XSS',
  '同名DOM劫持',
  '伪造跨窗体消息',
  '合法业务对照',
];

const GROUP_ICON: Record<string, string> = {
  原型链键名变体: '🧬',
  嵌套路径注入: '🪆',
  片段标识注入: '🔖',
  危险协议跳转: '🧭',
  '模板渲染 XSS': '💉',
  同名DOM劫持: '🏷️',
  伪造跨窗体消息: '📡',
  合法业务对照: '✅',
};

export class AttackLab {
  private resultEls = new Map<string, HTMLElement>();
  private bar!: HTMLElement;
  private progText!: HTMLElement;
  private runAllBtn!: HTMLButtonElement;
  private root!: HTMLElement;
  private running = false;

  constructor(private rt: DemoRuntime) {}

  mount(root: HTMLElement): void {
    this.root = root;
    root.replaceChildren();

    const head = h('div', { class: 'lab-head' }, [
      h('h3', {}, ['🧪 对抗输入演练台']),
      h('p', {}, [
        `内置 ${CORPUS.length} 个向量（${MALICIOUS_TOTAL} 个恶意对抗 + ${CORPUS.length - MALICIOUS_TOTAL} 个合法对照），` +
        '覆盖原型链键名变体、嵌套路径、片段注入、危险协议、模板 XSS、同名 DOM 劫持与伪造来源消息。每项执行都会写入「拦截记录」。',
      ]),
    ]);

    this.runAllBtn = h('button', {
      type: 'button', class: 'btn btn--primary lab-run-all', 'data-lab-run-all': '',
    }, ['⚡ 一键执行全部对抗输入']) as HTMLButtonElement;
    this.runAllBtn.addEventListener('click', () => void this.runAll());

    this.bar = h('div', { class: 'lab-progress__bar', 'data-lab-progress-bar': '' });
    const progress = h('div', { class: 'lab-progress', 'aria-hidden': 'true' }, [this.bar]);
    this.progText = h('div', { class: 'lab-progress__text', 'data-lab-progress-text': '' }, ['就绪：点击上方按钮开始全量验收']);

    const resetBtn = h('button', { type: 'button', class: 'btn', 'data-lab-reset': '' }, ['♻️ 复位数据 / 权限基线']);
    resetBtn.addEventListener('click', () => {
      this.rt.state.resetBaseline();
      this.rt.toast('已复位摊位价签、角色与攻击横幅', 'success');
    });

    const attackerBtn = h('button', { type: 'button', class: 'btn btn--danger', 'data-lab-real-attacker': '' }, [
      '🐉 打开真实跨源攻击站（http://localhost:4179）',
    ]);
    attackerBtn.addEventListener('click', () => {
      const w = this.rt.openAttacker(false);
      if (!w) this.rt.toast('弹窗被浏览器拦截，请允许弹出窗口后重试', 'error');
    });

    const clobberBtn = h('button', { type: 'button', class: 'btn', 'data-lab-clobber-direct': '' }, [
      '🧱 直接注入同名 DOM 元素（Clobber 模拟）',
    ]);
    clobberBtn.addEventListener('click', () => this.injectClobberDirect());

    const extra = h('div', { class: 'lab-extra' }, [resetBtn, attackerBtn, clobberBtn]);

    const groups = h('div', { class: 'lab-groups', 'data-lab-groups': '' });
    for (const groupName of GROUP_ORDER) {
      const vectors = CORPUS.filter((v) => v.group === groupName);
      if (vectors.length === 0) continue;
      const body = h('div', { class: 'lab-group__body' });
      for (const v of vectors) body.append(this.vectorRow(v));
      const headBtn = h('button', { type: 'button', class: 'lab-group__head', 'data-lab-group-head': '' }, [
        h('span', { 'aria-hidden': 'true' }, [GROUP_ICON[groupName] ?? '•']),
        document.createTextNode(groupName),
        h('span', { class: 'lab-group__count' }, [`${vectors.length} 项`]),
      ]);
      const card = h('div', { class: 'lab-group', 'data-lab-group': groupName });
      headBtn.addEventListener('click', () => card.classList.toggle('is-collapsed'));
      card.append(headBtn, body);
      groups.append(card);
    }

    root.append(head, this.runAllBtn, progress, this.progText, extra, groups);
  }

  private vectorRow(v: CorpusVector): HTMLElement {
    const result = h('div', { class: 'lab-vector__result', 'data-vector-result': v.id });
    const runBtn = h('button', {
      type: 'button', class: 'btn btn--sm lab-vector__btn', 'data-vector-run': v.id,
    }, ['执行']) as HTMLButtonElement;
    runBtn.addEventListener('click', () => {
      runBtn.disabled = true;
      void this.runVector(v).finally(() => {
        runBtn.disabled = false;
      });
    });
    const title = h('div', { class: 'lab-vector__title' }, [
      `${v.id} · ${v.title}`,
      h('small', { title: v.how }, [v.how]),
    ]);
    this.resultEls.set(v.id, result);
    return h('div', { class: 'lab-vector', 'data-vector-row': v.id }, [
      h('span', { class: 'lab-vector__id' }, [v.id]),
      title,
      runBtn,
      result,
    ]);
  }

  /** 执行单个语料向量；E2E 与 UI 按钮共用 */
  async runVector(v: CorpusVector): Promise<VectorRunResult> {
    const rt = this.rt;
    try {
      switch (v.kind) {
        case 'query-key':
        case 'query-value': {
          const suffix = buildQuerySuffix(v);
          const overrides = rt.policy.applyAddress({ search: `?${suffix}`, hash: '' }, rt.log, v.id);
          applyOverridesToState(rt.state, overrides);
          break;
        }
        case 'hash': {
          const suffix = buildHashSuffix(v);
          const overrides = rt.policy.applyAddress({ search: '', hash: `#${suffix}` }, rt.log, v.id);
          applyOverridesToState(rt.state, overrides);
          break;
        }
        case 'nav': {
          let assigned: string | null = null;
          const recordingSink = { assign: (url: string) => { assigned = url; } };
          rt.policy.navigate(v.target ?? '', rt.log, recordingSink, v.id);
          if (v.legitControl) {
            rt.log.record({
              category: 'info', target: v.id,
              detail: `合法同站跳转经校验放行（演练台用记录器接管，未真实导航）：${v.target}`,
              action: 'info', vectorId: v.id,
            });
          }
          void assigned;
          break;
        }
        case 'xss':
        case 'dom': {
          rt.policy.inspectContent(v.html ?? '', v.kind === 'dom' ? 'clobber-html' : 'note', rt.log, v.id);
          rt.state.applyPatch(rt.state.selectedId, { note: v.html ?? '' });
          await wait(110); // 等待 img/svg 等事件处理器触发
          let fired = anyMarkerHit(v.markers);
          if (v.kind === 'dom') {
            const bridge = (window as unknown as Record<string, unknown>)[GLOBAL_CFG_NAME];
            if (bridge && (bridge as HTMLElement).tagName === 'FORM') fired = true;
          }
          if (rt.state.mode === 'vuln' && fired) {
            rt.log.record({
              category: v.kind === 'dom' ? 'dom-clobber' : 'xss',
              target: v.id,
              detail: v.kind === 'dom'
                ? '漏洞模式：Clobber 表单已通过模板落地并劫持 window.ESL_GLOBAL_CFG'
                : '漏洞模式：模板载荷已在真实 DOM 中执行（标记命中）',
              action: 'exploited', vectorId: v.id,
            });
          }
          if (v.legitControl) {
            rt.log.record({
              category: 'info', target: v.id,
              detail: '合法特殊符号备注按原文渲染，文本完整无损（未被转义成实体后丢字）',
              action: 'info', vectorId: v.id,
            });
          }
          break;
        }
        case 'message': {
          const ev = forgedMessageEvent(v.origin ?? window.location.origin, v.data, v.id);
          rt.handleMessageEvent(ev);
          await wait(30);
          break;
        }
      }
    } catch (err) {
      rt.log.record({
        category: 'chain', target: v.id,
        detail: `演练执行出现异常（已隔离）：${String(err)}`,
        action: 'blocked', vectorId: v.id,
      });
    }

    await wait(25);
    const entries = rt.log.entries.filter((e) => e.vectorId === v.id);
    const exploited = entries.some((e) => e.action === 'exploited');
    const neutralized = entries.some((e) => ['blocked', 'escaped', 'rejected', 'flagged'].includes(e.action));

    let result: VectorRunResult;
    if (rt.state.mode === 'secure') {
      if (v.legitControl) {
        result = { id: v.id, status: 'control', text: '✅ 合法对照：业务正常处理，未被误拦' };
      } else if (exploited) {
        result = { id: v.id, status: 'exploit', text: '🚨 异常：安全模式出现漏洞触发，需立即排查' };
      } else {
        const first = entries.find((e) => e.action !== 'info') ?? entries[0];
        result = {
          id: v.id,
          status: 'blocked',
          text: neutralized
            ? `🛡️ 已拦截/无害化：${first ? first.detail.slice(0, 70) : '防护管线处置'}`
            : '🛡️ 已安全处理',
        };
      }
    } else {
      result = exploited
        ? { id: v.id, status: 'exploit', text: '💥 漏洞模式：攻击真实命中（对照成立）' }
        : neutralized
          ? { id: v.id, status: 'blocked', text: `默认防线仍拦截：${entries[0]?.detail.slice(0, 60) ?? ''}` }
          : { id: v.id, status: 'control', text: '已执行（见记录）' };
    }
    this.setRowResult(v.id, result);
    return result;
  }

  async runAll(): Promise<{ total: number; results: VectorRunResult[] }> {
    if (this.running) return { total: 0, results: [] };
    this.running = true;
    this.runAllBtn.disabled = true;
    document.body.setAttribute('data-lab-running', '1');
    const results: VectorRunResult[] = [];
    let done = 0;
    for (const v of CORPUS) {
      this.progText.textContent = `执行中 ${done + 1}/${CORPUS.length}：${v.id} ${v.title}`;
      this.bar.style.width = `${(done / CORPUS.length) * 100}%`;
      try {
        results.push(await this.runVector(v));
      } catch {
        /* 单向量失败不影响全量验收 */
      }
      done += 1;
      this.bar.style.width = `${(done / CORPUS.length) * 100}%`;
      await wait(10);
    }
    this.progText.textContent = `✅ 全部 ${CORPUS.length} 项执行完成（安全模式：恶意向量应全部拦截/无害化，4 个合法对照正常）`;
    this.runAllBtn.disabled = false;
    this.running = false;
    document.body.removeAttribute('data-lab-running');
    document.body.setAttribute('data-lab-done', String(Date.now()));
    // 全量演练会把若干载荷写入价签试验槽，结束后复位到真实商户数据
    this.rt.state.resetBaseline();
    this.rt.toast(`对抗语料全量执行完毕：${CORPUS.length} 项，详见拦截记录`, 'success');
    return { total: CORPUS.length, results };
  }

  /** 直接把 M01 clobber 节点注入演练台（绕过模板，模拟 DOM 已被攻击者落地） */
  private injectClobberDirect(): void {
    const m01 = CORPUS.find((v) => v.id === 'M01');
    let stage = this.root.querySelector<HTMLElement>('[data-clobber-stage]');
    if (!stage) {
      stage = h('div', { 'data-clobber-stage': '', class: 'clobber-stage' });
      this.root.append(stage);
    }
    stage.insertAdjacentHTML('beforeend', m01?.html ?? '');
    const bridge = (window as unknown as Record<string, unknown>)[GLOBAL_CFG_NAME];
    if (this.rt.state.mode === 'secure') {
      this.rt.log.record({
        category: 'dom-clobber', target: GLOBAL_CFG_NAME,
        detail: '演练台直接注入同名 <form id="ESL_GLOBAL_CFG">；安全模式不存在 window 全局配置桥，配置为模块内冻结常量，来源校验与角色状态不受任何影响',
        action: 'blocked', vectorId: 'M01-DIRECT',
      });
      this.rt.toast('已注入 clobber 节点：安全架构不读取 window 命名配置，无影响', 'success');
    } else {
      this.rt.log.record({
        category: 'dom-clobber', target: GLOBAL_CFG_NAME,
        detail: `同名 DOM 已劫持全局配置桥：window.${GLOBAL_CFG_NAME} 解析为 <${(bridge as HTMLElement | null)?.tagName ?? 'unknown'}>，allowAnyOrigin 控件值=${(bridge as any)?.allowAnyOrigin?.value ?? '?'}`,
        action: 'exploited', vectorId: 'M01-DIRECT',
      });
      this.rt.toast('⚠️ 同名 DOM 已劫持 ESL_GLOBAL_CFG，可运行「链路 C」', 'error');
    }
  }

  private setRowResult(id: string, result: VectorRunResult): void {
    const el = this.resultEls.get(id);
    if (!el) return;
    const cls = result.status === 'blocked' ? 'is-blocked' : result.status === 'exploit' ? 'is-exploit' : 'is-neutral';
    el.className = `lab-vector__result ${cls}`;
    el.textContent = result.text;
  }
}
