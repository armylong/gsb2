import { SCENARIOS } from '../src/data/scenarios'
import { calcMatch, trialTie, effectiveRules, fmtScore } from '../src/engine/scoring'
import type { Correction } from '../src/types'

for (const scenario of SCENARIOS) {
  console.log('====', scenario.name)
  for (const match of scenario.matches) {
    const rules = effectiveRules(scenario.baseRules, match)
    const result = calcMatch(scenario, match, scenario.baseRules, [] as Correction[])
    console.log(`-- ${match.name}  provisional=${result.provisional} tieGroups=${JSON.stringify(result.tieGroups)}`)
    for (const tr of result.teams) {
      const name = scenario.teams.find((t) => t.id === tr.teamId)!.name
      const parts = tr.components.map((c) =>
        c.status === 'pending' ? `[待定:${c.pendingReason?.slice(0, 12)}…]` : fmtScore(c.value),
      )
      console.log(`   #${tr.rank ?? '?'} ${name}: [${parts.join(', ')}] total=${fmtScore(tr.total)}`)
    }
    for (const g of result.tieGroups) {
      const trial = trialTie(scenario, g, rules, match.tieSeeds)
      console.log(
        `   tie trial decided=${trial.decided} order=${trial.order
          .map((id) => scenario.teams.find((t) => t.id === id)!.name)
          .join(' > ')}`,
      )
      trial.steps.forEach((s, i) => console.log(`      step${i + 1}: ${s.note}`))
    }
  }
}
