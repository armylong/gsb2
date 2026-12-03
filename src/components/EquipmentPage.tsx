import { store, useAppState } from '../store';
import { quickRun } from '../quick';
import type { EquipmentFilter, EquipmentStatus } from '../types';

interface Device {
  id: string;
  name: string;
  category: string;
  location: string;
  status: EquipmentStatus;
  lastCheck: string;
}

const DEVICES: Device[] = [
  { id: 'GSB-EQ-001', name: '台锯（滑台锯）', category: '锯切', location: 'A 区 · 锯切工位', status: 'available', lastCheck: '2026-12-02' },
  { id: 'GSB-EQ-002', name: '带锯 350', category: '锯切', location: 'B 区 · 设备演示台', status: 'maintenance', lastCheck: '2026-12-03' },
  { id: 'GSB-EQ-003', name: '压刨 300', category: '刨削', location: 'A 区 · 刨削区', status: 'maintenance', lastCheck: '2026-11-29' },
  { id: 'GSB-EQ-004', name: '平刨 250', category: '刨削', location: 'A 区 · 刨削区', status: 'available', lastCheck: '2026-12-01' },
  { id: 'GSB-EQ-005', name: '振荡砂光机', category: '打磨', location: 'C 区 · 打磨区', status: 'available', lastCheck: '2026-12-03' },
  { id: 'GSB-EQ-006', name: '中央除尘系统', category: '环保', location: '车间东北角', status: 'retired', lastCheck: '2026-10-18' },
];

const CHECK_ITEMS: Array<{ key: keyof ReturnType<typeof currentChecks>; label: string }> = [
  { key: 'lock', label: '安全锁、防护罩与急停按钮完好' },
  { key: 'emergencyStop', label: '急停断电响应正常' },
  { key: 'blade', label: '锯片 / 刀具无裂纹、磨损在限内' },
  { key: 'lubrication', label: '传动皮带张紧、润滑点已加油' },
  { key: 'grounding', label: '接地可靠，除尘风管无堵塞' },
];

function currentChecks() {
  return { lock: false, lubrication: false, blade: false, grounding: false, emergencyStop: false };
}

const STATUS_META: Record<EquipmentStatus, { label: string; cls: string }> = {
  available: { label: '可用', cls: 'status-available' },
  maintenance: { label: '维护中', cls: 'status-maintenance' },
  retired: { label: '停用待报废', cls: 'status-retired' },
};

const FILTERS: Array<{ id: EquipmentFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'available', label: '🟢 可用' },
  { id: 'maintenance', label: '🟡 维护中' },
];

