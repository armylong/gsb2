import { useMemo, useState } from 'react';
import { Rule, buildTree } from './rule';
import { PRESET_REPLACE, cloneRule } from './presets';
import { RuleEditor } from './components/RuleEditor';
import { TreeView } from './components/TreeView';
import { ConditionPanel } from './components/ConditionPanel';
import { ExperimentPanel } from './components/ExperimentPanel';

export default function App() {
  const [rule, setRule] = useState<Rule>(() => cloneRule(PRESET_REPLACE));
  const [ruleVersion, setRuleVersion] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const tree = useMemo(() => buildTree(rule), [rule]);

  const changeRule = (next: Rule) => {
    setRule(next);
    setRuleVersion((v) => v + 1);
    setSelectedId(null);
  };

  return (
    <main>
      <header>
        <h1>两盒珠子 · 放回与不放回的概率课</h1>
        <p>
          抽出一颗又放回去，和拿在手里不放回，下一次的机会完全不一样。
          在下面编一条最多三步的抽取规则，看看每条分支的分数，再亲手抽一抽做实验。
        </p>
      </header>
      <RuleEditor rule={rule} onChange={changeRule} />
      <TreeView tree={tree} selectedId={selectedId} onSelect={setSelectedId} />
      <ConditionPanel tree={tree} stepCount={rule.steps.length} />
      <ExperimentPanel rule={rule} ruleVersion={ruleVersion} />
    </main>
  );
}
