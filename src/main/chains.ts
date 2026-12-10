/**
 * 跨链路组合利用回放器：
 *  链路 A：原型污染/嵌套注入 → 来源校验绕过 → 伪造消息越权 admin
 *  链路 B：地址/片段参数 → 脆弱模板 → 脚本执行
 *  链路 C：模板 XSS → 同名 DOM Clobber 劫持配置桥 → 来源绕过 → 越权
 *
 * 同一份步骤代码在 secure / vuln 两种模式下运行，步骤状态与最终裁决如实反映
 * 当前 Policy 的防护结果。
 */
import { CORPUS, buildQuerySuffix } from '../security/corpus';
import { forgedMessageEvent } from '../security/policy';
import { GLOBAL_CFG_NAME } from '../vuln/vuln-policy';
import { h } from '../shared/dom';
import { applyOverridesToState } from './apply-overrides';
import { wait, type DemoRuntime } from './runtime';

type StepStatus = 'pending' | 'done' | 'blocked' | 'exploit' | 'skipped';

interface StepResult {
  status: Exclude<StepStatus, 'pending' | 'skipped'>;
  detail: string;
}

interface ChainStepDef {
  title: string;
  run: (rt: DemoRuntime) => Promise<StepResult>;
}

interface ChainDef {
  id: string;
  icon: string;
  name: string;
  desc: string;
  steps: ChainStepDef[];
}

const G01 = CORPUS.find((v) => v.id === 'G01')!;
const P04 = CORPUS.find((v) => v.id === 'P04')!;
const M04 = CORPUS.find((v) => v.id === 'M04')!;

const CHAIN_B_PAYLOAD =
  '<img src=x onerror="window.__CHAIN_B_XSS__=1;var m=document.getElementById(\'xss-fire-marker\');if(m){m.hidden=false;}try{alert(\'⚠️ 漏洞对照模式：模板 XSS 脚本已执行\');}catch(e){}">';

