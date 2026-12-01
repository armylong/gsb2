import { useRef, useState } from 'react';
import { useStore } from '../store/StoreContext';
import { Timeline } from './Timeline';
import { EventPanel, EventDatingForm } from './EventPanel';
import { RelationPanel } from './RelationPanel';
import { SourcePanel } from './SourcePanel';
import { monthDomain, yearDomain, type ViewDomain } from './calendar';
import { exportJson, exportMarkdown, parseChronicleFile } from '../core/exporter';

type Tab = 'relations' | 'sources' | 'newEvent';

export function App() {
  const { shape, dispatch, analysis } = useStore();
  const [domain, setDomain] = useState<ViewDomain>(() => yearDomain(1928));
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('relations');
  const [focusSource, setFocusSource] = useState<string | undefined>(undefined);
  const [toast, setToast] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  const flash = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2600);
  };

  const download = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const onImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const state = parseChronicleFile(text);
      dispatch({ type: 'replaceAll', state, label: `导入 ${file.name}` });
      flash(`已导入 ${state.events.length} 个事件、${state.relations.length} 条关系，选中 ${state.selectedIds.length} 项`);
    } catch (err) {
      alert(`导入失败：${(err as Error).message}`);
    }
  };

  const openSource = (sourceId: string) => {
    setOpenEventId(null);
    setFocusSource(sourceId);
    setTab('sources');
  };

  const shiftYear = (delta: number) => {
    if (domain.mode === 'month' && domain.month !== null) {
      const total = domain.year * 12 + (domain.month - 1) + delta;
      setDomain(monthDomain(Math.floor(total / 12), (total % 12) + 1));
    } else {
      setDomain(yearDomain(domain.year + delta));
    }
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <h1>口述史年表</h1>
          <small>本地编辑 · 模糊日期不钉死 · 所有改动保留依据</small>
        </div>
        <div className="toolbar">
          <button className="btn" onClick={() => dispatch({ type: 'undo' })} disabled={!shape.past.length}
            title={shape.past.length ? `撤销：${shape.past[shape.past.length - 1].label}` : '没有可撤销的操作'}>
            ↶ 撤销{shape.past.length ? `（${shape.past.length}）` : ''}
          </button>
          <button className="btn" onClick={() => download('年表-带依据.md', exportMarkdown(shape.state), 'text/markdown')}>
            导出 Markdown 年表
          </button>
          <button className="btn" onClick={() => download('年表数据.json', exportJson(shape.state), 'application/json')}>
            导出 JSON
          </button>
          <button className="btn" onClick={() => fileInput.current?.click()}>读回 JSON</button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportFile(f);
              e.target.value = '';
            }}
          />
          <button
            className="btn"
            onClick={() => {
              if (confirm('清空当前编辑并重置为内置演示资料？（可撤销）')) {
                dispatch({ type: 'resetDemo' });
                setDomain(yearDomain(1928));
                flash('已重置为演示资料');
              }
            }}
          >
            重置演示资料
          </button>
        </div>
      </header>

      <main className="layout">
        <section className="main-pane">
          <div className="view-controls">
            <div className="nav">
              <button className="btn-icon" onClick={() => shiftYear(-1)}>‹</button>
              <div className="domain-label">
                {domain.mode === 'year'
                  ? `${domain.year} 年（全年视图）`
                  : `${domain.year} 年 ${domain.month} 月（月份视图）`}
              </div>
              <button className="btn-icon" onClick={() => shiftYear(1)}>›</button>
            </div>
            <div className="seg">
              <button
                className={`seg-btn ${domain.mode === 'year' ? 'active' : ''}`}
                onClick={() => setDomain(yearDomain(domain.year))}
              >
                全年
              </button>
              <button
                className={`seg-btn ${domain.mode === 'month' ? 'active' : ''}`}
                onClick={() => setDomain(monthDomain(domain.year, domain.month ?? 1))}
              >
                月份
              </button>
            </div>
            <div className="muted small">
              提示：全年视图点月份刻度可放大；没有日精度的事件在月份视图仍是整条，不会钉到 1 号
            </div>
          </div>

          <Timeline
            state={shape.state}
            analysis={analysis.byId}
            domain={domain}
            onOpenEvent={setOpenEventId}
            onOpenSource={openSource}
            onToggleSelect={(id) => dispatch({ type: 'toggleSelect', eventId: id })}
            onZoomToMonth={(y, m) => setDomain(monthDomain(y, m))}
          />

          <div className="event-strip">
            <div className="strip-title">
              全部事件（{shape.state.events.length}）
              {analysis.cycles.length > 0 && <span className="danger small"> · {analysis.cycles.length} 组循环矛盾</span>}
            </div>
            {shape.state.events.map((e) => {
              const node = analysis.byId[e.id];
              return (
                <button
                  key={e.id}
                  className={`chip ${node.inCycle || node.infeasible ? 'conflict' : ''} ${
                    shape.state.selectedIds.includes(e.id) ? 'selected' : ''
                  }`}
                  onClick={() => setOpenEventId(e.id)}
                >
                  {e.title}
                  <small>{e.dating.kind === 'order' ? '仅先后' : e.dating.kind === 'exact' ? '确知' : '范围'}</small>
                </button>
              );
            })}
          </div>
        </section>

        <aside className="side-pane">
          <div className="tabs">
            {([
              ['relations', '先后关系'],
              ['sources', '资料'],
              ['newEvent', '新建事件'],
            ] as [Tab, string][]).map(([k, label]) => (
              <button key={k} className={`tab ${tab === k ? 'active' : ''}`} onClick={() => setTab(k)}>
                {label}
              </button>
            ))}
          </div>

          <div className="tab-body">
            {openEventId && (
              <EventPanel
                eventId={openEventId}
                onClose={() => setOpenEventId(null)}
                onOpenSource={openSource}
              />
            )}
            {!openEventId && tab === 'relations' && (
              <RelationPanel onOpenEvent={setOpenEventId} />
            )}
            {!openEventId && tab === 'sources' && (
              <SourcePanel
                key={focusSource ?? 'all'}
                focusSourceId={focusSource}
                onOpenEvent={setOpenEventId}
              />
            )}
            {!openEventId && tab === 'newEvent' && (
              <div className="panel">
                <h3>新建事件</h3>
                <EventDatingForm onDone={() => setTab('relations')} />
              </div>
            )}
          </div>
        </aside>
      </main>

      {toast && <div className="toast">{toast}</div>}
      <footer className="footnote">
        演示资料均为虚构。数据保存在浏览器 localStorage；导出 JSON 可完整读回（原始精度、选中事件、关系依据）。
        内置材料分两组：南城纺织厂（可前后参照推小范围）与码头行会（循环矛盾）。
      </footer>
    </div>
  );
}
