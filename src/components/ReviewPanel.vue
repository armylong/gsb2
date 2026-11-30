<script setup lang="ts">
import { computed } from 'vue';
import { shortHash } from '../core/canonical';
import type { CardGroup, FileGroup, LoadedSide, SameNameRow } from '../core/types';
import { collectRefs } from '../core/analyze';

const props = defineProps<{
  groups: CardGroup[];
  fileGroups: FileGroup[];
  sameNameRows: SameNameRow[];
  sideA: LoadedSide;
  sideB: LoadedSide;
}>();

const emit = defineEmits<{
  (e: 'set-selection', id: string, selection: 'A' | 'B' | 'both'): void;
  (e: 'confirm', id: string): void;
  (e: 'unconfirm', id: string): void;
}>();

const sortedFileGroups = computed(() =>
  [...props.fileGroups].sort((x, y) => x.occurrences[0].path.localeCompare(y.occurrences[0].path)),
);

function fileStatus(side: 'A' | 'B', path: string): 'ok' | 'missing' {
  const loaded = side === 'A' ? props.sideA : props.sideB;
  return loaded.pkg.files.some((f) => f.path === path) ? 'ok' : 'missing';
}

function jumpStatus(side: 'A' | 'B', target: string): 'ok' | 'missing' {
  const loaded = side === 'A' ? props.sideA : props.sideB;
  return loaded.pkg.cards.some((c) => c.id === target) ? 'ok' : 'missing';
}
</script>

<template>
  <div class="review">
    <section class="panel">
      <h3 class="panel__title">
        ① 卡片核对
        <span class="panel__hint">同 id 归为一组;选择保留哪边,或两边都留</span>
      </h3>

      <article v-for="group in groups" :key="group.id" class="card-group" :class="{ 'is-identical': group.identical }">
        <header class="card-group__head">
          <div>
            <code class="card-group__id">{{ group.id }}</code>
            <span class="card-group__title">{{ group.title }}</span>
          </div>
          <div class="card-group__badges">
            <span v-if="group.identical" class="badge badge--ok">两包同内容</span>
            <span v-else-if="group.variants.length === 2" class="badge badge--warn">同卡不同版本</span>
            <span v-else class="badge badge--muted">仅 {{ group.variants[0].side }} 组</span>
            <span v-if="group.confirmed" class="badge badge--confirm">✓ 已确认</span>
          </div>
        </header>

        <div class="variants">
          <div v-for="v in group.variants" :key="v.side" class="variant" :class="`variant--${v.side.toLowerCase()}`">
            <div class="variant__head">
              <span class="chip" :class="`chip--${v.side.toLowerCase()}`">{{ v.side }} 组版本</span>
              <span class="chip chip--muted">{{ v.card.version ?? '未标版本' }}</span>
              <span class="chip chip--muted">内容哈希 {{ shortHash(v.hash) }}</span>
            </div>
            <ul class="variant__refs">
              <li v-for="ref in collectRefs(v.card)" :key="`${ref.kind}-${ref.target}-${ref.step}`">
                <span class="ref-kind" :class="`ref-kind--${ref.kind}`">
                  {{ ref.kind === 'attachment' ? '附件' : '跳转' }}
                </span>
                <code>{{ ref.target }}</code>
                <span class="ref-label">{{ ref.label }}</span>
                <span
                  class="ref-status"
                  :class="ref.kind === 'attachment'
                    ? (fileStatus(v.side, ref.target) === 'ok' ? 'ok' : 'bad')
                    : (jumpStatus(v.side, ref.target) === 'ok' ? 'ok' : 'bad')"
                >
                  {{
                    ref.kind === 'attachment'
                      ? (fileStatus(v.side, ref.target) === 'ok' ? '本包可解析' : '本包缺此附件')
                      : (jumpStatus(v.side, ref.target) === 'ok' ? '目标存在' : '目标缺失')
                  }}
                </span>
              </li>
            </ul>
          </div>
        </div>

        <div class="decision">
          <div class="decision__options">
            <label v-if="group.variants.some((v) => v.side === 'A')" :class="{ 'is-disabled': group.identical }">
              <input
                type="radio"
                :name="`sel-${group.id}`"
                :checked="group.selection === 'A'"
                :disabled="group.identical"
                @change="emit('set-selection', group.id, 'A')"
              />
              保留 A 组
            </label>
            <label v-if="group.variants.some((v) => v.side === 'B')" :class="{ 'is-disabled': group.identical }">
              <input
                type="radio"
                :name="`sel-${group.id}`"
                :checked="group.selection === 'B'"
                :disabled="group.identical"
                @change="emit('set-selection', group.id, 'B')"
              />
              保留 B 组
            </label>
            <label v-if="group.variants.length === 2" :class="{ 'is-disabled': group.identical }">
              <input
                type="radio"
                :name="`sel-${group.id}`"
                :checked="group.selection === 'both'"
                :disabled="group.identical"
                @change="emit('set-selection', group.id, 'both')"
              />
              两份都保留
            </label>
          </div>
          <p class="decision__rationale">{{ group.rationale }}</p>
          <div class="decision__btns">
            <button v-if="!group.confirmed" class="btn btn--small btn--primary" type="button" @click="emit('confirm', group.id)">
              确认此决定
            </button>
            <button v-else class="btn btn--small btn--ghost" type="button" @click="emit('unconfirm', group.id)">
              撤回确认
            </button>
          </div>
        </div>
      </article>
    </section>

    <section class="panel">
      <h3 class="panel__title">
        ② 附件内容对照
        <span class="panel__hint">按内容哈希归并,不按文件名合并</span>
      </h3>
      <table class="grid">
        <thead>
          <tr><th>内容哈希</th><th>两边出现位置</th><th>结论</th></tr>
        </thead>
        <tbody>
          <tr v-for="fg in sortedFileGroups" :key="fg.hash">
            <td><code>{{ shortHash(fg.hash) }}</code></td>
            <td>
              <span v-for="o in fg.occurrences" :key="`${o.side}-${o.path}`" class="occ">
                <span class="chip" :class="`chip--${o.side.toLowerCase()}`">{{ o.side }}</span>
                <code>{{ o.path }}</code>
              </span>
            </td>
            <td>
              <span v-if="fg.occurrences.length > 1 && !fg.sameContentDifferentPath" class="badge badge--ok">
                同路径同内容,引用共用一份
              </span>
              <span v-else-if="fg.sameContentDifferentPath" class="badge badge--ok">
                内容相同但路径写法不同,合并后共用一份
              </span>
              <span v-else class="badge badge--muted">单包独有,原样保留</span>
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="panel">
      <h3 class="panel__title">
        ③ 同名文件对照
        <span class="panel__hint">同名不等于同内容 —— 引用按卡片所属版本各走各的</span>
      </h3>
      <table class="grid">
        <thead>
          <tr><th>文件路径</th><th>A 组</th><th>B 组</th><th>判定</th></tr>
        </thead>
        <tbody>
          <tr v-for="row in sameNameRows" :key="row.path">
            <td><code>{{ row.path }}</code></td>
            <td><code v-if="row.a">{{ shortHash(row.a.hash) }}</code><span v-else>—</span></td>
            <td><code v-if="row.b">{{ shortHash(row.b.hash) }}</code><span v-else>—</span></td>
            <td>
              <span v-if="row.a && row.b" class="badge" :class="row.sameContent ? 'badge--ok' : 'badge--warn'">
                {{ row.sameContent ? '内容一致' : '同名不同内容,B 版将改存 B组/ 前缀' }}
              </span>
              <span v-else class="badge badge--muted">仅一边存在</span>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  </div>
</template>
