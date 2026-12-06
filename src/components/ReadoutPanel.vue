<script setup lang="ts">
import { computed } from 'vue';
import { useDialStore } from '../lib/store';
import {
  clockToSolar,
  formatDateTime,
  formatMinuteOfDay,
  formatOffset,
  parseIsoDate,
  solarToClock,
} from '../lib/time';
import { computeShadow, polarHourLines, shadowTrack } from '../lib/geometry';
const props = defineProps<{
  onPrint: () => void;
}>();

const { state, decl, daylightInfo, city, datePreset } = useDialStore();

const dateObj = computed(() => parseIsoDate(state.dateIso));
const gnomon = computed(() => ({ kind: state.gnomonKind, length: state.gnomonLength }));
const board = computed(() => ({ size: state.boardSize, rotation: state.boardRotation }));

/** 单时刻：钟面 → 太阳时 → 影尖 */
const single = computed(() => {
  const { solar, hourAngle } = clockToSolar(
    dateObj.value,
    state.clockMinute,
    state.offsetMinutes,
  );
  const shadow = computeShadow(
    state.lat,
    decl.value,
    hourAngle,
    gnomon.value,
    board.value,
  );
  return { solar, hourAngle, shadow };
});

/** 白天轨迹（太阳时整点采样） */
const track = computed(() =>
  shadowTrack(state.lat, decl.value, gnomon.value, board.value, state.trackStep),
);

/** 旧板整数时刻偏差表 */
const trackClock = computed(() =>
  track.value.map((p) => {
    const { clock } = solarToClock(
      dateObj.value,
      p.solarMinuteOfDay,
      state.offsetMinutes,
    );
    return { solarMin: p.solarMinuteOfDay, clock };
  }),
);

/** 旧板整数时刻偏差表 */
const legacyDeviations = computed(() => {
  if (!state.showLegacy) return [];
  const hours = [8, 9, 10, 11, 12, 13, 14, 15, 16];
  const oldLines = polarHourLines(state.legacyLat, state.boardSize, hours);
  return hours.map((hour, i) => {
    const H = (hour - 12) * 15;
    const r = computeShadow(
      state.lat,
      decl.value,
      H,
      gnomon.value,
      { size: state.boardSize, rotation: state.legacyRotation },
    );
    if (r.status === 'below-horizon' || !r.point) {
      return { hour, devMin: null as number | null, shadowAz: null as number | null };
    }
    const shadowAz = Math.atan2(r.point.x, r.point.y) * (180 / Math.PI);
    const lineAz = oldLines[i].boardAzimuth;
    let delta = shadowAz - lineAz;
    delta = ((delta + 180) % 360 + 360) % 360 - 180;
    const dH =
      Math.atan(
        Math.tan(delta * (Math.PI / 180)) /
          Math.sin(Math.abs(state.lat) * (Math.PI / 180)),
      ) *
      (180 / Math.PI);
    return {
      hour,
      devMin: Math.round((dH / 15) * 60),
      shadowAz: Math.round(((shadowAz % 360) + 360) % 360),
    };
  });
});

const daylightText = computed(() => {
  const info = daylightInfo.value;
  if (info.kind === 'polar-night') return '极夜 · 全天无日出';
  if (info.kind === 'polar-day') return '极昼 · 全天太阳不落';
  const h = info.riseHourAngle! / 15;
  const rise = 12 - h;
  const set = 12 + h;
  return `太阳时 ${formatMinuteOfDay(rise * 60)} – ${formatMinuteOfDay(set * 60)} 日出日落`;
});

const statusBadge = computed(() => {
  const s = single.value.shadow.status;
  if (s === 'on-board') return { text: '影尖在板内', cls: 'good' };
  if (s === 'off-board') return { text: '影尖冲出板面', cls: 'warn' };
  return { text: '太阳在地平线下', cls: 'critical' };
});

const clockText = computed(() => {
  const d = new Date(
    Date.UTC(dateObj.value.year, dateObj.value.month - 1, dateObj.value.day) +
      state.clockMinute * 60000,
  );
  return formatDateTime({
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  });
});

const validTrackCount = computed(() => track.value.filter((p) => p.status === 'on-board').length);
const offBoardCount = computed(() => track.value.filter((p) => p.status === 'off-board').length);
</script>

