import { useEffect, useRef } from 'react';
import { useWorkbench } from '../state/WorkbenchContext';
import { summarizePlan } from '../engine/rename';
import type { PlanStep } from '../engine/types';
import {
  IconAlert,
  IconBolt,
  IconCheck,
  IconPlay,
  IconPause,
  IconSave,
  IconShield,
  IconStep,
  IconUndo,
  IconExternal,
  IconRefresh,
  IconRecord,
  IconInfo,
  IconSwap,
} from './icons';

const KIND_TEXT: Record<PlanStep['kind'], string> = {
  'stage-temp': '临时中转',
  'direct-rename': '直接改名',
  'finish-temp': '临时归位',
};

function LogConsole() {
  const { exec, plan } = useWorkbench();
  const boxRef = useRef<HTMLDivElement>(null);

  const lines: { tone: string; text: string }[] = [];
  if (exec && plan) {
    const failNote = exec.failureStepNo ? `，已指定第 ${exec.failureStepNo} 步模拟失败` : '，不注入失败';
    lines.push({ tone: 'info', text: `▶ 执行清单「${plan.id.slice(-6)}」共 ${plan.steps.length} 步${failNote}` });
    for (const rec of exec.records) {
      if (rec.status === 'done') {
        lines.push({ tone: 'ok', text: `✓ 第 ${rec.step.no} 步完成：${rec.step.from} → ${rec.step.to}` });
      } else if (rec.status === 'failed') {
        lines.push({ tone: 'err', text: `✗ 第 ${rec.step.no} 步失败：${rec.error ?? rec.step.title}` });
      } else if (rec.status === 'running') {
        lines.push({ tone: 'warn', text: `… 第 ${rec.step.no} 步执行中：${rec.step.title}` });
      }
    }
    if (exec.status === 'failed') lines.push({ tone: 'err', text: `■ 执行在第 ${exec.failedAtStepNo} 步中止，已成功 ${exec.applied.length} 步，可撤回` });
    if (exec.status === 'completed') lines.push({ tone: 'ok', text: `■ 全部 ${plan.steps.length} 步执行完成` });
    if (exec.status === 'rolledback' && exec.rollback) {
      lines.push({ tone: 'warn', text: `↩ 撤回：按逆序还原 ${exec.rollback.rolledBackSteps} 个已执行操作` });
      lines.push({ tone: exec.rollback.ok ? 'ok' : 'err', text: exec.rollback.summary });
    }
  }

  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length, exec?.status]);

  if (lines.length === 0) return null;
  return (
    <div className="log-console" ref={boxRef} aria-label="执行日志">
      {lines.map((l, i) => (
        <div key={i} className={`log-line ${l.tone}`}>
          <span>{l.text}</span>
        </div>
      ))}
    </div>
  );
}

function RollbackReportCard() {
  const { exec } = useWorkbench();
  const rb = exec?.rollback;
  if (!rb) return null;
  const badOrigin = rb.originCheck.filter((i) => !i.ok);
  return (
    <div className={`verify-card ${rb.ok ? '' : 'bad'}`}>
      <div className="verify-head">
        <IconShield width={18} height={18} />
        撤回核对报告：文件名 ↔ 文件原本对应关系
      </div>
      <div className="verify-summary">{rb.summary}</div>
      <div className="verify-grid">
        {rb.baselineCheck.map((item) => (
          <div key={item.id} className={`verify-item ${item.ok ? 'ok' : 'bad'}`} title={`id=${item.id}`}>
            {item.ok ? <IconCheck width={13} height={13} style={{ color: 'var(--ok)', flex: '0 0 auto' }} /> : <IconAlert width={13} height={13} style={{ color: 'var(--error)', flex: '0 0 auto' }} />}
            <span className="v-name" title={`期望 ${item.expected} / 实际 ${item.actual}`}>
              {item.actual}
            </span>
          </div>
        ))}
      </div>
      <div className="verify-meta">
        <span className={`meta-pill ${rb.baselineOk ? 'ok' : 'bad'}`}>计划基线核对：{rb.baselineOk ? '全部一致' : '不一致'}</span>
        <span className={`meta-pill ${rb.originOk ? 'ok' : 'bad'}`}>场景初始原名核对：{rb.originOk ? '全部一致' : `${badOrigin.length} 项不一致`}</span>
        <span className={`meta-pill ${rb.tempClean ? 'ok' : 'bad'}`}>临时名残留：{rb.tempClean ? '无' : rb.tempResidue.join('、')}</span>
      </div>
      {!rb.originOk && badOrigin.length > 0 && (
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--error-ink)' }}>
          注：与场景初始名不一致的项通常是预览后模拟的外部改动；本次撤回只还原本次执行的操作。
        </div>
      )}
    </div>
  );
}

