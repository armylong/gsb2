<script setup lang="ts">
import { acceptance } from '../../state/acceptance'
import ToggleRow from './ToggleRow.vue'

/** 示例 01：二态开关组 —— 1 个可操作主开关 + 2 个禁用探针（禁用且开 / 禁用且关）。 */
</script>

<template>
  <section class="example-card" data-example="switch" aria-labelledby="ex-switch-title">
    <header class="example-head">
      <span class="example-index" aria-hidden="true">01</span>
      <div>
        <h2 id="ex-switch-title">二态开关</h2>
        <p>
          主开关可真实操作；另外两行是“不可用”探针。开/关同时由<strong>旋钮位置、对勾图形、文字读数、ARIA</strong>
          四条通道表达，换系统样式后不只靠那圈淡边判断。
        </p>
      </div>
    </header>

    <div class="switch-rows">
      <ToggleRow
        label="课程消息通知"
        description="开课后的直播提醒、作业截止与讨论回复通知。"
        :checked="acceptance.switchMain"
        focus-key="switch-main"
        track-probe="switch-main-track"
        status-probe="switch-status"
        @update="acceptance.switchMain = $event"
      />
      <ToggleRow
        label="自动保存学习进度"
        description="由平台托管的设置，当前环境下不可更改（固定为开启，用来核对“禁用 + 选中”组合）。"
        :checked="true"
        :disabled="true"
        focus-key="switch-disabled-on"
        track-probe="switch-disabled-on-track"
      />
      <ToggleRow
        label="实验性课前预览"
        description="灰度功能，当前账号未开放（固定为关闭，用来核对“禁用 + 未选”组合）。"
        :checked="false"
        :disabled="true"
        focus-key="switch-disabled-off"
        track-probe="switch-disabled-off-track"
      />
    </div>

    <p class="example-footnote">
      键盘：Tab 移动焦点，Space / Enter 切换；禁用开关不进入 Tab 序列，这是原生控件的正确行为。
    </p>
  </section>
</template>
