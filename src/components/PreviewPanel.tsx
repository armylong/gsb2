import { useState } from 'react';
import { useWorkbench } from '../state/WorkbenchContext';
import type { PreviewIssue } from '../engine/types';
import { splitExt } from '../engine/rename';
import {
  IconAlert,
  IconCheck,
  IconInfo,
  IconLock,
  IconPlay,
  IconSwap,
  IconWarn,
  IconRefresh,
  IconClose,
} from './icons';

const BADGE_LABEL: Record<PreviewIssue['code'], string> = {
  'duplicate-target': '抢同名',
  'collision-stationary': '撞不动的文件',
  'case-only-change': '仅大小写',
  'case-variant-in-dir': '大小写变体',
  'swap-cycle': '两项互换',
  'multi-cycle': '多项互占',
  unchanged: '名字不变',
  'empty-name': '目标为空',
  'bad-extension': '扩展名异常',
};

function IssueIcon({ level, code }: { level: PreviewIssue['level']; code: PreviewIssue['code'] }) {
  if (code === 'swap-cycle' || code === 'multi-cycle') return <IconSwap width={16} height={16} />;
  if (level === 'error') return <IconAlert width={16} height={16} />;
  if (level === 'warn') return <IconWarn width={16} height={16} />;
  return <IconInfo width={16} height={16} />;
}