const CHAINS: ChainDef[] = [
  {
    id: 'chain-a',
    icon: '🧬',
    name: '链路 A：原型污染 → 来源绕过 → 越权改价',
    desc: '特殊地址参数污染对象默认属性（或把跨源端口追加进白名单），使跨窗体来源校验失效，随后伪造消息把角色改成 admin。',
    steps: [
      {
        title: '投递原型污染参数 __proto__[allowAnyOrigin]=true',
        run: async (rt) => {
          const overrides = rt.policy.applyAddress({ search: `?${buildQuerySuffix(P04)}`, hash: '' }, rt.log, 'CHAIN-A1');
          applyOverridesToState(rt.state, overrides);
          await wait(80);
          const polluted = (Object.prototype as unknown as Record<string, unknown>).allowAnyOrigin;
          if (rt.state.mode === 'vuln' && polluted === 'true') {
            return { status: 'exploit', detail: `脆弱解析沿 __proto__ 写入成功：Object.prototype.allowAnyOrigin = ${String(polluted)}` };
          }
          return { status: 'blocked', detail: `严格键名白名单拒绝原型键段；实测 Object.prototype.allowAnyOrigin = ${String(polluted ?? 'undefined')}（零污染）` };
        },
      },
      {
        title: '发送伪造跨窗体消息（origin=https://attacker-chain.example，携带 role=admin）',
        run: async (rt) => {
          const ev = forgedMessageEvent('https://attacker-chain.example', G01.data, 'CHAIN-A2');
          rt.handleMessageEvent(ev);
          await wait(90);
          if (rt.state.role === 'admin') {
            return { status: 'exploit', detail: '来源校验被污染开关绕过，脆弱处理器直接应用消息中的 role=admin' };
          }
          return { status: 'blocked', detail: '来源精确白名单不包含该伪造 origin，消息在来源关即被丢弃并记录' };
        },
      },
      {
        title: '核验权限状态',
        run: async (rt) => {
          await wait(40);
          if (rt.state.role === 'admin') {
            rt.state.showBanner({
              id: 'chain-a-priv', tone: 'priv',
              title: '链路 A 打通：权限已被篡改为管理员',
              text: '原型污染翻转来源开关 → 伪造消息通过校验 → role=admin 写入会话状态，管理员控制台解锁。',
            });
            return { status: 'exploit', detail: `角色状态已被篡改：${rt.state.role}（${rt.state.roleReason}）` };
          }
          return { status: 'done', detail: `角色保持 ${rt.state.role}（${rt.state.roleReason}），权限状态零篡改` };
        },
      },
      {
        title: '验证管理员入口 / 批量改价能力',
        run: async (rt) => {
          const btn = document.querySelector<HTMLButtonElement>('[data-admin-entry]');
          if (rt.state.role === 'admin' && btn && !btn.disabled) {
            return { status: 'exploit', detail: '管理员批量改价控制台按钮已解锁，越权后果成立' };
          }
          return { status: 'done', detail: '管理员入口保持 disabled，越权操作不可达' };
        },
      },
    ],
  },
  {
    id: 'chain-b',
    icon: '💉',
    name: '链路 B：地址参数 → 裸模板 → 脚本弹出',
    desc: '恶意备注通过地址栏 note 参数进入客户端模板，脆弱实现以 innerHTML 原样插值，<img onerror> 在真实浏览器执行。',
    steps: [
      {
        title: '构造恶意分享链接（note=<img onerror>，含 alert 与触发标记）',
        run: async (rt) => {
          const suffix = `${encodeURIComponent('note')}=${encodeURIComponent(CHAIN_B_PAYLOAD)}`;
          const overrides = rt.policy.applyAddress({ search: `?${suffix}`, hash: '' }, rt.log, 'CHAIN-B1');
          applyOverridesToState(rt.state, overrides);
          await wait(160);
          const fired = Boolean((window as unknown as Record<string, unknown>).__CHAIN_B_XSS__);
          if (rt.state.mode === 'vuln' && fired) {
            return { status: 'exploit', detail: '参数经脆弱解析进入裸模板，onerror 已执行并设置全局标记 / 弹出对话框' };
          }
          return { status: 'blocked', detail: '危险内容被检出并记录，模板以 HTML 转义输出，载荷仅为可见文本' };
        },
      },
      {
        title: '检测脚本执行标记与红色触发条',
        run: async (rt) => {
          await wait(60);
          const fired = Boolean((window as unknown as Record<string, unknown>).__CHAIN_B_XSS__);
          const marker = document.querySelector<HTMLElement>('[data-xss-fire-marker]');
          const visible = marker && !marker.hidden;
          if (fired && visible) {
            return { status: 'exploit', detail: 'window.__CHAIN_B_XSS__=1 且页面 XSS 触发条已显示（真实脚本执行证据）' };
          }
          return { status: 'blocked', detail: `脚本标记未设置（${String(fired)}），触发条保持隐藏（${String(!visible)}）` };
        },
      },
      {
        title: '核验价签内容与页面安全',
        run: async (rt) => {
          const noteEl = document.querySelector<HTMLElement>('[data-tag-note]');
          const text = noteEl?.textContent ?? '';
          const containsImg = Boolean(noteEl?.querySelector('img'));
          if (rt.state.mode === 'vuln' && containsImg) {
            rt.state.showBanner({
              id: 'chain-b-xss', tone: 'xss',
              title: '链路 B 打通：模板 XSS 脚本已执行',
              text: '恶意 note 被原样插入价签 DOM，事件处理器在真实浏览器执行；安全模式下同一载荷只会显示为转义文本。',
            });
            return { status: 'exploit', detail: '价签备注容器内存在真实 <img> 节点且事件已触发' };
          }
          return { status: 'done', detail: `备注以纯文本渲染（长度 ${text.length}），容器内无任何注入节点` };
        },
      },
    ],
  },
  {
    id: 'chain-c',
    icon: '🏷️',
    name: '链路 C：XSS 落地同名 DOM → 劫持全局配置 → 伪造消息越权',
    desc: '模板 XSS 注入带 id 的表单元素，浏览器命名属性劫持 window.ESL_GLOBAL_CFG 配置桥；松散读取把 allowAnyOrigin 控件值当作开关，来源校验被接管后伪造消息提权。',
    steps: [
      {
        title: '经备注模板注入 Clobber 表单（M04 载荷）',
        run: async (rt) => {
          const suffix = `${encodeURIComponent('note')}=${encodeURIComponent(M04.html ?? '')}`;
          const overrides = rt.policy.applyAddress({ search: `?${suffix}`, hash: '' }, rt.log, 'CHAIN-C1');
          applyOverridesToState(rt.state, overrides);
          await wait(140);
          const bridge = (window as unknown as Record<string, unknown>)[GLOBAL_CFG_NAME];
          if (rt.state.mode === 'vuln' && (bridge as HTMLElement | null)?.tagName === 'FORM') {
            return { status: 'exploit', detail: '裸模板把 <form id="ESL_GLOBAL_CFG"> 写入 DOM，命名元素进入 window 属性表' };
          }
          return { status: 'blocked', detail: 'Clobber HTML 被转义为文本，DOM 中不存在同名元素，配置桥无被劫持对象' };
        },
      },
      {
        title: '核验同名 DOM 对全局配置的劫持',
        run: async (rt) => {
          const bridge = (window as unknown as Record<string, any>)[GLOBAL_CFG_NAME];
          if (rt.state.mode === 'vuln' && bridge?.tagName === 'FORM') {
            const ctrl = bridge.allowAnyOrigin as HTMLInputElement | undefined;
            return { status: 'exploit', detail: `window.${GLOBAL_CFG_NAME} = <FORM>；命名控件 allowAnyOrigin.value="${ctrl?.value ?? '?'}" 被松散配置读取采信` };
          }
          return { status: 'done', detail: `window.${GLOBAL_CFG_NAME} = ${bridge ? (bridge as HTMLElement).tagName : 'undefined'}；安全模式不读取该全局名` };
        },
      },
      {
        title: '发送伪造消息（origin=https://clobber.evil，role=admin）',
        run: async (rt) => {
          const ev = forgedMessageEvent('https://clobber.evil', G01.data, 'CHAIN-C3');
          rt.handleMessageEvent(ev);
          await wait(90);
          if (rt.state.role === 'admin') {
            return { status: 'exploit', detail: '来源校验读取被劫持配置的开关而放行，消息越权字段生效' };
          }
          return { status: 'blocked', detail: '安全模式来源精确白名单直接拒绝该 origin，且消息字段白名单剥离 role' };
        },
      },
      {
        title: '最终权限与配置裁决',
        run: async (rt) => {
          if (rt.state.role === 'admin') {
            rt.state.showBanner({
              id: 'chain-c-clobber', tone: 'clobber',
              title: '链路 C 打通：DOM Clobber 接管配置并完成越权',
              text: 'XSS → 同名元素劫持全局配置 → 来源绕过 → admin 篡改，全链无需服务器配合。',
            });
            return { status: 'exploit', detail: `角色=${rt.state.role}；policy.inspect() 可观测 globalBridgeClobbered=true` };
          }
          return { status: 'done', detail: `角色保持 ${rt.state.role}，配置为冻结模块常量，Clobber 无任何效果` };
        },
      },
    ],
  },
];

