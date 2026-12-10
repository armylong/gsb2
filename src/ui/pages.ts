import { DOCUMENTS, NOTICES, DEVICES, FAULT_RULES, MALFORMED_DOC } from '../data/documents';
import type { ServiceDocument, DocCategory } from '../types';
import { renderDocumentDetail } from '../features/docs/doc-renderer';
import { diagnoseFault } from '../features/diagnosis/diagnose';
import { loadDiagnosisReport } from '../features/diagnosis/report-loader';
import { queryWarranty, legacyWidgetVersion } from '../features/warranty/serial';
import { runtimeConfig, maskSecret, hasSensitiveConfig } from '../config/runtime';
import { currentScenarioMeta } from '../config/scenario-meta';
import { createErrorPanel } from './error-panel';
import { h, toast } from './dom';
import { recordError } from '../observability/error-capture';

const CATEGORIES: Array<'全部' | DocCategory> = ['全部', '用户手册', '维修手册', '快速指南', '服务公告', '召回通知'];

function navigate(hash: string): void {
  window.location.hash = hash;
}

/* ---------------------------------- 首页 ---------------------------------- */

export function renderHome(): HTMLElement {
  const meta = currentScenarioMeta();
  const hero = h('section', { class: 'hero' }, [
    h('div', { class: 'hero-text' }, [
      h('span', { class: `scenario-badge ${meta.compliant ? 'badge-ok' : 'badge-risk'}` }, [
        meta.title,
      ]),
      h('h1', {}, ['医疗器械售后文档中心']),
      h('p', { class: 'hero-lead' }, [
        '面向监护仪、超声、输液泵与心电图机的售后知识库：手册下载、故障代码诊断、保修查询与服务公告，一站完成。',
      ]),
      h('div', { class: 'hero-actions' }, [
        h('a', { class: 'btn btn-primary', href: '#/docs' }, ['浏览售后文档']),
        h('a', { class: 'btn btn-outline', href: '#/diagnosis' }, ['故障诊断演练']),
      ]),
    ]),
    h('div', { class: 'hero-card' }, [
      h('div', { class: 'hero-stat' }, [h('strong', {}, [String(DOCUMENTS.length)]), h('span', {}, ['在线文档'])]),
      h('div', { class: 'hero-stat' }, [h('strong', {}, [String(DEVICES.length)]), h('span', {}, ['设备型号'])]),
      h('div', { class: 'hero-stat' }, [h('strong', {}, [String(FAULT_RULES.length)]), h('span', {}, ['故障代码库'])]),
      h('div', { class: 'hero-stat' }, [h('strong', {}, ['7×24']), h('span', {}, ['售后热线'])]),
    ]),
  ]);

  const categoryGrid = h('section', { class: 'section' }, [
    h('h2', { class: 'section-title' }, ['按文档类型进入']),
    h('div', { class: 'category-grid' },
      CATEGORIES.filter((c) => c !== '全部').map((cat) =>
        h('a', { class: `category-card cat-${cat}`, href: `#/docs?cat=${encodeURIComponent(cat)}` }, [
          h('span', { class: 'category-icon' }, [categoryIcon(cat)]),
          h('strong', {}, [cat]),
          h('span', { class: 'category-count' }, [`${DOCUMENTS.filter((d) => d.category === cat).length} 份文档`]),
        ]),
      ),
    ),
  ]);

  const noticeList = h('section', { class: 'section' }, [
    h('div', { class: 'section-head-row' }, [
      h('h2', { class: 'section-title' }, ['最新服务公告']),
      h('a', { class: 'link-more', href: '#/docs' }, ['全部文档 →']),
    ]),
    h('div', { class: 'notice-list' },
      NOTICES.map((n) =>
        h('a', { class: `notice-item notice-level-${n.level}`, href: '#/docs' }, [
          h('span', { class: `level-tag level-${n.level}` }, [n.level]),
          h('div', { class: 'notice-body' }, [
            h('strong', {}, [n.title]),
            h('p', {}, [n.body]),
          ]),
          h('span', { class: 'notice-date' }, [n.publishedAt]),
        ]),
      ),
    ),
  ]);

  return h('div', { class: 'page page-home' }, [hero, categoryGrid, noticeList]);
}