function IssueCard({ issue }: { issue: PreviewIssue }) {
  return (
    <div className={`issue-card ${issue.level}`}>
      <div className="issue-head">
        <IssueIcon level={issue.level} code={issue.code} />
        <span className="issue-level-dot" />
        {issue.title}
        <span className="issue-count">{BADGE_LABEL[issue.code]}</span>
      </div>
      <div className="issue-msg">{issue.message}</div>
      {issue.names && issue.names.length > 0 && (
        <div className="issue-names">
          {issue.names.map((n, i) => {
            const bad = issue.level === 'error';
            const good = issue.code === 'swap-cycle' || issue.code === 'multi-cycle';
            return (
              <span key={`${n}-${i}`} className={`name-chip ${bad ? 'bad' : good ? 'good' : ''}`}>
                {n}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function JudgeLegend() {
  const [open, setOpen] = useState(false);
  return (
    <div className="banner neutral" style={{ marginBottom: 12 }}>
      <IconInfo width={16} height={16} style={{ marginTop: 2 }} />
      <div>
        <div className="banner-title">冲突是怎么分类的？</div>
        <div style={{ fontSize: 12.3 }}>
          <button className="reset-rule-btn" onClick={() => setOpen((v) => !v)}>
            {open ? '收起判定说明' : '展开四类判定说明'}
          </button>
          {open && (
            <div style={{ marginTop: 6, display: 'grid', gap: 4 }}>
              <div>
                <b style={{ color: 'var(--error-ink)' }}>① 多项抢同一个名字（错误）：</b>
                两个及以上选中项的最终目标在当前大小写规则下判为同名，无法同时成立，必须改开。
              </div>
              <div>
                <b style={{ color: 'var(--error-ink)' }}>② 撞到没选 / 不移动的文件（错误）：</b>
                目标名已被清单之外的文件占用，执行会覆盖它。
              </div>
              <div>
                <b style={{ color: 'var(--warn-ink)' }}>③ 仅大小写变化（警告/提示）：</b>
                如 <span className="mono">Photo.PNG → photo.png</span>；不区分大小写规则下视为同名，清单走临时中转，区分大小写时可直接改。
              </div>
              <div>
                <b style={{ color: 'var(--ok-ink)' }}>④ 互换 / 多项互占（可安全执行）：</b>
                每个目标名只对应一个归属，只是形成 A→B、B→A 的循环；清单用唯一临时名打断循环，和真正的“抢同名”有本质区别。
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function PreviewPanel() {
  const {
    preview,
    renumberDiffs,
    clearRenumberDiffs,
    setOverrideFull,
    resetOverride,
    generatePlan,
    plan,
    planDirty,
    setTab,
    selectedCount,
    caseMode,
  } = useWorkbench();

  const errorCount = preview.issues.filter((i) => i.level === 'error').length;
  const diffCount = Object.keys(renumberDiffs).length;
  const sortedIssues = [...preview.issues].sort((a, b) => {
    const rank = { error: 0, warn: 1, info: 2 } as const;
    return rank[a.level] - rank[b.level];
  });

  return (
    <div>
      <div className="preview-toolbar">
        <span className="preview-count">
          预览 {preview.rows.length} 项 · 目录规则：{caseMode === 'insensitive' ? '不区分大小写' : '区分大小写'}
        </span>
        {diffCount > 0 && (
          <button className="btn btn-xs" onClick={clearRenumberDiffs} title="清除编号变动标记">
            <IconClose width={12} height={12} />
            清除变动标记（{diffCount}）
          </button>
        )}
      </div>

      {diffCount > 0 && (
        <div className="banner diff-banner">
          <IconSwap width={16} height={16} style={{ marginTop: 2 }} />
          <div>
            <div className="banner-title">排序变化导致 {diffCount} 项编号结果改变</div>
            紫色高亮行与「旧名 → 新名」标记列出了具体变化；手工填写的目标名仍按文件 id 跟随，不受排序影响。
          </div>
        </div>
      )}

      <JudgeLegend />

      {sortedIssues.length > 0 && (
        <div className="issue-stack">
          {sortedIssues.map((issue, i) => (
            <IssueCard key={`${issue.code}-${issue.title}-${i}`} issue={issue} />
          ))}
        </div>
      )}

      {preview.rows.length === 0 ? (
        <div className="banner neutral">
          <IconInfo width={16} height={16} style={{ marginTop: 2 }} />
          <div>
            <div className="banner-title">还没有选中的文件</div>
            在左侧模拟目录里勾选若干图片（或点「全选当前筛选结果」），这里会出现改名预览。
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="preview-table">
            <thead>
              <tr>
                <th style={{ width: 34 }}>#</th>
                <th style={{ width: 150 }}>原文件名</th>
                <th style={{ width: 170 }}>规则生成名</th>
                <th>最终目标名（可单独改）</th>
                <th style={{ width: 150 }}>判定</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((row, i) => {
                const diff = renumberDiffs[row.id];
                const worst = row.issues.some((x) => x.level === 'error')
                  ? 'row-error'
                  : row.issues.some((x) => x.level === 'warn')
                    ? 'row-warn'
                    : diff
                      ? 'row-changed'
                      : '';
                const targetExt = splitExt(row.targetName).ext;
                return (
                  <tr key={row.id} className={worst}>
                    <td>
                      <span className="mono" style={{ color: 'var(--faint)', fontWeight: 700 }}>
                        {String(i + 1).padStart(2, '0')}
                      </span>
                    </td>
                    <td>
                      <div className="cell-orig" title={row.currentName}>{row.currentName}</div>
                    </td>
                    <td>
                      <div className="cell-rule" title={row.ruleName}>{row.ruleName}</div>
                      {diff && (
                        <div className="rule-old" title={`编号重算前：${diff.from}`}>
                          旧 {diff.from}
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="target-edit-row">
                        <input
                          className={`input target-input ${row.manual ? 'manual-input' : ''}`}
                          value={row.targetBase}
                          aria-label={`${row.currentName} 的目标主名`}
                          onChange={(e) => setOverrideFull(row.id, `${e.target.value}${targetExt}`)}
                          spellCheck={false}
                        />
                        <span className="ext-lock" title="扩展名默认保持原样">
                          <IconLock width={11} height={11} />
                          {targetExt || '无扩展名'}
                        </span>
                      </div>
                      {row.manual ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 3 }}>
                          <span className="manual-tag">
                            <IconCheck width={10} height={10} />
                            手工目标名（跟文件走）
                          </span>
                          <button className="reset-rule-btn" onClick={() => resetOverride(row.id)}>
                            <IconRefresh width={11} height={11} style={{ verticalAlign: -1 }} /> 恢复规则生成名
                          </button>
                        </div>
                      ) : (
                        <div style={{ fontSize: 11, color: 'var(--faint)', marginTop: 3 }}>
                          由规则生成；直接输入即为该项单独指定目标名
                        </div>
                      )}
                    </td>
                    <td>
                      <div className="row-badges">
                        {row.issues.slice(0, 3).map((iss) => (
                          <span key={iss.code} className={`row-badge ${iss.level}`} title={iss.message}>
                            {BADGE_LABEL[iss.code]}
                          </span>
                        ))}
                        {row.issues.length === 0 && <span className="row-badge ok">可执行</span>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="preview-actions">
        <button className="btn btn-primary" onClick={generatePlan} disabled={selectedCount === 0}>
          <IconPlay width={15} height={15} />
          {plan ? '重新生成有序执行清单' : '生成有序执行清单'}
        </button>
        {plan && (
          <button className="btn" onClick={() => setTab('plan')}>
            <IconSwap width={15} height={15} />
            打开执行清单（{plan.steps.length} 步）
          </button>
        )}
        {errorCount > 0 ? (
          <span className="hint" style={{ color: 'var(--error)', fontWeight: 700 }}>
            存在 {errorCount} 个错误级冲突，修正后才能生成清单
          </span>
        ) : (
          <span className="hint">
            {planDirty && plan ? '规则/目标已修改：当前清单是旧预览，建议重新生成。' : '预览无错误级冲突，可生成带临时中转的有序清单。'}
          </span>
        )}
      </div>
    </div>
  );
}