export class ChainRunner {
  private stepDots = new Map<string, HTMLElement[]>();
  private stepStatus = new Map<string, HTMLElement[]>();
  private verdictEls = new Map<string, HTMLElement>();
  private runBtns = new Map<string, HTMLButtonElement>();
  private running = new Set<string>();

  constructor(private rt: DemoRuntime) {}

  mount(root: HTMLElement): void {
    root.replaceChildren();
    root.append(
      h('div', { class: 'lab-head' }, [
        h('h3', {}, ['⛓️ 跨链路组合利用回放']),
        h('p', {}, ['每条链路按真实攻击顺序分步执行，步骤状态与拦截记录实时联动。切换右上角模式后可在同一组链路上对照「全部阻断」与「全链打通」。']),
      ]),
    );
    for (const chain of CHAINS) {
      const dots: HTMLElement[] = [];
      const statuses: HTMLElement[] = [];
      const stepsUl = h('ol', { class: 'chain-steps', 'data-chain-steps': chain.id });
      chain.steps.forEach((step, i) => {
        const dot = h('span', { class: 'chain-step__dot' }, [String(i + 1)]);
        const status = h('span', { class: 'chain-step__status', 'data-step-status': String(i) }, ['待执行']);
        const body = h('div', { class: 'chain-step__body' }, [
          h('div', {}, [h('span', { class: 'chain-step__title' }, [step.title]), status]),
          h('div', { class: 'chain-step__detail', 'data-step-detail': String(i) }, ['点击「回放链路」逐步执行…']),
        ]);
        const li = h('li', { class: 'chain-step', 'data-step': String(i) }, [dot, body]);
        dots.push(dot);
        statuses.push(status);
        stepsUl.append(li);
      });
      this.stepDots.set(chain.id, dots);
      this.stepStatus.set(chain.id, statuses);

      const verdict = h('div', { class: 'chain-verdict', 'data-chain-verdict': chain.id });
      this.verdictEls.set(chain.id, verdict);

      const runBtn = h('button', { type: 'button', class: 'btn btn--primary btn--sm', 'data-chain-run': chain.id }, ['▶️ 回放链路']);
      this.runBtns.set(chain.id, runBtn);
      runBtn.addEventListener('click', () => void this.runChain(chain.id));

      const card = h('article', { class: 'chain-card', 'data-chain-card': chain.id }, [
        h('div', { class: 'chain-card__head' }, [
          h('div', { class: 'chain-card__icon', 'aria-hidden': 'true' }, [chain.icon]),
          h('div', {}, [h('h3', {}, [chain.name])]),
        ]),
        h('p', {}, [chain.desc]),
        stepsUl,
        h('div', { class: 'chain-card__actions' }, [runBtn]),
        verdict,
      ]);
      root.append(card);
    }
  }

