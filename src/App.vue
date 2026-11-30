<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import PackageSlot from './components/PackageSlot.vue';
import ReviewPanel from './components/ReviewPanel.vue';
import MergePreview from './components/MergePreview.vue';
import { samplePackageA, samplePackageAFixed, samplePackageB } from './data/samplePackages';
import { buildCardGroups, buildFileGroups, buildMergedPackage, buildSameNameRows, loadSide } from './core/merge';
import { downloadJson, parseInstructionPackage, parseMergedPackage } from './core/io';
import { clearDecisions, restoreDecisions, saveDecision } from './core/store';
import type { CardGroup, InstructionPackage, LoadedSide, MergedPackage } from './core/types';

type Stage = 'load' | 'review' | 'preview' | 'viewer';

const stage = ref<Stage>('load');
const sideA = ref<LoadedSide | null>(null);
const sideB = ref<LoadedSide | null>(null);
const errorA = ref('');
const errorB = ref('');
const groups = ref<CardGroup[]>([]);
const restoredCount = ref(0);
const importedMerged = ref<MergedPackage | null>(null);
const banner = ref('');

const bothLoaded = computed(() => sideA.value !== null && sideB.value !== null);
const fileGroups = computed(() =>
  sideA.value && sideB.value ? buildFileGroups(sideA.value, sideB.value) : [],
);
const sameNameRows = computed(() =>
  sideA.value && sideB.value ? buildSameNameRows(sideA.value, sideB.value) : [],
);
const merged = computed<MergedPackage | null>(() => {
  if (!sideA.value || !sideB.value) return null;
  return buildMergedPackage(sideA.value, sideB.value, groups.value);
});
const confirmedCount = computed(() => groups.value.filter((g) => g.confirmed).length);
const allConfirmed = computed(
  () => groups.value.length > 0 && confirmedCount.value === groups.value.length,
);

async function assignSide(side: 'A' | 'B', pkg: InstructionPackage): Promise<void> {
  const loaded = await loadSide(pkg);
  if (side === 'A') {
    sideA.value = loaded;
    errorA.value = '';
  } else {
    sideB.value = loaded;
    errorB.value = '';
  }
  rebuildGroups();
}

async function readFile(file: File): Promise<unknown> {
  return JSON.parse(await file.text()) as unknown;
}

async function onSlotFile(side: 'A' | 'B', file: File): Promise<void> {
  try {
    const raw = await readFile(file);
    const obj = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
    if (obj.kind === 'merged-package') {
      importedMerged.value = parseMergedPackage(raw);
      stage.value = 'viewer';
      return;
    }
    await assignSide(side, parseInstructionPackage(raw));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (side === 'A') errorA.value = `读入失败:${msg}`;
    else errorB.value = `读入失败:${msg}`;
  }
}

function rebuildGroups(): void {
  if (!sideA.value || !sideB.value) {
    groups.value = [];
    return;
  }
  groups.value = buildCardGroups(sideA.value, sideB.value);
  restoredCount.value = restoreDecisions(groups.value).restored;
  banner.value = restoredCount.value
    ? `检测到 ${restoredCount.value} 张卡片内容与之前确认时完全一致,已沿用当时的保留决定(标记为已确认);内容有变化的卡片需要重新核对。`
    : '';
}

watch([sideA, sideB], () => {
  if (stage.value === 'preview' && !bothLoaded.value) stage.value = 'load';
});

function loadSample(side: 'A' | 'B'): void {
  void assignSide(side, side === 'A' ? samplePackageA : samplePackageB);
}

function loadFixedA(): void {
  if (!sideA.value) return;
  void assignSide('A', samplePackageAFixed);
}

function unload(side: 'A' | 'B'): void {
  if (side === 'A') sideA.value = null;
  else sideB.value = null;
  rebuildGroups();
}

function setSelection(id: string, selection: 'A' | 'B' | 'both'): void {
  const group = groups.value.find((g) => g.id === id);
  if (!group || group.identical) return;
  group.selection = selection;
  group.confirmed = false; // 改动后需要重新确认
  const label =
    selection === 'A'
      ? '保留 A 组版本,跟随该卡的附件引用与跳转按 A 组路径重写。'
      : selection === 'B'
        ? '保留 B 组版本,跟随该卡的附件引用与跳转按 B 组路径重写。'
        : '两个版本都保留:A 组沿用原 id,B 组输出为 __B 后缀的新 id,跳转优先在同一血脉内落点。';
  group.rationale = `手动选择 —— ${label}`;
}

function confirmGroup(id: string): void {
  const group = groups.value.find((g) => g.id === id);
  if (!group) return;
  group.confirmed = true;
  saveDecision(group);
}

function unconfirmGroup(id: string): void {
  const group = groups.value.find((g) => g.id === id);
  if (!group) return;
  group.confirmed = false;
}

function resetAllDecisions(): void {
  clearDecisions();
  rebuildGroups();
}

function startReview(): void {
  stage.value = 'review';
}

function openPreview(): void {
  stage.value = 'preview';
}

function backToReview(): void {
  // 中途取消/返回:两份原包仍完整留在槽位,决定也不丢
  stage.value = 'review';
}

function backToLoad(): void {
  stage.value = 'load';
}

function exportMerged(): void {
  if (!merged.value) return;
  downloadJson(merged.value, 'castle-merged-package.json');
}

function newSession(): void {
  importedMerged.value = null;
  sideA.value = null;
  sideB.value = null;
  groups.value = [];
  stage.value = 'load';
}

