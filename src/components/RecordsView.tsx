import { useWorkbench } from '../state/WorkbenchContext';
import { downloadRecordJson } from '../engine/storage';
import type { PracticeRecord } from '../engine/types';
import {
  IconAlert,
  IconCheck,
  IconDownload,
  IconRecord,
  IconTrash,
  IconRefresh,
  IconSwap,
} from './icons';

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

const STATUS_TEXT: Record<string, { text: string; cls: string }> = {
  idle: { text: '仅保存预览', cls: 'idle' },
  running: { text: '执行中保存', cls: 'running' },
  paused: { text: '暂停时保存', cls: 'paused' },
  failed: { text: '中途失败', cls: 'failed' },
  completed: { text: '全部完成', cls: 'completed' },
  rolledback: { text: '已撤回核对', cls: 'rolledback' },
};

function RecordDetail({ record }: { record: PracticeRecord }) {
  const { removeRecord, clearAllRecords, loadScenario, setView, setSelectedRecordId } = useWorkbench();
  const status = STATUS_TEXT[record.execution.status] ?? STATUS_TEXT.idle;
  const finalNames = record.execution.finalNames;

  return (
    <div className="record-detail">
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 240 }}>
          <div style={{ fontSize: 17, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 9 }}>
            <IconRecord width={19} height={19} style={{ color: 'var(--primary)' }} />
            {record.scenarioTitle}
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--muted)', marginTop: 4 }}>
            保存于 {formatTime(record.savedAt)} · 目录规则：{record.caseMode === 'insensitive' ? '不区分大小写' : '区分大小写'} ·
            清单 {record.stepsSnapshot.length} 步 · 失败注入：
            {record.execution.failureStepNo == null ? '无' : `第 ${record.execution.failureStepNo} 步`}
          </div>
        </div>
        <span className={`status-pill ${status.cls}`} style={{ position: 'static' }}>
          {status.text}
        </span>
      </div>

      <div className="detail-meta-grid">
        <div className="meta-box">
          <div className="k">规则链（保存时快照）</div>
          <div className="v">{record.rules.length} 条规则</div>
        </div>
        <div className="meta-box">
          <div className="k">手工覆盖项</div>
          <div className="v">{Object.keys(record.overrides).length} 项</div>
        </div>
        <div className="meta-box">
          <div className="k">已执行操作</div>
          <div className="v">{record.execution.applied.length} 步</div>
        </div>
        <div className="meta-box">
          <div className="k">撤回核对</div>
          <div className="v" style={{ color: record.execution.rollback?.ok ? 'var(--ok)' : record.execution.rollback ? 'var(--error)' : 'var(--muted)' }}>
            {record.execution.rollback ? (record.execution.rollback.ok ? '一致 · 无残留' : '发现问题') : '未撤回'}
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
        <button className="btn btn-sm btn-primary" onClick={() => { loadScenario(record.scenarioId); setView('bench'); }}>
          <IconRefresh width={14} height={14} /> 重新练习这个场景
        </button>
        <button className="btn btn-sm" onClick={() => downloadRecordJson(record)}>
          <IconDownload width={14} height={14} /> 导出 JSON
        </button>
        <button className="btn btn-sm btn-danger" onClick={() => removeRecord(record.id)}>
          <IconTrash width={14} height={14} /> 删除记录
        </button>
        <button className="btn btn-sm btn-ghost" onClick={clearAllRecords}>
          清空全部记录
        </button>
      </div>

      <div className="section-title">
        <IconSwap width={15} height={15} style={{ color: 'var(--primary)' }} />
        原预览 vs 实做结果（按文件对照）
      </div>
      <div className="compare-grid">
        <div className="compare-col preview-col">
          <div className="compare-col-head">原预览：规则 + 手工目标</div>
          {record.previewSnapshot.map((row) => (
            <div className="compare-row" key={`p-${row.id}`}>
              <span className="compare-name from" title={row.currentName}>{row.currentName}</span>
              <span className="compare-arrow">→</span>
              <span className="compare-name to" title={row.targetName}>{row.targetName}</span>
            </div>
          ))}
        </div>
        <div className="compare-col actual-col">
          <div className="compare-col-head">实做：保存时目录中的名字</div>
          {record.previewSnapshot.map((row) => {
            const actual = finalNames[row.id] ?? '<缺失>';
            const differs = actual !== row.targetName;
            return (
              <div className={`compare-row ${differs ? 'diff' : ''}`} key={`a-${row.id}`}>
                <span className="compare-name from" title={row.currentName}>{row.currentName}</span>
                <span className="compare-arrow">→</span>
                <span className="compare-name to" title={actual}>
                  {actual}
                  {differs && (
                    <span className="row-badge warn" style={{ marginLeft: 6 }} title="实际结果与原预览目标不同（可能因失败中止或已撤回）">
                      与预览不同
                    </span>
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="section-title">有序清单的实做状态</div>
      <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
        {record.stepsSnapshot.map((step) => {
          const rec = record.execution.records.find((r) => r.step.no === step.no);
          const st = rec?.status ?? 'pending';
          return (
            <div
              key={step.no}
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'center',
                padding: '8px 12px',
                borderBottom: '1px solid #eef0f7',
                background: st === 'failed' ? 'var(--error-soft)' : st === 'done' ? 'var(--ok-soft)' : '#fff',
                fontSize: 12.3,
                flexWrap: 'wrap',
              }}
            >
              <span className="mono" style={{ width: 26, fontWeight: 800, color: 'var(--muted)' }}>#{step.no}</span>
              {st === 'done' ? (
                <IconCheck width={15} height={15} style={{ color: 'var(--ok)' }} />
              ) : st === 'failed' ? (
                <IconAlert width={15} height={15} style={{ color: 'var(--error)' }} />
              ) : (
                <span style={{ width: 15, height: 15, borderRadius: '50%', border: '2px solid var(--border-strong)', display: 'inline-block' }} />
              )}
              <span className="step-kind-badge" style={{ position: 'static' }}>
                {step.kind === 'stage-temp' ? '临时中转' : step.kind === 'finish-temp' ? '临时归位' : '直接改名'}
              </span>
              <span className="mono">
                {step.from} → {step.to}
              </span>
              <span style={{ marginLeft: 'auto', fontWeight: 800, color: st === 'done' ? 'var(--ok)' : st === 'failed' ? 'var(--error)' : 'var(--faint)' }}>
                {st === 'done' ? '已执行' : st === 'failed' ? '模拟失败' : '未执行'}
              </span>
            </div>
          );
        })}
      </div>

      {record.execution.rollback && (
        <div className={`verify-card ${record.execution.rollback.ok ? '' : 'bad'}`} style={{ marginTop: 14 }}>
          <div className="verify-head">
            <IconShieldSmall />
            撤回核对结果
          </div>
          <div className="verify-summary">{record.execution.rollback.summary}</div>
          <div className="verify-meta">
            <span className={`meta-pill ${record.execution.rollback.baselineOk ? 'ok' : 'bad'}`}>
              基线一致：{record.execution.rollback.baselineOk ? '是' : '否'}
            </span>
            <span className={`meta-pill ${record.execution.rollback.originOk ? 'ok' : 'bad'}`}>
              初始原名一致：{record.execution.rollback.originOk ? '是' : '否'}
            </span>
            <span className={`meta-pill ${record.execution.rollback.tempClean ? 'ok' : 'bad'}`}>
              临时名残留：{record.execution.rollback.tempClean ? '无' : record.execution.rollback.tempResidue.join('、')}
            </span>
          </div>
        </div>
      )}

      <div style={{ marginTop: 14 }}>
        <button className="btn btn-ghost btn-sm" onClick={() => setSelectedRecordId(null)}>
          ← 返回记录列表
        </button>
      </div>
    </div>
  );
}

function IconShieldSmall() {
  return <IconCheck width={17} height={17} />;
}

export function RecordsView() {
  const { records, selectedRecordId, setSelectedRecordId, setView, loadScenario } = useWorkbench();
  const active = records.find((r) => r.id === selectedRecordId) ?? records[0] ?? null;

  if (records.length === 0) {
    return (
      <div className="records-view">
        <div className="record-empty" style={{ maxWidth: 640, margin: '60px auto' }}>
          <IconRecord width={40} height={40} style={{ color: 'var(--faint)', marginBottom: 12 }} />
          <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--ink)', marginBottom: 6 }}>还没有练习记录</div>
          <div style={{ marginBottom: 18, fontSize: 13 }}>
            在练习台生成清单并执行（或先保存预览）后，点「保存练习记录」，这里会留下改名前后的对照，重开浏览器也能查看。
          </div>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button className="btn btn-primary" onClick={() => { loadScenario('swap-pair'); setView('bench'); }}>
              <IconSwap width={15} height={15} /> 直接试「两项对调」
            </button>
            <button className="btn" onClick={() => { loadScenario('three-cycle-fail'); setView('bench'); }}>
              <IconAlert width={15} height={15} /> 直接试「中途失败回滚」
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="records-view">
      <div className="records-layout">
        <div className="records-list">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 4px' }}>
            <b style={{ fontSize: 14 }}>练习记录（{records.length}）</b>
            <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--muted)' }}>保存在本机浏览器 localStorage</span>
          </div>
          {records.map((r) => {
            const st = STATUS_TEXT[r.execution.status] ?? STATUS_TEXT.idle;
            const isActive = active?.id === r.id;
            return (
              <button
                key={r.id}
                className={`record-card ${isActive ? 'active' : ''}`}
                onClick={() => setSelectedRecordId(r.id)}
              >
                <span className="record-card-title">
                  <IconRecord width={15} height={15} style={{ color: 'var(--primary)', flex: '0 0 auto' }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.scenarioTitle}</span>
                  <span className={`status-pill ${st.cls}`} style={{ marginLeft: 'auto', flex: '0 0 auto' }}>{st.text}</span>
                </span>
                <span className="record-card-meta">
                  <span>{formatTime(r.savedAt)} · {r.stepsSnapshot.length} 步清单 · {r.execution.applied.length} 步已执行</span>
                  <span>
                    {r.caseMode === 'insensitive' ? '不区分大小写' : '区分大小写'}规则 · 失败注入：{r.execution.failureStepNo == null ? '无' : `第 ${r.execution.failureStepNo} 步`}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
        {active && <RecordDetail record={active} />}
      </div>
    </div>
  );
}
