import { useCallback, useMemo, useState } from 'react';
import {
  Icon,
  IconSettingsContext,
  getIconDef,
  iconSets,
  setList,
} from './icons';
import type { IconInstance, SetId, Theme } from './icons';
import { ProofBoard, type ProofActions } from './components/ProofBoard';
import { ExportPanel } from './components/ExportPanel';
import { ReopenPanel } from './components/ReopenPanel';
import { MissingPartsControl } from './components/MissingPartsControl';
import { KeyboardWalkthrough, ThemeRegion } from './components/KeyboardWalkthrough';

let uidCounter = 1000;
const nextUid = () => `inst-${Date.now().toString(36)}-${uidCounter++}`;

/** 种子实例：同名两套对照 + 组合款 + 一枚带覆盖色，演示同页混排 */
function seedInstances(): IconInstance[] {
  return [
    { uid: nextUid(), setId: 'aurora', iconName: 'home', size: 40, overrides: {} },
    { uid: nextUid(), setId: 'meridian', iconName: 'home', size: 40, overrides: {} },
    { uid: nextUid(), setId: 'aurora', iconName: 'bell', size: 40, overrides: {} },
    { uid: nextUid(), setId: 'meridian', iconName: 'bell', size: 40, overrides: {} },
    { uid: nextUid(), setId: 'aurora', iconName: 'heart', size: 40, overrides: {} },
    { uid: nextUid(), setId: 'meridian', iconName: 'heart', size: 40, overrides: {} },
    {
      uid: nextUid(),
      setId: 'meridian',
      iconName: 'spark',
      size: 44,
      // 覆盖只落在本枚的 sparkle layer 上；gift/rocket 里的 shared.sparkle 不受影响
      overrides: { sparkle: '#7c3aed' },
    },
    { uid: nextUid(), setId: 'aurora', iconName: 'gift', size: 44, overrides: {} },
    { uid: nextUid(), setId: 'meridian', iconName: 'rocket', size: 44, overrides: {} },
    { uid: nextUid(), setId: 'aurora', iconName: 'badge', size: 44, overrides: {} },
  ];
}