const stageSteps = [
  { key: 'load', label: '1. 依次读入两包' },
  { key: 'review', label: '2. 核对卡片与附件' },
  { key: 'preview', label: '3. 浏览器预览并导出' },
] as const;
</script>

<template>
  <div class="app">
    <header class="app__header">
      <h1>纸模拼装包合并预检台</h1>
      <p>两份讲解包按<strong>内容哈希</strong>而不是文件名核对;确认前可完整预览,取消不影响原包。</p>
    </header>

    <!-- 合并包再读入:直接打开,不走核对流程 -->
    <template v-if="stage === 'viewer' && importedMerged">
      <div class="viewer-bar">
        <div>
          <strong>已直接打开合并包:{{ importedMerged.name }}</strong>
          <span class="chip chip--muted">
            来源:{{ importedMerged.sourceInfo.a.name }}({{ importedMerged.sourceInfo.a.revision }})
            × {{ importedMerged.sourceInfo.b.name }}({{ importedMerged.sourceInfo.b.revision }})
          </span>
        </div>
        <button class="btn btn--ghost" type="button" @click="newSession">开始一次新的两包合并</button>
      </div>
      <MergePreview :merged="importedMerged" mode="viewer" />
    </template>

    <template v-else>
      <nav class="stepper">
        <span
          v-for="step in stageSteps"
          :key="step.key"
          class="stepper__item"
          :class="{ active: stage === step.key, done: stage === 'preview' && step.key !== 'preview' }"
        >
          {{ step.label }}
        </span>
      </nav>

      <section v-if="stage === 'load'" class="stage">
        <div class="slots">
          <PackageSlot
            side="A"
            label="第一份讲解包(先读入)"
            :loaded="sideA"
            :error="errorA"
            @load-sample="loadSample('A')"
            @load-file="(f: File) => void onSlotFile('A', f)"
            @unload="unload('A')"
          />
          <PackageSlot
            side="B"
            label="第二份讲解包(后读入)"
            :loaded="sideB"
            :error="errorB"
            @load-sample="loadSample('B')"
            @load-file="(f: File) => void onSlotFile('B', f)"
            @unload="unload('B')"
          />
        </div>

        <div class="stage__actions">
          <button class="btn btn--primary" type="button" :disabled="!bothLoaded" @click="startReview">
            两包都已读入,进入核对
          </button>
          <button v-if="sideA" class="btn btn--ghost" type="button" @click="loadFixedA">
            模拟 A 组送回修正包(1.0 → 1.1,补 flag.svg 与 finishing 卡)
          </button>
          <label class="btn btn--ghost">
            读入合并包(.json,直接打开预览)
            <input
              data-testid="merged-input"
              type="file"
              accept="application/json,.json"
              hidden
              @change="(ev) => { const f = (ev.target as HTMLInputElement).files?.[0]; if (f) void onSlotFile('A', f); }"
            />
          </label>
        </div>

        <aside class="walkthrough">
          <h4>内置材料怎么试一遍</h4>
          <ol>
            <li>两个槽位分别点「载入内置包」:A 包故意缺 <code>assets/flag.svg</code> 且 <code>flag</code> 卡跳不到 <code>finishing</code>;B 包补全了这两处。</li>
            <li>两包都有 <code>assets/parts.svg</code>,名字一样、图不一样;另外四份附件逐字相同,可共用。</li>
            <li><code>flag</code> 卡在两包是逐字相同的重复副本;<code>base</code> 是同一张卡的 r1/r2 两个版本。</li>
            <li>先确认几个决定,再点「模拟 A 组送回修正包」:内容没变的 <code>base</code> 决定会沿用,改版的 <code>flag</code> 需要重新核对。</li>
          </ol>
        </aside>
      </section>

      <section v-else-if="stage === 'review' && sideA && sideB" class="stage">
        <div v-if="banner" class="banner">{{ banner }}</div>
        <div class="stage__actions stage__actions--top">
          <button class="btn btn--ghost" type="button" @click="backToLoad">← 返回换包(原包保留)</button>
          <button class="btn btn--ghost" type="button" @click="resetAllDecisions">清空已记忆的决定</button>
          <button class="btn btn--primary" type="button" @click="openPreview">
            进入完整预览(无需全部确认)
          </button>
          <span class="confirm-progress">已确认 {{ confirmedCount }} / {{ groups.length }}</span>
        </div>
        <ReviewPanel
          :groups="groups"
          :file-groups="fileGroups"
          :same-name-rows="sameNameRows"
          :side-a="sideA"
          :side-b="sideB"
          @set-selection="setSelection"
          @confirm="confirmGroup"
          @unconfirm="unconfirmGroup"
        />
      </section>

      <section v-else-if="stage === 'preview' && merged" class="stage">
        <div class="stage__actions stage__actions--top">
          <button class="btn btn--ghost" type="button" @click="backToReview">← 取消,回到核对(两份原包不动)</button>
          <button class="btn btn--primary" type="button" @click="exportMerged">
            导出合并包 castle-merged-package.json
          </button>
          <span v-if="!allConfirmed" class="hint-warn">还有 {{ groups.length - confirmedCount }} 张卡未确认,仍可导出,但建议先核对完。</span>
          <span v-else class="hint-ok">全部 {{ groups.length }} 张卡片的保留决定均已确认。</span>
        </div>
        <MergePreview :merged="merged" mode="live" />
      </section>
    </template>
  </div>
</template>
