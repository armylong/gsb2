import { useAppState } from './state/useAppState';
import { builtinForms } from './engine/forms';
import { ScenarioBar } from './components/ScenarioBar';
import { SharedEditor } from './components/SharedEditor';
import { VersionPanel } from './components/VersionPanel';
import { ConflictPanel } from './components/ConflictPanel';
import { RuleDiffPanel } from './components/RuleDiffPanel';

const [formV1, formV2] = builtinForms;

export default function App() {
  const api = useAppState();
  const { active } = api;

  return (
    <>
      <header className="app-header">
        <h1>表单规则对比台</h1>
        <p>
          同一组输入分别试填两版表单，定位「旧版能进下一段、改完规则却被拦住」的具体条件；支持分段往返、
          联动隐藏值保留/清空检查、多方案与关页续比。
        </p>
      </header>

      <div className="layout">
        <ScenarioBar
          scenarios={api.scenarios}
          activeId={api.activeId}
          onSelect={api.selectScenario}
          onAdd={api.addScenario}
          onRename={api.renameScenario}
          onRemove={api.removeScenario}
          onReset={api.resetScenario}
        />

        <RuleDiffPanel v1={formV1} v2={formV2} />

        <ConflictPanel v1={formV1} v2={formV2} values={active.values} />

        <div className="compare-grid">
          <SharedEditor
            fields={builtinForms}
            values={active.values}
            onChange={api.editSharedValue}
          />
          <VersionPanel
            side="v1"
            form={formV1}
            runtime={active.runtime[formV1.versionId]}
            onEditRuntime={(fid, v) => api.editRuntimeValue(formV1.versionId, fid, v)}
            onGotoSection={(s) => api.gotoSection(formV1.versionId, s)}
            onClearEvents={() => api.clearEvents(formV1.versionId)}
            inapplicable={api.inapplicable[formV1.versionId]}
          />
          <VersionPanel
            side="v2"
            form={formV2}
            runtime={active.runtime[formV2.versionId]}
            onEditRuntime={(fid, v) => api.editRuntimeValue(formV2.versionId, fid, v)}
            onGotoSection={(s) => api.gotoSection(formV2.versionId, s)}
            onClearEvents={() => api.clearEvents(formV2.versionId)}
            inapplicable={api.inapplicable[formV2.versionId]}
          />
        </div>
      </div>
    </>
  );
}