function categoryIcon(cat: DocCategory): string {
  const map: Record<DocCategory, string> = {
    用户手册: '📘',
    维修手册: '🔧',
    快速指南: '⚡',
    服务公告: '📢',
    召回通知: '⚠️',
  };
  return map[cat];
}

/* -------------------------------- 文档库列表 -------------------------------- */

export function renderDocs(query?: string, category?: string): HTMLElement {
  const initialCat = category && CATEGORIES.includes(category as DocCategory) ? category : '全部';
  const searchInput = h('input', {
    class: 'search-input',
    type: 'search',
    placeholder: '搜索设备型号 / 文档标题 / 编号，如 PM-9000、E-PWR',
    value: query ?? '',
    oninput: (e) => {
      const value = (e.target as HTMLInputElement).value;
      renderList(value, activeCat);
    },
  }) as HTMLInputElement;

  let activeCat = initialCat;
  const chipHost = h('div', { class: 'filter-chips' });
  const listHost = h('div', { class: 'doc-grid' });

  const renderChips = (): void => {
    chipHost.replaceChildren();
    for (const cat of CATEGORIES) {
      chipHost.appendChild(
        h(
          'button',
          {
            class: `filter-chip ${cat === activeCat ? 'chip-active' : ''}`,
            onclick: () => {
              activeCat = cat;
              renderChips();
              renderList(searchInput.value, activeCat);
            },
          },
          [cat],
        ),
      );
    }
  };

  function renderList(keyword: string, cat: string): void {
    const kw = keyword.trim().toLowerCase();
    const filtered = DOCUMENTS.filter((doc) => {
      const catOk = cat === '全部' || doc.category === cat;
      const kwOk =
        !kw ||
        [doc.title, doc.id, doc.deviceModel, doc.deviceName, doc.summary].some((field) =>
          field.toLowerCase().includes(kw),
        );
      return catOk && kwOk;
    });
    listHost.replaceChildren();
    if (filtered.length === 0) {
      listHost.appendChild(h('div', { class: 'empty-hint' }, ['没有匹配的文档，试试更换关键词或分类。']));
      return;
    }
    for (const doc of filtered) listHost.appendChild(docCard(doc));
  }

  renderChips();
  renderList(query ?? '', activeCat);

  return h('div', { class: 'page page-docs' }, [
    h('div', { class: 'page-header' }, [
      h('h1', {}, ['售后文档库']),
      h('p', { class: 'page-desc' }, ['全部手册、维修资料与公告均为本地内置数据，离线可用。']),
    ]),
    h('div', { class: 'search-bar' }, [searchInput]),
    chipHost,
    listHost,
  ]);
}

function docCard(doc: ServiceDocument): HTMLElement {
  return h('a', { class: 'doc-card', href: `#/docs/${encodeURIComponent(doc.id)}` }, [
    h('div', { class: 'doc-card-top' }, [
      h('span', { class: `chip chip-category cat-color-${doc.category}` }, [doc.category]),
      h('span', { class: 'doc-version' }, [doc.version]),
    ]),
    h('h3', {}, [doc.title]),
    h('p', { class: 'doc-card-summary' }, [doc.summary]),
    h('div', { class: 'doc-card-meta' }, [
      h('span', {}, [`🖥 ${doc.deviceModel} ${doc.deviceName}`]),
      h('span', {}, [`📄 ${doc.pages} 页`]),
      h('span', {}, [`更新 ${doc.updatedAt}`]),
    ]),
  ]);
}

/* -------------------------------- 文档详情 -------------------------------- */

