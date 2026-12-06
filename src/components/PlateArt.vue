<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ artId: string }>()
const title = computed(() => {
  const map: Record<string, string> = {
    panel: '前面板正视图',
    paperPath: '走纸路径侧视图',
    terminalStrip: '机背端子排',
    linkage: '笔架连杆机构',
    gearTrain: '走纸齿轮组',
    bridge: '测量电桥',
    trimmer: '零点校准电位器',
    penTip: '笔尖与纸面',
  }
  return map[props.artId] ?? '示意图'
})
</script>

<template>
  <div class="art" role="img" :aria-label="title">
    <svg v-if="artId === 'panel'" viewBox="0 0 640 360" class="art-svg">
      <rect x="38" y="26" width="564" height="300" rx="10" class="ink-fill-paper" />
      <rect x="38" y="26" width="564" height="300" rx="10" class="ink-line" />
      <path d="M96 60 H544 V168 H96 Z" class="ink-line-thin" />
      <path d="M120 144 H520" class="ink-line" />
      <g class="ink-tick">
        <path v-for="i in 21" :key="i" :d="`M${120 + (i - 1) * 20} 144 v${i % 5 === 1 ? -18 : -10}`" />
      </g>
      <text x="120" y="120" class="ink-label">40</text>
      <text x="310" y="120" class="ink-label mid">60</text>
      <text x="504" y="120" class="ink-label">80</text>
      <path d="M150 86 H300 V150 H150 Z" class="ink-line-thin dash" />
      <text x="164" y="106" class="ink-label-sm">读数窗</text>
      <path d="M340 96 h120" class="ink-line-thin" />
      <text x="348" y="88" class="ink-label-sm">记录纸走向</text>

      <g class="ink-line">
        <circle cx="150" cy="220" r="26" />
        <circle cx="222" cy="220" r="26" />
        <circle cx="294" cy="220" r="26" />
      </g>
      <path d="M150 220 l-14 -13 M150 220 l19 3" class="ink-line-thin" />
      <path d="M222 220 h17 M294 220 l-12 -16" class="ink-line-thin" />
      <rect x="430" y="198" width="58" height="44" rx="8" class="ink-line" />
      <circle cx="459" cy="220" r="12" class="ink-line-thin" />
      <text x="498" y="224" class="ink-label-sm">抬落</text>
      <text x="122" y="270" class="ink-label-sm">电源</text>
      <text x="196" y="270" class="ink-label-sm">走纸</text>
      <text x="268" y="270" class="ink-label-sm">笔位</text>

      <g class="ink-line-thin">
        <circle v-for="i in 6" :key="i" :cx="180 + (i - 1) * 42" cy="300" r="4.5" />
      </g>
      <text x="300" y="304" class="ink-label-sm">量程跳线孔</text>

      <g class="callout">
        <circle cx="580" cy="74" r="12" />
        <text x="580" y="78">1</text>
        <circle cx="580" cy="220" r="12" />
        <text x="580" y="224">2</text>
        <circle cx="580" cy="266" r="12" />
        <text x="580" y="270">3</text>
        <circle cx="516" cy="220" r="12" />
        <text x="516" y="224">4</text>
        <circle cx="580" cy="300" r="12" />
        <text x="580" y="304">5</text>
      </g>
    </svg>

    <svg v-else-if="artId === 'paperPath'" viewBox="0 0 640 360" class="art-svg">
      <rect x="70" y="40" width="440" height="280" rx="6" class="ink-line-thin" />
      <g class="ink-line">
        <circle cx="150" cy="90" r="42" />
        <circle cx="150" cy="90" r="9" />
        <circle cx="430" cy="284" r="36" />
        <circle cx="430" cy="284" r="8" />
      </g>
      <circle cx="228" cy="150" r="13" class="ink-line" />
      <circle cx="300" cy="132" r="13" class="ink-line" />
      <path d="M192 100 H360 V150 H420 V210 H400" class="ink-line dash" />
      <rect x="336" y="164" width="16" height="86" class="ink-line" />
      <path d="M354 176 l28 -14" class="ink-line" />
      <path d="M354 206 l34 -16" class="ink-line" />
      <path d="M316 210 h84" class="ink-line-thin" />
      <rect x="380" y="198" width="26" height="40" rx="3" class="ink-line" />
      <path d="M406 218 h22" class="ink-line-thin" />
      <text x="250" y="176" class="ink-label-sm">阻尼辊</text>
      <text x="365" y="250" class="ink-label-sm">记录笔</text>
      <text x="420" y="190" class="ink-label-sm">主动辊</text>
      <text x="118" y="146" class="ink-label-sm">送纸盘</text>
      <text x="406" y="326" class="ink-label-sm">收纸盘</text>

      <g class="callout">
        <circle cx="86" cy="90" r="12" /><text x="86" y="94">1</text>
        <circle cx="204" cy="150" r="12" /><text x="204" y="154">2</text>
        <circle cx="406" cy="218" r="12" /><text x="406" y="222">4</text>
        <circle cx="470" cy="284" r="12" /><text x="470" y="288">5</text>
        <circle cx="316" cy="118" r="12" /><text x="316" y="122">3</text>
      </g>
    </svg>

    <svg v-else-if="artId === 'terminalStrip'" viewBox="0 0 640 360" class="art-svg">
      <rect x="76" y="60" width="488" height="238" rx="8" class="ink-fill-paper" />
      <rect x="76" y="60" width="488" height="238" rx="8" class="ink-line" />
      <rect x="112" y="96" width="416" height="92" rx="4" class="ink-line" />
      <g class="ink-line-thin">
        <line v-for="i in 11" :key="i" :x1="112 + (i - 1) * 37.8" y1="96" :x2="112 + (i - 1) * 37.8" y2="188" />
      </g>
      <g class="ink-line">
        <circle v-for="i in 10" :key="i" :cx="131 + (i - 1) * 37.8" cy="128" r="7" />
        <path v-for="i in 10" :key="`s${i}`" :d="`M${131 + (i - 1) * 37.8 - 11} 128 h22`" />
      </g>
      <g class="ink-label-sm">
        <text v-for="i in 10" :key="`n${i}`" :x="131 + (i - 1) * 37.8" y="166" text-anchor="middle">{{ i }}</text>
        <text v-for="i in 10" :key="`t${i}`" :x="131 + (i - 1) * 37.8" y="182" text-anchor="middle" class="tiny">
          {{ ['L', 'N', 'PE', '4', '5', 'I+', 'I-', 'SH', 'A', 'B'][i - 1] }}
        </text>
      </g>
      <rect x="112" y="228" width="92" height="32" rx="4" class="ink-line-thin" />
      <text x="216" y="250" class="ink-label-sm">0.5 A 慢断保险</text>
      <path d="M158 228 v-18" class="ink-line-thin" />
      <text x="112" y="46" class="ink-label-sm">机背端子排 · 俯视</text>

      <g class="callout">
        <circle cx="96" cy="128" r="12" /><text x="96" y="132">1</text>
        <circle cx="62" cy="128" r="12" /><text x="62" y="132">2</text>
        <circle cx="96" cy="176" r="12" /><text x="96" y="180">4</text>
        <circle cx="96" cy="226" r="12" /><text x="96" y="230">5</text>
        <circle cx="96" cy="276" r="12" /><text x="96" y="280">6</text>
      </g>
    </svg>

    <svg v-else-if="artId === 'linkage'" viewBox="0 0 640 360" class="art-svg">
      <rect x="70" y="62" width="500" height="76" class="ink-fill-paper" />
      <path d="M70 62 H570 M70 138 H570" class="ink-line-thin" />
      <g class="ink-line">
        <circle cx="180" cy="176" r="9" />
        <circle cx="470" cy="176" r="9" />
        <circle cx="180" cy="236" r="9" />
        <circle cx="470" cy="236" r="9" />
        <path d="M180 176 L470 176 M180 236 L470 236 M180 176 L180 236 M470 176 L470 236" />
      </g>
      <path d="M180 206 H470" class="ink-line-thin dash" />
      <path d="M180 176 L246 236 L470 236" class="ink-line-thin" />
      <rect x="150" y="146" width="60" height="20" rx="3" class="ink-line" />
      <path d="M150 156 H128" class="ink-line" />
      <path d="M128 156 L118 138" class="ink-line" />
      <path d="M118 138 L112 100" class="ink-line-thin" />
      <rect x="486" y="180" width="52" height="30" rx="3" class="ink-line" />
      <text x="512" y="200" class="ink-label-sm mid">配重</text>
      <path d="M470 214 v22" class="ink-line" />
      <path d="M470 236 l20 12" class="ink-line-thin" />
      <text x="120" y="130" class="ink-label-sm">记录笔</text>
      <text x="70" y="52" class="ink-label-sm">记录纸（上方为纸面）</text>
      <text x="248" y="256" class="ink-label-sm">平行连杆</text>

      <g class="callout">
        <circle cx="254" cy="176" r="12" /><text x="254" y="180">1</text>
        <circle cx="330" cy="206" r="12" /><text x="330" y="210">2</text>
        <circle cx="546" cy="180" r="12" /><text x="546" y="184">4</text>
        <circle cx="470" cy="268" r="12" /><text x="470" y="272">5</text>
        <circle cx="128" cy="100" r="12" /><text x="128" y="104">6</text>
      </g>
    </svg>

    <svg v-else-if="artId === 'gearTrain'" viewBox="0 0 640 360" class="art-svg">
      <g class="ink-line">
        <rect x="64" y="144" width="66" height="66" rx="4" />
        <circle cx="176" cy="176" r="46" />
        <circle cx="276" cy="176" r="32" />
        <circle cx="358" cy="176" r="22" />
        <circle cx="432" cy="176" r="50" />
        <circle cx="176" cy="176" r="10" />
        <circle cx="276" cy="176" r="8" />
        <circle cx="358" cy="176" r="6" />
        <circle cx="432" cy="176" r="12" />
      </g>
      <g class="ink-tick">
        <line v-for="i in 18" :key="`g1${i}`" :x1="176 + 40 * Math.cos((i * Math.PI) / 9)" :y1="176 + 40 * Math.sin((i * Math.PI) / 9)" :x2="176 + 46 * Math.cos((i * Math.PI) / 9)" :y2="176 + 46 * Math.sin((i * Math.PI) / 9)" />
        <line v-for="i in 16" :key="`g4${i}`" :x1="432 + 43 * Math.cos((i * Math.PI) / 8)" :y1="176 + 43 * Math.sin((i * Math.PI) / 8)" :x2="432 + 50 * Math.cos((i * Math.PI) / 8)" :y2="176 + 50 * Math.sin((i * Math.PI) / 8)" />
      </g>
      <path d="M64 166 h-18 M432 226 v28" class="ink-line-thin" />
      <text x="64" y="232" class="ink-label-sm">走纸电机</text>
      <text x="146" y="250" class="ink-label-sm">一级</text>
      <text x="252" y="232" class="ink-label-sm">二级</text>
      <text x="400" y="266" class="ink-label-sm">主动辊</text>
      <path d="M464 224 l16 12" class="ink-line-thin" />
      <text x="486" y="244" class="ink-label-sm">啮合间隙</text>
      <g class="callout">
        <circle cx="48" cy="120" r="12" /><text x="48" y="124">1</text>
        <circle cx="176" cy="112" r="12" /><text x="176" y="116">2</text>
        <circle cx="276" cy="132" r="12" /><text x="276" y="136">3</text>
        <circle cx="432" cy="112" r="12" /><text x="432" y="116">4</text>
        <circle cx="494" cy="260" r="12" /><text x="494" y="264">5</text>
      </g>
    </svg>

    <svg v-else-if="artId === 'bridge'" viewBox="0 0 640 360" class="art-svg">
      <g class="ink-line">
        <path d="M320 66 L192 170 L320 274 L448 170 Z" />
        <path d="M320 66 V34 M320 274 V310" />
        <path d="M192 170 H110 M448 170 H530" />
      </g>
      <g class="ink-line-thin">
        <rect x="218" y="122" width="54" height="20" rx="2" transform="rotate(-37 245 132)" />
        <rect x="368" y="122" width="54" height="20" rx="2" transform="rotate(37 395 132)" />
        <rect x="218" y="198" width="54" height="20" rx="2" transform="rotate(37 245 208)" />
        <rect x="368" y="198" width="54" height="20" rx="2" transform="rotate(-37 395 208)" />
      </g>
      <circle cx="320" cy="170" r="22" class="ink-line" />
      <path d="M320 148 v-36" class="ink-line-thin" />
      <text x="320" y="100" class="ink-label-sm mid">检流计</text>
      <text x="210" y="132" class="ink-label-sm">R1</text>
      <text x="380" y="132" class="ink-label-sm">传感器</text>
      <text x="210" y="224" class="ink-label-sm">量程</text>
      <text x="380" y="224" class="ink-label-sm">量程</text>
      <text x="246" y="40" class="ink-label-sm">5 V</text>
      <path d="M320 310 h34" class="ink-line-thin" />
      <text x="362" y="314" class="ink-label-sm">接地</text>
      <g class="callout">
        <circle cx="320" cy="34" r="12" /><text x="320" y="38">1</text>
        <circle cx="160" cy="132" r="12" /><text x="160" y="136">2</text>
        <circle cx="438" cy="132" r="12" /><text x="438" y="136">3</text>
        <circle cx="352" cy="170" r="12" /><text x="352" y="174">4</text>
      </g>
    </svg>

    <svg v-else-if="artId === 'trimmer'" viewBox="0 0 640 360" class="art-svg">
      <rect x="150" y="92" width="200" height="160" rx="8" class="ink-line" />
      <rect x="178" y="120" width="144" height="52" rx="4" class="ink-line-thin" />
      <circle cx="250" cy="206" r="30" class="ink-line" />
      <path d="M250 206 l22 -20" class="ink-line" />
      <path d="M250 176 v-26" class="ink-line-thin" />
      <path d="M250 236 v24" class="ink-line-thin" />
      <path d="M178 146 H140 M322 146 H360 M196 236 H150 M304 236 H360" class="ink-line-thin" />
      <path d="M394 110 v98" class="ink-line" />
      <g class="ink-tick">
        <path v-for="i in 9" :key="i" :d="`M394 ${112 + (i - 1) * 12} h${i % 2 ? 10 : 6}`" />
      </g>
      <text x="416" y="126" class="ink-label-sm">四分之一圈刻度</text>
      <text x="178" y="80" class="ink-label-sm">RP1 · 10 kΩ 多圈</text>
      <text x="140" y="270" class="ink-label-sm">零点输入</text>
      <text x="250" y="318" class="ink-label-sm mid">后盖内侧</text>
      <g class="callout">
        <circle cx="120" cy="120" r="12" /><text x="120" y="124">1</text>
        <circle cx="120" cy="190" r="12" /><text x="120" y="194">2</text>
        <circle cx="426" cy="108" r="12" /><text x="426" y="112">3</text>
      </g>
    </svg>

    <svg v-else-if="artId === 'penTip'" viewBox="0 0 640 360" class="art-svg">
      <rect x="96" y="112" width="448" height="26" rx="2" class="ink-fill-paper" />
      <path d="M96 112 H544 M96 138 H544" class="ink-line" />
      <path d="M96 96 H544" class="ink-line-thin" />
      <path d="M112 96 v40 M530 96 v40" class="ink-line-thin" />
      <text x="320" y="88" class="ink-label-sm mid">记录纸（纸面朝下）</text>
      <path d="M320 138 L320 210" class="ink-line-thin" />
      <path d="M320 210 l-9 -30 l9 -14 l9 14 Z" class="ink-line" />
      <path d="M320 210 v22" class="ink-line" />
      <text x="344" y="204" class="ink-label-sm">笔尖</text>
      <rect x="150" y="180" width="80" height="16" rx="2" class="ink-line-thin" />
      <rect x="410" y="180" width="80" height="16" rx="2" class="ink-line-thin" />
      <path d="M230 188 H410" class="ink-line-thin dash" />
      <text x="150" y="216" class="ink-label-sm">压纸板</text>
      <text x="410" y="216" class="ink-label-sm">压纸板</text>
      <path d="M320 238 v18 M320 256 l-8 -8 M320 256 l8 -8" class="ink-line-thin" />
      <text x="336" y="264" class="ink-label-sm">抬笔 4 mm</text>
      <path d="M320 138 l-22 6" class="ink-line-thin" />
      <text x="248" y="156" class="ink-label-sm">接触点</text>
      <g class="callout">
        <circle cx="356" cy="196" r="12" /><text x="356" y="200">1</text>
        <circle cx="320" cy="106" r="12" /><text x="320" y="110">2</text>
        <circle cx="170" cy="188" r="12" /><text x="170" y="192">3</text>
        <circle cx="360" cy="250" r="12" /><text x="360" y="254">4</text>
      </g>
    </svg>

    <svg v-else viewBox="0 0 640 360" class="art-svg">
      <rect x="120" y="80" width="400" height="200" class="ink-line dash" />
      <text x="320" y="190" class="ink-label mid">暂无图示</text>
    </svg>
  </div>
</template>