function MovedItemsTable() {
  const { movedSummary, exec } = useWorkbench();
  if (!exec || exec.applied.length === 0) return null;
  return (
    <>
      <div className="section-title">
        <IconFileIcon />
        执行途中已经动过的项（{exec.applied.length} 个操作 / {new Set(exec.applied.map((o) => o.fileId)).size} 个文件）
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table className="moved-table">
          <thead>
            <tr>
              <th>文件 id</th>
              <th>执行前名字（基线）</th>
              <th>当前名字</th>
              <th>计划目标</th>
              <th>状态</th>
            </tr>
          </thead>
          <tbody>
            {movedSummary.map((m) => (
              <tr key={m.fileId} className={m.moved ? 'is-moved' : ''}>
                <td className="mono" style={{ fontSize: 11 }}>{m.fileId}</td>
                <td className="mono">{m.original}</td>
                <td className="mono" style={{ fontWeight: 700 }}>{m.current}</td>
                <td className="mono" style={{ color: 'var(--muted)' }}>{m.target}</td>
                <td>
                  <span className={`move-state ${m.moved ? 'yes' : 'no'}`}>
                    {m.moved ? `已动 · 第 ${m.lastStepNo} 步` : '未动'}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function IconFileIcon() {
  return <IconRecord width={15} height={15} style={{ color: 'var(--primary)' }} />;
}

function StepTimeline() {
  const { plan, exec, failureStepNo } = useWorkbench();
  if (!plan) return null;
  return (
    <ol className="step-timeline">
      {plan.steps.map((step) => {
        const rec = exec?.records[step.no - 1];
        const status = rec?.status ?? 'pending';
        const willFail = failureStepNo === step.no && (!exec || exec.status === 'idle');
        const nodeContent =
          status === 'done' ? (
            <IconCheck width={16} height={16} />
          ) : status === 'failed' ? (
            <IconAlert width={16} height={16} />
          ) : (
            step.no
          );
        return (
          <li key={step.no} className={`step-item kind-${step.kind} status-${status}`}>
            <div className="step-node">{nodeContent}</div>
            <div className="step-card">
              <div className="step-top">
                <span className={`step-kind-badge ${step.kind}`}>{KIND_TEXT[step.kind]}</span>
                <span className="step-phase">{step.phase}</span>
                {willFail && (
                  <span className="row-badge error" title="执行到这一步时模拟故障，改名不会生效">
                    <IconBolt width={11} height={11} />
                    计划在此步模拟失败
                  </span>
                )}
                <span className={`step-status-text ${status}`}>
                  {status === 'done'
                    ? '已完成'
                    : status === 'failed'
                      ? '失败中止'
                      : status === 'running'
                        ? '执行中…'
                        : '待执行'}
                </span>
              </div>
              <div className="step-arrow-line">
                <span>{step.from}</span>
                <span className="arrow">→</span>
                <span style={{ color: status === 'failed' ? 'var(--error)' : 'var(--ink)' }}>{step.to}</span>
              </div>
              <div className="step-detail">{step.detail}</div>
              {status === 'failed' && rec?.error && (
                <div className="step-error">
                  <IconAlert width={14} height={14} style={{ flex: '0 0 auto', marginTop: 1 }} />
                  <span>{rec.error}</span>
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function ExecutionBar() {
  const {
    plan,
    exec,
    failureStepNo,
    setFailureStepNo,
    startRun,
    pauseRun,
    resumeRun,
    stepOnce,
    rollback,
    isAutoRunning,
    saveCurrentRecord,
    setView,
    setTab,
    blockingStaleList,
    externalChange,
    revertExternalChange,
    generatePlan,
  } = useWorkbench();

  if (!plan) {
    return (
      <div className="exec-bar">
        <div className="banner neutral" style={{ marginBottom: 0 }}>
          <IconInfo width={16} height={16} style={{ marginTop: 2 }} />
          <div>
            <div className="banner-title">还没有可执行清单</div>
            在「预览与校验」页确认目标名与冲突分类；若预览仍有错误级冲突，请先改开抢名 / 撞名。
          </div>
        </div>
        <div className="exec-bar-row">
          <button className="btn btn-primary" onClick={generatePlan}>
            <IconPlay width={15} height={15} /> 生成有序执行清单
          </button>
          <button className="btn" onClick={() => setTab('preview')}>
            <IconInfo width={15} height={15} /> 回到预览调整
          </button>
        </div>
      </div>
    );
  }

  const doneCount = exec?.records.filter((r) => r.status === 'done').length ?? 0;
  const total = plan.steps.length;
  const status = exec?.status ?? 'idle';
  const busy = status === 'running' || isAutoRunning;
  const staleBlocking = blockingStaleList.length > 0 && (!exec || exec.applied.length === 0);

  return (
    <div className="exec-bar">
      <div className="exec-bar-row">
        <span className="exec-status-line">
          执行状态
          <span className={`status-pill ${status}`}>
            {status === 'idle' && '待执行'}
            {status === 'running' && '自动执行中'}
            {status === 'paused' && '已暂停'}
            {status === 'failed' && `第 ${exec?.failedAtStepNo} 步失败`}
            {status === 'completed' && '已完成'}
            {status === 'rolledback' && '已撤回并核对'}
          </span>
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--muted)', fontWeight: 700 }}>
          进度 {doneCount}/{total}
        </span>
      </div>
      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${total ? (doneCount / total) * 100 : 0}%` }} />
      </div>

      <div className="exec-bar-row">
        <label className="failure-select">
          <IconBolt width={15} height={15} style={{ color: 'var(--warn)' }} />
          指定失败步骤
          <select
            className="select"
            value={failureStepNo ?? ''}
            disabled={busy || status === 'paused'}
            onChange={(e) => setFailureStepNo(e.target.value === '' ? null : Number(e.target.value))}
            aria-label="指定在哪一步模拟失败"
          >
            <option value="">不注入失败（正常执行）</option>
            {plan.steps.map((s) => (
              <option key={s.no} value={s.no}>
                第 {s.no} 步 · {KIND_TEXT[s.kind]}（{s.from} → {s.to.length > 22 ? s.to.slice(0, 20) + '…' : s.to}）
              </option>
            ))}
          </select>
        </label>
        {failureStepNo != null && (
          <span style={{ fontSize: 11.5, color: 'var(--warn-ink)', fontWeight: 650 }}>
            失败步的改名不会生效，前面已成功的步骤可整体撤回
          </span>
        )}
      </div>

      {status === 'failed' && exec?.failureMessage && (
        <div className="banner error" style={{ marginBottom: 0 }}>
          <IconAlert width={16} height={16} style={{ marginTop: 2 }} />
          <div>{exec.failureMessage}</div>
        </div>
      )}

      <div className="exec-bar-row">
        {(status === 'idle' || status === 'completed' || status === 'rolledback') && (
          <button
            className="btn btn-primary"
            onClick={() => startRun()}
            disabled={staleBlocking}
            title={staleBlocking ? '清单与当前目录不一致，请先处理下方「计划失效」问题' : undefined}
          >
            <IconPlay width={15} height={15} />
            {status === 'rolledback' ? '重新执行清单' : status === 'completed' ? '再执行一遍' : '开始执行清单'}
          </button>
        )}
        {status === 'running' && (
          <button className="btn btn-warn" onClick={pauseRun}>
            <IconPause width={15} height={15} /> 暂停
          </button>
        )}
        {status === 'paused' && (
          <>
            <button className="btn btn-primary" onClick={resumeRun}>
              <IconPlay width={15} height={15} /> 继续自动执行
            </button>
            <button className="btn" onClick={stepOnce}>
              <IconStep width={15} height={15} /> 单步执行
            </button>
          </>
        )}
        {(status === 'failed' || status === 'paused' || status === 'completed') && exec?.applied.length ? (
          <button className="btn btn-danger" onClick={rollback}>
            <IconUndo width={15} height={15} /> 撤回本次执行
          </button>
        ) : null}
        {status === 'rolledback' && (
          <button
            className="btn btn-success"
            onClick={() => {
              setFailureStepNo(null);
              startRun(null);
            }}
            title="清除失败注入，从还原后的目录完整再跑一次"
          >
            <IconRefresh width={15} height={15} /> 清除失败注入并完整重试
          </button>
        )}
        <button className="btn" onClick={() => saveCurrentRecord()} title="把原预览、清单、执行结果与回滚核对存入浏览器记录">
          <IconSave width={15} height={15} /> 保存练习记录
        </button>
        <button className="btn btn-ghost" onClick={() => setView('records')}>
          <IconRecord width={15} height={15} /> 查看记录
        </button>
      </div>

      {blockingStaleList.length > 0 && (!exec || exec.applied.length === 0) && (
        <div className="banner error" style={{ marginBottom: 0, flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div style={{ display: 'flex', gap: 10 }}>
            <IconAlert width={16} height={16} style={{ marginTop: 2 }} />
            <div>
              <div className="banner-title">计划已经不成立：预览后模拟目录发生了变化</div>
              {blockingStaleList.map((p, i) => (
                <div key={i} style={{ marginTop: 3 }}>· {p.message}</div>
              ))}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingLeft: 26 }}>
            {externalChange && (
              <button className="btn btn-sm btn-danger" onClick={revertExternalChange}>
                <IconExternal width={13} height={13} /> 撤销外部改动并恢复目录
              </button>
            )}
            <button className="btn btn-sm" onClick={generatePlan}>
              <IconRefresh width={13} height={13} /> 按当前目录重新生成清单
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function PlanPanel() {
  const { plan, planStale, planDirty, generatePlan } = useWorkbench();
  const notes = planStale.filter((p) => p.code === 'extra-file' || p.code === 'dir-drift');

  return (
    <div>
      {plan ? (
        <div className="plan-narrative">
          <IconSwap width={18} height={18} />
          <div>
            <b>这份清单怎么避免覆盖：</b>
            <div style={{ marginTop: 3 }}>{summarizePlan(plan)}</div>
          </div>
        </div>
      ) : (
        <div className="plan-narrative">
          <IconInfo width={18} height={18} />
          <div>
            可执行的预览是一份<b>有顺序的改名清单</b>：普通项按占用依赖顺序直接改名；互换 / 三项互占 / 仅大小写同名的环节，
            会先把循环上的一项移到唯一临时名，再依次落位，最后归位。请先到「预览与校验」生成清单。
          </div>
        </div>
      )}

      {plan && planDirty && (
        <div className="banner warn">
          <IconRefresh width={16} height={16} style={{ marginTop: 2 }} />
          <div style={{ flex: 1 }}>
            <div className="banner-title">规则或手工目标已修改，当前清单是旧预览的快照</div>
            直接点「开始执行」会自动按最新预览重新生成清单；也可以立即更新，步骤顺序会随之重算。
          </div>
          <button className="btn btn-sm btn-warn" style={{ marginLeft: 'auto', flex: '0 0 auto' }} onClick={generatePlan}>
            <IconRefresh width={13} height={13} /> 立即更新清单
          </button>
        </div>
      )}

      {notes.length > 0 && (
        <div className="banner warn">
          <IconInfo width={16} height={16} style={{ marginTop: 2 }} />
          <div>
            <div className="banner-title">目录中的计划外变化（不阻塞）</div>
            {notes.map((p, i) => (
              <div key={i}>· {p.message}</div>
            ))}
          </div>
        </div>
      )}

      <ExecutionBar />

      {plan && (
        <>
          <div className="section-title">
            <IconStep width={15} height={15} style={{ color: 'var(--primary)' }} />
            有序改名清单（按执行顺序）
          </div>
          <StepTimeline />

          <MovedItemsTable />

          <div className="section-title">
            <IconRecord width={15} height={15} style={{ color: 'var(--primary)' }} />
            执行日志
          </div>
          <LogConsole />

          <RollbackReportCard />
        </>
      )}
    </div>
  );
}