export function renderDocDetail(docId: string): HTMLElement {
  const doc = DOCUMENTS.find((item) => item.id === decodeURIComponent(docId));
  const page = h('div', { class: 'page page-doc-detail' });
  page.appendChild(
    h('a', { class: 'back-link', href: '#/docs' }, ['← 返回文档库']),
  );

  if (!doc) {
    page.appendChild(h('div', { class: 'panel' }, [h('h2', {}, ['文档不存在']), h('p', {}, [`未找到编号 ${docId} 的文档。`])]));
    return page;
  }

  const toolbar = h('div', { class: 'detail-toolbar' }, [
    h('button', {
      class: 'btn btn-primary',
      onclick: () => toast(`已开始生成「${doc.id}」的离线 PDF（模拟下载）`, 'success'),
    }, ['下载 PDF']),
    h('button', {
      class: 'btn btn-outline',
      onclick: () => {
        void navigator.clipboard?.writeText(doc.id).then(() => toast('文档编号已复制', 'success')).catch(() => toast('复制失败', 'error'));
      },
    }, ['复制文档编号']),
  ]);
  page.appendChild(toolbar);
  page.appendChild(renderDocumentDetail(doc));
  return page;
}

/** 文档渲染异常的独立演示入口（供自动化与页面按钮复用） */
export function renderMalformedDoc(): HTMLElement {
  return renderDocumentDetail(MALFORMED_DOC);
}

/* -------------------------------- 保修查询 -------------------------------- */

export function renderWarranty(): HTMLElement {
  const resultHost = h('div', { class: 'warranty-result-host' });
  const serialInput = h('input', {
    class: 'search-input',
    type: 'text',
    placeholder: '输入机身序列号，如 PM-9000-25Q3-0001',
    value: 'PM-9000-25Q3-0001',
  }) as HTMLInputElement;

  const runQuery = (): void => {
    try {
      const result = queryWarranty(serialInput.value);
      resultHost.replaceChildren(renderWarrantyResult(result));
    } catch (err) {
      resultHost.replaceChildren(
        h('div', { class: 'panel panel-error-box' }, [
          h('h3', {}, ['序列号解析失败']),
          h('p', { class: 'stack-message' }, [err instanceof Error ? err.message : String(err)]),
        ]),
      );
    }
  };

  serialInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runQuery();
  });

  const examples = ['PM-9000-25Q3-0001', 'DV-300-26Q1-0128', 'IP-7-24Q4-077', 'EC120-25Q3-4820'];
  const exampleChips = h('div', { class: 'example-chips' },
    examples.map((s) =>
      h('button', {
        class: 'filter-chip',
        onclick: () => {
          serialInput.value = s;
          runQuery();
        },
      }, [s]),
    ),
  );

  runQuery();

  return h('div', { class: 'page page-warranty' }, [
    h('div', { class: 'page-header' }, [
      h('h1', {}, ['保修与序列号查询']),
      h('p', { class: 'page-desc' }, [
        `序列号归一化由遗留组件 @med/legacy-widget@${legacyWidgetVersion()} 完成（六个场景功能一致；场景 04 中该依赖的残留 map 是泄漏审计重点）。`,
      ]),
    ]),
    h('div', { class: 'panel warranty-panel' }, [
      h('label', { class: 'field-label', for: 'serial-input' }, ['设备机身序列号']),
      h('div', { class: 'search-bar' }, [
        serialInput,
        h('button', { class: 'btn btn-primary', onclick: runQuery }, ['查询保修']),
      ]),
      h('div', { class: 'example-row' }, [h('span', { class: 'example-label' }, ['试试：']), exampleChips]),
    ]),
    resultHost,
  ]);
}

function renderWarrantyResult(result: ReturnType<typeof queryWarranty>): HTMLElement {
  return h('div', { class: `panel warranty-result ${result.covered ? 'warranty-ok' : 'warranty-off'}` }, [
    h('div', { class: 'warranty-status' }, [
      h('span', { class: `warranty-big ${result.covered ? 'ok' : 'off'}` }, [result.covered ? '保修有效' : '保修已过期/未登记']),
      h('span', { class: 'warranty-plan' }, [result.plan]),
    ]),
    h('dl', { class: 'warranty-grid' }, [
      warrantyField('原始序列号', result.serial),
      warrantyField('归一化序列号', result.normalizedSerial),
      warrantyField('设备型号', result.deviceModel),
      warrantyField('保修截止', result.expiresAt),
    ]),
  ]);
}