export default function App() {
  const [instances, setInstances] = useState<IconInstance[]>(seedInstances);
  const [isolated, setIsolated] = useState(true);
  const [removedPartIds, setRemovedPartIds] = useState<ReadonlySet<string>>(new Set());
  const [lastExportedSvg, setLastExportedSvg] = useState<string | null>(null);
  const [walkSet, setWalkSet] = useState<SetId>('aurora');
  const [demoTheme, setDemoTheme] = useState<Theme>('light');

  const actions: ProofActions = useMemo(
    () => ({
      add: (setId, iconName) =>
        setInstances((prev) => [...prev, { uid: nextUid(), setId, iconName, size: 40, overrides: {} }]),
      duplicate: (uid) =>
        setInstances((prev) =>
          prev.flatMap((i) =>
            i.uid === uid
              ? [i, { ...i, uid: nextUid(), overrides: { ...i.overrides } }]
              : [i],
          ),
        ),
      remove: (uid) => setInstances((prev) => prev.filter((i) => i.uid !== uid)),
      move: (uid, dir) =>
        setInstances((prev) => {
          const idx = prev.findIndex((i) => i.uid === uid);
          const target = idx + dir;
          if (idx < 0 || target < 0 || target >= prev.length) return prev;
          const next = [...prev];
          [next[idx], next[target]] = [next[target], next[idx]];
          return next;
        }),
      switchSet: (uid, setId) =>
        setInstances((prev) =>
          // 换套装后旧 layer 覆盖可能对不上，清掉覆盖，避免错配颜色
          prev.map((i) => (i.uid === uid ? { ...i, setId, overrides: {} } : i)),
        ),
      setSize: (uid, size) =>
        setInstances((prev) => prev.map((i) => (i.uid === uid ? { ...i, size } : i))),
      setOverride: (uid, layerId, color) =>
        setInstances((prev) =>
          prev.map((i) => {
            if (i.uid !== uid) return i;
            const overrides = { ...i.overrides };
            if (color === null) delete overrides[layerId];
            else overrides[layerId] = color;
            return { ...i, overrides };
          }),
        ),
    }),
    [],
  );

  const togglePart = useCallback((partId: string) => {
    setRemovedPartIds((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  }, []);

  const settings = useMemo(() => ({ isolated }), [isolated]);

  return (
    <IconSettingsContext.Provider value={settings}>
      <div className="app-shell">
        <header className="app-header">
          <h1>图标校样台 <span>Icon Proof Bench</span></h1>
          <p className="subtitle">
            两套同名不同形的图标套装 · 实例级 id 隔离与配色覆盖 · 自包含 SVG 导出与复检
          </p>
        </header>

        <nav className="toc" aria-label="页面分区">
          <a href="#section-proof">① 同页混排校样</a>
          <a href="#section-theme">② 浅色/深色与覆盖色</a>
          <a href="#section-keyboard">③ 键盘走查</a>
          <a href="#section-export">④ 导出样稿</a>
          <a href="#section-reopen">⑤ 重开复检</a>
          <a href="#section-missing">⑥ 缺料模拟</a>
        </nav>

        <main>
          <section id="section-proof" className="panel">
            <h2>① 同页混排校样</h2>
            <ThemeRegion theme="light">
              <ProofBoard
                instances={instances}
                actions={actions}
                isolated={isolated}
                onToggleIsolated={setIsolated}
                removedPartIds={removedPartIds}
              />
            </ThemeRegion>
          </section>

          <section id="section-theme" className="panel">
            <h2>② 浅色 / 深色默认色与单枚覆盖</h2>
            <div className="theme-switch-row">
              <span>演示区域：</span>
              {setList.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`btn ${demoTheme === 'light' && walkSet === s.id ? 'btn-primary' : ''}`}
                  onClick={() => {
                    setWalkSet(s.id);
                    setDemoTheme('light');
                  }}
                >
                  浅色区 · {s.label}
                </button>
              ))}
              {setList.map((s) => (
                <button
                  key={`d-${s.id}`}
                  type="button"
                  className={`btn ${demoTheme === 'dark' && walkSet === s.id ? 'btn-primary' : ''}`}
                  onClick={() => {
                    setWalkSet(s.id);
                    setDemoTheme('dark');
                  }}
                >
                  深色区 · {s.label}
                </button>
              ))}
            </div>
            <ThemeRegion theme={demoTheme} className="theme-demo-region">
              <ThemeColorDemo setId={walkSet} />
            </ThemeRegion>
          </section>

          <section id="section-keyboard" className="panel">
            <h2>③ 按钮形态与键盘走查</h2>
            <div className="walk-set-row">
              <span>走查使用套装：</span>
              {setList.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className={`btn ${walkSet === s.id ? 'btn-primary' : ''}`}
                  onClick={() => setWalkSet(s.id)}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <ThemeRegion theme="light">
              <KeyboardWalkthrough setId={walkSet} />
            </ThemeRegion>
          </section>

          <section id="section-export" className="panel">
            <ThemeRegion theme="light">
              <ExportPanel
                instances={instances}
                removedPartIds={removedPartIds}
                onExported={(svg) => setLastExportedSvg(svg)}
              />
            </ThemeRegion>
          </section>

          <section id="section-reopen" className="panel">
            <ThemeRegion theme="light">
              <ReopenPanel
                instances={instances}
                removedPartIds={removedPartIds}
                lastExportedSvg={lastExportedSvg}
              />
            </ThemeRegion>
          </section>

          <section id="section-missing" className="panel">
            <MissingPartsControl
              removedPartIds={removedPartIds}
              onToggle={togglePart}
              onReset={() => setRemovedPartIds(new Set())}
            />
          </section>
        </main>

        <footer className="app-footer">
          <p>
            调色板：{Object.values(iconSets).map((s) => `${s.label} ${s.palette.primary.light}/${s.palette.primary.dark}`).join('　')}
          </p>
        </footer>
      </div>
    </IconSettingsContext.Provider>
  );
}

/** 同区三枚：一枚指定颜色，另外两枚继续走主题默认色，互不影响 */
function ThemeColorDemo({ setId }: { setId: SetId }) {
  const [pinned, setPinned] = useState<string | null>('#dc2626');
  const icons: { name: string; layer: string }[] = [
    { name: 'star', layer: 'body' },
    { name: 'bell', layer: 'body' },
    { name: 'heart', layer: 'body' },
  ];

  return (
    <div>
      <p className="panel-desc">
        同一区域内三枚图标共享主题默认色；只给第一枚指定固定色，后两枚仍随浅色/深色默认色变化。
      </p>
      <div className="theme-demo-row">
        {icons.map((item, idx) => {
          const overrides = idx === 0 && pinned ? { [item.layer]: pinned } : {};
          const def = getIconDef(setId, item.name);
          return (
            <div key={item.name} className="theme-demo-cell">
              <Icon
                setId={setId}
                iconName={item.name}
                size={48}
                overrides={overrides}
                label={`${def?.label}${idx === 0 && pinned ? '（指定颜色）' : '（默认色）'}`}
              />
              <code>{item.name}</code>
              <em>{idx === 0 && pinned ? `指定 ${pinned}` : '主题默认色'}</em>
            </div>
          );
        })}
      </div>
      <div className="pin-row">
        <label className="mini-control">
          第一枚指定颜色
          <input type="color" value={pinned ?? '#dc2626'} onChange={(e) => setPinned(e.target.value)} />
        </label>
        <button type="button" className="link-btn" onClick={() => setPinned(null)}>
          清除指定色（回到默认）
        </button>
      </div>
    </div>
  );
}
