<template>
  <div class="panel selfcheck-panel">
    <header class="panel-head">
      <div>
        <h3>样例自检</h3>
        <p class="muted small">
          覆盖同词跨语境、长词嵌短词、括号内简写、重复整句、人工改文冲突与撤回；每次进入页面自动重跑。
        </p>
      </div>
      <div class="panel-actions">
        <span class="pill" :class="allPassed ? 'pass' : 'fail'">
          {{ passedCount }} / {{ totalChecks }} 通过
        </span>
        <button class="ghost" @click="rerun">重跑</button>
      </div>
    </header>

    <div class="panel-body">
      <article v-for="scenario in scenarios" :key="scenario.id" class="scenario">
        <header class="scenario-head">
          <strong>{{ scenario.title }}</strong>
          <span class="pill" :class="scenarioPassed(scenario) ? 'pass' : 'fail'">
            {{ scenarioPassed(scenario) ? '通过' : '未通过' }}
          </span>
        </header>
        <p class="muted small">{{ scenario.description }}</p>
        <ul class="check-list">
          <li v-for="check in scenario.checks" :key="check.id" :class="{ ok: check.ok }">
            <span class="check-icon">{{ check.ok ? '✓' : '✗' }}</span>
            <div>
              <span>{{ check.title }}</span>
              <p class="muted small">{{ check.detail }}</p>
            </div>
          </li>
        </ul>
        <details v-if="scenario.maps.length" class="maps">
          <summary>查看应用前后文本</summary>
          <div v-for="map in scenario.maps" :key="map.label" class="map-entry">
            <span class="diff-label">{{ map.label }}</span>
            <p><span class="muted">前：</span>{{ map.before }}</p>
            <p><span class="muted">后：</span>{{ map.after }}</p>
          </div>
        </details>
      </article>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { runSelfChecks, type DemoScenario } from '../core/scenarios'

const scenarios = ref<DemoScenario[]>(runSelfChecks())

const totalChecks = computed(() =>
  scenarios.value.reduce((sum, scenario) => sum + scenario.checks.length, 0),
)
const passedCount = computed(() =>
  scenarios.value.reduce(
    (sum, scenario) => sum + scenario.checks.filter((check) => check.ok).length,
    0,
  ),
)
const allPassed = computed(() => passedCount.value === totalChecks.value)

function scenarioPassed(scenario: DemoScenario): boolean {
  return scenario.checks.every((check) => check.ok)
}

function rerun() {
  scenarios.value = runSelfChecks()
}
</script>