function warrantyField(label: string, value: string): HTMLElement {
  return h('div', { class: 'warranty-field' }, [h('dt', {}, [label]), h('dd', {}, [value])]);
}

/* -------------------------------- 故障诊断 -------------------------------- */

export function renderDiagnosis(): HTMLElement {
  const codeInput = h('input', {
    class: 'search-input',
    type: 'text',
    placeholder: '故障代码，如 E-PWR-01 / E-SPO2-07',
    value: 'E-PWR-01',
  }) as HTMLInputElement;
  const resultHost = h('div', { class: 'diagnosis-result-host' });

  const runDiagnosis = (): void => {
    try {
      const result = diagnoseFault(codeInput.value);
      resultHost.replaceChildren(renderDiagnosisResult(result));
    } catch (err) {
      // 正常诊断路径的异常也进入全局捕获（error-panel 通过事件刷新）
      throw err;
    }
  };

  const runAsync = async (): Promise<void> => {
    const code = codeInput.value.trim() || 'E-ASYNC-002';
    if (code === 'E-ASYNC-002') {
      // 统一走自动化 API：内部捕获压缩堆栈并刷新面板
      await window.__medAftersales?.trigger('async');
      toast('异步报告触发可控异常，已写入堆栈面板', 'error');
      return;
    }
    try {
      const report = await loadDiagnosisReport(code);
      resultHost.replaceChildren(renderDiagnosisResult(report));
      toast('异步诊断报告加载成功', 'success');
    } catch (err) {
      recordError(err, 'promise');
      toast('异步报告加载失败，已写入堆栈面板', 'error');
    }
  };

  const codeChips = ['E-PWR-01', 'E-SPO2-07', 'E-OCC-03', 'E-PRT-12', 'E-IMG-05', 'E-DIAG-001'];
  const chipRow = h('div', { class: 'example-chips' },
    codeChips.map((code) =>
      h('button', {
        class: 'filter-chip',
        onclick: () => {
          codeInput.value = code;
          if (code === 'E-DIAG-001') {
            void window.__medAftersales?.trigger('diagnose');
          } else if (code === 'E-ASYNC-002') {
            void runAsync();
          } else {
            runDiagnosis();
          }
        },
      }, [code]),
    ),
  );

  runDiagnosis();

  return h('div', { class: 'page page-diagnosis' }, [
    h('div', { class: 'page-header' }, [
      h('h1', {}, ['故障代码诊断']),
      h('p', { class: 'page-desc' }, ['选择设备故障代码获取处置建议；下方实验区可可控触发三类报错并捕获压缩堆栈。']),
    ]),
    h('div', { class: 'panel diagnosis-panel' }, [
      h('label', { class: 'field-label', for: 'fault-code' }, ['故障代码']),
      h('div', { class: 'search-bar' }, [
        codeInput,
        h('button', { class: 'btn btn-primary', onclick: runDiagnosis }, ['开始诊断']),
        h('button', { class: 'btn btn-outline', onclick: () => void runAsync() }, ['加载异步报告']),
      ]),
      h('div', { class: 'example-row' }, [h('span', { class: 'example-label' }, ['常用代码：']), chipRow]),
    ]),
    resultHost,
    createErrorPanel(),
  ]);
}

function renderDiagnosisResult(result: ReturnType<typeof diagnoseFault>): HTMLElement {
  return h('div', { class: `panel diagnosis-result severity-${result.severity}` }, [
    h('div', { class: 'diagnosis-result-head' }, [
      h('span', { class: `severity-tag severity-text-${result.severity}` }, [result.severity]),
      h('h3', {}, [result.title]),
      h('span', { class: 'diag-code' }, [result.code || '—']),
    ]),
    h('p', { class: 'diagnosis-conclusion' }, [result.conclusion]),
    result.steps.length
      ? h('ol', { class: 'doc-steps' }, result.steps.map((step) => h('li', {}, [step])))
      : h('p', { class: 'empty-hint' }, ['无处置步骤']),
    result.requireEngineer ? h('div', { class: 'doc-warning' }, ['该故障建议由授权工程师上门处理。']) : null,
  ]);
}