<template>
  <div class="panel">
    <h2>
      校样读数
      <span v-if="city" class="city-tag">{{ city.name }}</span>
    </h2>

    <div class="readout-grid">
      <div class="readout">
        <div class="k">钟面时间（偏移 {{ formatOffset(state.offsetMinutes) }}）</div>
        <div class="v">{{ clockText }}</div>
      </div>
      <div class="readout">
        <div class="k">当地太阳时（图上刻线绑定）</div>
        <div class="v">{{ formatDateTime(single.solar) }}</div>
      </div>
      <div class="readout">
        <div class="k">太阳高度角</div>
        <div
          class="v"
          :class="single.shadow.altitude >= 0 ? 'good' : 'critical'"
        >{{ single.shadow.altitude.toFixed(1) }}°</div>
      </div>
      <div class="readout">
        <div class="k">太阳方位角（正北顺时针）</div>
        <div class="v">{{ single.shadow.azimuth.toFixed(1) }}°</div>
      </div>
      <div class="readout">
        <div class="k">影长（mm）</div>
        <div class="v">
          {{ single.shadow.shadowLength === null ? '—' : single.shadow.shadowLength.toFixed(1) }}
        </div>
      </div>
      <div class="readout">
        <div class="k">落影状态</div>
        <div class="v"><span class="badge" :class="statusBadge.cls">{{ statusBadge.text }}</span></div>
      </div>
    </div>

    <p class="note">
      当日赤纬 {{ decl.toFixed(2) }}° · {{ daylightText }} ·
      上中天高度 {{ daylightInfo.noonAltitude.toFixed(1) }}°
      <template v-if="datePreset"> · {{ datePreset.note }}</template>
    </p>

    <div
      v-if="daylightInfo.kind === 'polar-night'"
      class="polar-night-banner"
    >
      🌑 极夜练习：太阳全天位于地平线以下，底板上没有任何有效落影，日晷整日无法计时。
    </div>

    <div v-if="state.viewMode === 'track'" class="note">
      轨迹共 {{ track.length }} 个白天采样：板内 {{ validTrackCount }} 个、出界 {{ offBoardCount }} 个
      （橙色虚线箭头标出界方向与边）。钟面时刻随偏移可能落在前一天或后一天。
    </div>

    <div v-if="state.viewMode === 'track' && track.length" class="table-wrap">
      <table class="deviation">
        <thead>
          <tr><th>太阳时</th><th>钟面（含日期）</th><th>高度</th><th>影长 mm</th><th>状态</th></tr>
        </thead>
        <tbody>
          <tr v-for="(row, i) in track" :key="row.solarMinuteOfDay">
            <td>{{ formatMinuteOfDay(row.solarMinuteOfDay) }}</td>
            <td>
              {{ trackClock[i].clock.month }}/{{ trackClock[i].clock.day }}
              {{ formatMinuteOfDay(trackClock[i].clock.hour * 60 + trackClock[i].clock.minute) }}
            </td>
            <td>{{ row.altitude.toFixed(1) }}°</td>
            <td>{{ row.shadowLength === null ? '—' : row.shadowLength.toFixed(1) }}</td>
            <td>
              <span
                class="badge"
                :class="row.status === 'on-board' ? 'good' : 'warn'"
              >{{ row.status === 'on-board' ? '板内' : `出${row.exit?.edge ?? '界'}` }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="state.showLegacy" style="margin-top: 14px">
      <h2>旧板整点偏差（正=旧板读数偏快，负=偏慢）</h2>
      <div class="table-wrap">
        <table class="deviation">
          <thead>
            <tr><th>太阳时</th><th>偏差（分钟）</th><th>真实影尖方位</th></tr>
          </thead>
          <tbody>
            <tr v-for="r in legacyDeviations" :key="r.hour">
              <td>{{ r.hour }}:00</td>
              <td :style="{ color: r.devMin === null ? 'var(--text-muted)' : r.devMin > 0 ? 'var(--status-critical)' : r.devMin < 0 ? 'var(--series-blue)' : 'var(--status-good)' }">
                {{ r.devMin === null ? '地平线下' : (r.devMin > 0 ? '+' : '') + r.devMin }}
              </td>
              <td>{{ r.shadowAz === null ? '—' : r.shadowAz + '°' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="note">
        旧板按 {{ state.legacyLat.toFixed(1) }}° 刻线、整体转动 {{ state.legacyRotation }}°，
        与当前 {{ state.lat.toFixed(1) }}° 的真实落点对照。正午行若不为 0，先转动旧板对齐子午线。
      </p>
    </div>

    <button class="print-button" style="margin-top: 16px" @click="props.onPrint()">
      打印 / 导出 PDF（按物理毫米出图）
    </button>
  </div>
</template>

<style scoped>
.city-tag {
  float: right;
  font-size: 12px;
  color: var(--text-muted);
  font-weight: 400;
}
</style>
