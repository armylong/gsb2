import { useState } from 'react';
import { useReview } from '../state/store';
import { SAMPLES } from '../core/samples';
import {
  exportAttributionCsvFile,
  exportCellCountsCsvFile,
  exportGridPngFile,
  exportGridSvgFile,
} from '../core/exporters';
import { RulesCard } from './RulesCard';
import { SampleThumb, SectionTitle, SliderField } from './ui';

function IconDownload() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
      <path d="M12 3v12m0 0l-4-4m4 4l4-4M4 21h16" />
    </svg>
  );
}

export function LeftPanel() {
  const store = useReview();
  const [pngBusy, setPngBusy] = useState(false);
  const excludedCount = store.excluded.size;

  const doPng = async () => {
    setPngBusy(true);
    try {
      await exportGridPngFile(store.sample, store.result);
      store.notify('PNG 格图已导出');
    } catch (err) {
      store.notify(`PNG 导出失败: ${err instanceof Error ? err.message : '未知错误'}`);
    } finally {
      setPngBusy(false);
    }
  };

  return (
    <aside className="panel left-panel panel-scroll" aria-label="复核控制台">
      {/* 1 样片 */}
      <section className="card-block">
        <SectionTitle index={1}>点位样片（同一份点叠网格）</SectionTitle>
        <div className="card-block" style={{ gap: 8 }}>
          {SAMPLES.map((s) => (
            <button
              key={s.id}
              className={`sample-card ${store.sampleId === s.id ? 'active' : ''}`}
              onClick={() => store.setSampleId(s.id)}
            >
              <SampleThumb sample={s} />
              <span style={{ minWidth: 0 }}>
                <h4>{s.name}</h4>
                <p>{s.tagline}</p>
              </span>
            </button>
          ))}
        </div>
      </section>

      <hr className="hr" />

      {/* 2 口径 */}
      <section className="card-block">
        <SectionTitle index={2}>课堂计数口径</SectionTitle>
        <button
          className={`opt-card ${store.convention === 'center' ? 'active' : ''}`}
          onClick={() => store.setConvention('center')}
        >
          <span className="opt-head">
            <span className="radio-dot" />
            口径一 · 按圆心落格
          </span>
          <span className="opt-desc">
            每个点按圆心所在格计数；圆心压线/压角时按下方 R2–R5 唯一归一个格。适合「点算在哪个格子里」的常规课堂口径。
          </span>
        </button>
        <button
          className={`opt-card ${store.convention === 'whole' ? 'active' : ''}`}
          onClick={() => store.setConvention('whole')}
        >
          <span className="opt-head">
            <span className="radio-dot" />
            口径二 · 只数整颗圆都在一格
          </span>
          <span className="opt-desc">
            圆点（含半径）完全落在同一格内才计数；任何跨格线、压线、出网格的点都不计入，在清单里写明原因。
          </span>
        </button>
      </section>

      <hr className="hr" />

      {/* 3 网格 */}
      <section className="card-block">
        <SectionTitle index={3}>方格网（可平移 / 旋转 / 调大小）</SectionTitle>
        <div className="mini-grid">
          <SliderField label="列数" value={store.grid.cols} min={1} max={24} onChange={(v) => store.patchGrid({ cols: Math.round(v) })} />
          <SliderField label="行数" value={store.grid.rows} min={1} max={18} onChange={(v) => store.patchGrid({ rows: Math.round(v) })} />
        </div>
        <SliderField label="格距" value={store.grid.cell} min={24} max={200} onChange={(v) => store.patchGrid({ cell: Math.round(v) })} />
        <SliderField label="平移X" value={store.grid.ox} min={-200} max={1100} onChange={(v) => store.patchGrid({ ox: v })} roundDisplay />
        <SliderField label="平移Y" value={store.grid.oy} min={-200} max={900} onChange={(v) => store.patchGrid({ oy: v })} roundDisplay />
        <SliderField label="旋转" value={store.grid.angleDeg} min={-180} max={180} step={1} onChange={(v) => store.patchGrid({ angleDeg: Math.round(v) })} />
        <div className="btn-row">
          <button className="btn sm" onClick={store.resetGrid}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M3 12a9 9 0 109-9 9 9 0 00-6.7 3M3 4v5h5" /></svg>
            恢复样片默认对齐
          </button>
        </div>
      </section>

      <hr className="hr" />

      {/* 4 排除区 */}
      <section className="card-block">
        <SectionTitle index={4}>破损格 · 本次未观察区</SectionTitle>
        <div className="stat-grid">
          <div className="stat-tile warn">
            <div className="v">{excludedCount}</div>
            <div className="k">已勾除格（按格号保存）</div>
          </div>
          <div className="stat-tile gray">
            <div className="v">{store.result.totals.outOfRangeCells}</div>
            <div className="k">超出范围格</div>
          </div>
        </div>
        <p className="stage-hint" style={{ margin: 0 }}>
          在舞台切到「勾除破损格」工具后点击或拖过格子即可勾选；排除选择按 <b>列,行 格号</b> 记录，
          网格平移、旋转、改尺寸后仍然保留。
        </p>
        <button className="btn danger-ghost block" disabled={excludedCount === 0} onClick={store.clearExcluded}>
          一次清空全部勾除（{excludedCount}）
        </button>
      </section>

      <hr className="hr" />

      {/* 5 对比 */}
      <section className="card-block">
        <SectionTitle index={5}>两次计数对比</SectionTitle>
        <div className="btn-row">
          <button className="btn primary sm" onClick={() => store.pinCurrentAsA()}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 9h10M7 13h6" /></svg>
            把当前存为基准 A
          </button>
          <button className="btn sm" onClick={() => store.setTab('compare')}>打开对比页</button>
        </div>
        {store.snapshotA && (
          <div className="stage-hint" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
            <span>基准 A：{store.snapshotA.label}（{store.snapshotA.sampleId === store.sampleId ? '同样片' : '⚠ 不同样片'}）</span>
            <button className="btn sm" onClick={store.clearSnapshotA}>清除</button>
          </div>
        )}
        <button className="btn sm block" onClick={store.loadDemoCompare}>
          载入一键演示对比（自动制造网格/口径/排除差异）
        </button>
      </section>

      <hr className="hr" />

      {/* 6 导出 */}
      <section className="card-block">
        <SectionTitle index={6}>导出复核产物（纯本地）</SectionTitle>
        <button className="btn primary block" onClick={() => { exportGridSvgFile(store.sample, store.result); store.notify('SVG 格图已导出（内含复核元数据）'); }}>
          <IconDownload /> 导出小张格图 · SVG
        </button>
        <button className="btn block" onClick={doPng} disabled={pngBusy}>
          <IconDownload /> {pngBusy ? '正在栅格化…' : '导出小张格图 · PNG（2×）'}
        </button>
        <button className="btn block" onClick={() => { exportAttributionCsvFile(store.result, store.sampleId); store.notify('逐点归属清单 CSV 已导出'); }}>
          <IconDownload /> 导出逐点归属清单 · CSV
        </button>
        <button className="btn sm block" onClick={() => { exportCellCountsCsvFile(store.result, store.sampleId); store.notify('每格计数表 CSV 已导出'); }}>
          附加：每格计数表 · CSV
        </button>
        <p className="stage-hint" style={{ margin: 0 }}>
          格图内含每格数字、状态、点编号与完整参数元数据；CSV 每行一枚点的归属格与规则。
          按 CSV 按「计入格号」分组即可重算每格数字，与格图互相核对。
        </p>
      </section>

      <RulesCard />
    </aside>
  );
}