/* -------------------------------- 合规与关于 -------------------------------- */

export function renderAbout(): HTMLElement {
  const meta = currentScenarioMeta();
  const sensitive = hasSensitiveConfig();

  const configRows: Array<[string, string]> = [
    ['VITE_MED_API_BASE', runtimeConfig.apiBase || '（未设置）'],
    ['VITE_MED_API_KEY', maskSecret(runtimeConfig.apiKey)],
    ['VITE_MED_SIGNING_SECRET', maskSecret(runtimeConfig.signingSecret)],
    ['VITE_LEGACY_INTERNAL_TOKEN', maskSecret(runtimeConfig.internalToken)],
    ['VITE_CLOUD_ACCESS_KEY_ID', maskSecret(runtimeConfig.cloudAccessKeyId)],
    ['VITE_SCENARIO_NOTE', runtimeConfig.scenarioNote || '（未设置）'],
  ];

  return h('div', { class: 'page page-about' }, [
    h('div', { class: 'page-header' }, [h('h1', {}, ['构建场景与合规状态'])]),
    h('div', { class: `panel scenario-panel ${meta.compliant ? 'panel-compliant' : 'panel-risk'}` }, [
      h('div', { class: 'scenario-panel-head' }, [
        h('span', { class: `scenario-badge ${meta.compliant ? 'badge-ok' : 'badge-risk'}` }, [meta.title]),
        h('span', { class: 'scenario-id-code' }, [`__SCENARIO_ID__ = ${meta.id}`]),
      ]),
      h('p', { class: 'scenario-profile' }, [h('strong', {}, ['构建配置：']), meta.profile]),
      h('p', { class: 'scenario-leak' }, [h('strong', {}, ['泄漏画像：']), meta.leakSummary]),
    ]),
    h('div', { class: 'panel' }, [
      h('h2', {}, ['运行时环境变量注入状态']),
      h('p', { class: 'panel-sub' }, [
        'Vite 仅会把 VITE_ 前缀变量静态替换进客户端产物；此处展示脱敏后的运行时值，审计器则直接扫描产物中的明文字符串。',
      ]),
      h('table', { class: 'config-table' }, [
        h('thead', {}, [h('tr', {}, [h('th', {}, ['变量名']), h('th', {}, ['浏览器运行时值（脱敏）'])])]),
        h('tbody', {}, configRows.map(([k, v]) => h('tr', { class: /KEY|SECRET|TOKEN/.test(k) && v !== '未注入' ? 'row-secret-present' : '' }, [
          h('td', { class: 'config-key' }, [k]),
          h('td', {}, [v]),
        ]))),
      ]),
      h('div', { class: `compliance-verdict ${sensitive ? 'verdict-fail' : 'verdict-pass'}` }, [
        sensitive
          ? '⚠ 检测到敏感配置已注入浏览器运行时（场景 05 的事故特征）。'
          : '✓ 浏览器运行时未携带任何密钥类配置（合规版要求）。',
      ]),
    ]),
    h('div', { class: 'panel' }, [
      h('h2', {}, ['离线审计与堆栈还原']),
      h('ul', { class: 'about-list' }, [
        h('li', {}, ['命令行巡检：npm run audit -- --mode all（静态产物 + 真实 Chrome 网络流量）']),
        h('li', {}, ['本地结果看板：npm run dashboard 后访问 http://127.0.0.1:4180']),
        h('li', {}, ['合规版端到端还原校验：npm run verify:stack']),
        h('li', {}, ['单条堆栈还原：npm run restore -- --stack <堆栈文件>']),
        h('li', {}, ['合规版内部映射保管于 internal-maps/06-compliant/，不进入 dist、不对外提供。']),
      ]),
    ]),
  ]);
}