/** 示例页二：设备管理。筛选、清单、巡检进度与日志都与面板命令共享 store。 */
export function EquipmentPage() {
  const equipment = useAppState().equipment;
  const filtered = equipment.filter === 'all' ? DEVICES : DEVICES.filter((d) => d.status === equipment.filter);
  const checkedCount = CHECK_ITEMS.filter((c) => equipment.checks[c.key]).length;
  const checklistProgress = Math.round((checkedCount / CHECK_ITEMS.length) * 100);
  const displayProgress = equipment.inspecting ? equipment.progress : checklistProgress;

  const toggleCheck = (key: keyof typeof equipment.checks) => {
    store.set((s) => ({ equipment: { ...s.equipment, checks: { ...s.equipment.checks, [key]: !s.equipment.checks[key] } } }));
  };

  return (
    <div className="equipment-page">
      <section className="page-hero">
        <div className="page-hero-main">
          <div className="page-hero-icon" aria-hidden="true">🛠️</div>
          <div>
            <div className="page-hero-meta">
              <span className="chip">规范</span>
              <span className="chip chip-ghost">更新于 2026-12-03</span>
              <span className="chip chip-live">● 数据与命令面板实时联动</span>
            </div>
            <h1>设备管理</h1>
            <p className="page-summary">
              台账状态、筛选与巡检清单都可以直接在本页操作；也可以按 <kbd>⌘K</kbd> 搜索「巡检」「筛选」「台账」，
              用键盘执行同名动作——执行后这里的表格、进度条与日志会立刻变化。
            </p>
            <div className="page-hero-actions">
              <button type="button" className="btn btn-primary" onClick={() => void quickRun({ type: 'equip-inspect' }, '设备巡检')} disabled={equipment.inspecting}>
                🔍 {equipment.inspecting ? `巡检中 ${equipment.progress}%` : '开始一轮巡检'}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => void quickRun({ type: 'equip-copy-ledger' }, '复制台账编号')}>
                🔖 复制台账编号
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="card ledger-card" id="sec-ledger">
        <div className="card-head">
          <div>
            <h2>设备台账</h2>
            <p>共 {DEVICES.length} 台 · 当前显示 {filtered.length} 台{equipment.filter !== 'all' ? `（筛选：${FILTERS.find((f) => f.id === equipment.filter)?.label.replace(/^\S+\s/, '')}）` : ''}</p>
          </div>
          <div className="segmented" role="group" aria-label="按状态筛选设备">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`segment${equipment.filter === f.id ? ' is-active' : ''}`}
                aria-pressed={equipment.filter === f.id}
                onClick={() => store.set((s) => ({ equipment: { ...s.equipment, filter: f.id } }))}
              >
                {f.label}
              </button>
            ))}
            <button
              type="button"
              className={`segment${equipment.filter === 'retired' ? ' is-active' : ''}`}
              aria-pressed={equipment.filter === 'retired'}
              onClick={() => store.set((s) => ({ equipment: { ...s.equipment, filter: 'retired' } }))}
            >
              ⚪ 停用
            </button>
          </div>
        </div>
        <div className="table-wrap">
          <table className="doc-table device-table">
            <thead>
              <tr>
                <th>编号</th><th>设备</th><th>类别</th><th>位置</th><th>状态</th><th>最近检查</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((d) => {
                const meta = STATUS_META[d.status];
                return (
                  <tr key={d.id}>
                    <td className="mono">{d.id}</td>
                    <td className="strong-cell">{d.name}</td>
                    <td>{d.category}</td>
                    <td>{d.location}</td>
                    <td><span className={`status-badge ${meta.cls}`}>{meta.label}</span></td>
                    <td className="mono">{d.lastCheck}</td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={6} className="table-empty">该状态下没有设备</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <div className="equip-grid">
        <section className="card inspection-card" id="sec-inspection">
          <div className="card-head">
            <div>
              <h2>巡检清单</h2>
              <p>逐项核对；面板命令可一键全选 / 重置，或启动模拟巡检</p>
            </div>
            <span className="progress-pct">{displayProgress}%</span>
          </div>
          <div className="progress-bar" aria-hidden="true">
            <span className={equipment.inspecting ? 'progress-fill progress-animated' : 'progress-fill'} style={{ width: `${displayProgress}%` }} />
          </div>
          <ul className="check-list">
            {CHECK_ITEMS.map((item) => {
              const checked = Boolean(equipment.checks[item.key]);
              return (
                <li key={item.key}>
                  <button type="button" className={`check-row${checked ? ' is-checked' : ''}`} aria-pressed={checked} onClick={() => toggleCheck(item.key)}>
                    <span className="checkbox">{checked ? '✓' : ''}</span>
                    <span>{item.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="card-actions wrap">
            <button type="button" className="btn btn-primary" onClick={() => void quickRun({ type: 'equip-inspect' }, '设备巡检')} disabled={equipment.inspecting}>
              {equipment.inspecting ? `巡检进行中 ${equipment.progress}%` : '▶ 开始一轮巡检'}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void quickRun({ type: 'equip-check-all' }, '巡检清单全选')}>全部勾选</button>
            <button type="button" className="btn btn-ghost" onClick={() => void quickRun({ type: 'equip-reset-checks' }, '重置巡检清单')}>重置勾选</button>
          </div>
        </section>

        <section className="card log-card">
          <div className="card-head">
            <div>
              <h2>巡检日志</h2>
              <p>命令触发的模拟巡检会实时写入这里</p>
            </div>
            {equipment.lastRunAt && <span className="chip chip-ghost">最近完成 {new Date(equipment.lastRunAt).toLocaleTimeString('zh-CN', { hour12: false })}</span>}
          </div>
          <div className="inspection-log" aria-live="polite">
            {equipment.log.length === 0 && <div className="log-empty">暂无日志。点击「开始一轮巡检」，或在命令面板执行「开始一轮设备巡检」。</div>}
            {equipment.log.map((log) => (
              <div key={log.id} className={`log-line log-${log.tone}`}>
                <span className="log-time">{new Date(log.at).toLocaleTimeString('zh-CN', { hour12: false })}</span>
                <span>{log.text}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="card maintenance-rule-card" id="sec-maintenance-rule">
        <h2>保养周期速查</h2>
        <div className="table-wrap">
          <table className="doc-table">
            <thead><tr><th>设备</th><th>日常保养</th><th>专业保养</th></tr></thead>
            <tbody>
              <tr><td>台锯 / 带锯</td><td>每班清洁台面与锯路</td><td>每 200 小时校准皮带与导板</td></tr>
              <tr><td>压刨 / 平刨</td><td>每班清理刨屑、检查刀片</td><td>每 150 小时磨刀与润滑</td></tr>
              <tr><td>砂光机</td><td>每班检查砂带磨损</td><td>每 300 小时更换轴承</td></tr>
              <tr><td>除尘系统</td><td>每日清灰桶</td><td>每月检查风管与压差</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