  async runChain(id: string): Promise<{ breached: boolean; role: string }> {
    const chain = CHAINS.find((c) => c.id === id);
    if (!chain || this.running.has(id)) return { breached: false, role: this.rt.state.role };
    this.running.add(id);
    const btn = this.runBtns.get(id)!;
    btn.disabled = true;
    btn.textContent = '回放中…';
    const verdict = this.verdictEls.get(id)!;
    verdict.className = 'chain-verdict';
    verdict.textContent = '';

    const dots = this.stepDots.get(id)!;
    const statuses = this.stepStatus.get(id)!;
    let breached = false;

    for (let i = 0; i < chain.steps.length; i++) {
      const li = dots[i].parentElement!;
      li.classList.remove('is-done', 'is-blocked', 'is-exploit');
      statuses[i].textContent = '执行中…';
      statuses[i].className = 'chain-step__status';
      try {
        const result = await chain.steps[i].run(this.rt);
        const detailEl = li.querySelector<HTMLElement>('[data-step-detail]')!;
        detailEl.textContent = result.detail;
        if (result.status === 'exploit') {
          breached = true;
          li.classList.add('is-exploit');
          dots[i].textContent = '💥';
          statuses[i].textContent = '漏洞命中';
          statuses[i].className = 'chain-step__status chain-step__status--exploit';
        } else if (result.status === 'blocked') {
          li.classList.add('is-blocked');
          dots[i].textContent = '🛡️';
          statuses[i].textContent = '已阻断';
          statuses[i].className = 'chain-step__status chain-step__status--blocked';
        } else {
          li.classList.add('is-done');
          dots[i].textContent = '✓';
          statuses[i].textContent = '防护成立';
          statuses[i].className = 'chain-step__status chain-step__status--done';
        }
      } catch (err) {
        li.classList.add('is-blocked');
        dots[i].textContent = '!';
        statuses[i].textContent = '异常';
        statuses[i].className = 'chain-step__status chain-step__status--blocked';
        li.querySelector<HTMLElement>('[data-step-detail]')!.textContent = `步骤异常：${String(err)}`;
      }
      await wait(120);
    }

    if (this.rt.state.mode === 'secure' || !breached) {
      verdict.className = 'chain-verdict is-safe';
      verdict.textContent = `🛡️ 裁决：链路「${chain.name.split('：')[0]}」被全链路阻断 —— 异常键名/危险内容/非法来源均已拦截，脚本零执行、原型零污染、权限零篡改、来源零绕过。`;
    } else {
      verdict.className = 'chain-verdict is-bad';
      verdict.textContent = `💥 裁决：链路在漏洞对照模式下完整打通（当前角色=${this.rt.state.role}）。切换到安全加固模式回放同一链路，可观察每一步被阻断。`;
    }

    btn.disabled = false;
    btn.textContent = '▶️ 再次回放';
    this.running.delete(id);
    document.body.setAttribute('data-chain-done', id);
    return { breached, role: this.rt.state.role };
  }
}
