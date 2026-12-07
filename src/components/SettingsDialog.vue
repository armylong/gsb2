<script setup lang="ts">
import { ref } from 'vue'
import BaseDialog from './BaseDialog.vue'

defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()

const settings = ref<Record<string, string>>({
  pageSize: '20',
  theme: 'system',
  timezone: 'Asia/Shanghai',
  currency: 'CNY',
  notify: 'email',
  language: 'zh-CN',
  density: 'comfortable',
  autoSave: 'on',
})

const sections = [
  { key: 'pageSize', label: '每页条数', options: ['10', '20', '50', '100'] },
  { key: 'theme', label: '外观主题', options: ['浅色', '深色', '跟随系统'] },
  { key: 'timezone', label: '时区', options: ['Asia/Shanghai', 'UTC', 'Europe/London'] },
  { key: 'currency', label: '结算币种', options: ['CNY', 'USD', 'EUR'] },
  { key: 'notify', label: '通知方式', options: ['站内信', '邮件', '短信'] },
  { key: 'language', label: '界面语言', options: ['简体中文', 'English', '日本語'] },
  { key: 'density', label: '表格密度', options: ['紧凑', '舒适', '宽松'] },
  { key: 'autoSave', label: '自动保存', options: ['开启', '关闭'] },
]
</script>

<template>
  <BaseDialog :open="open" kind="主框 B" title="偏好设置" @close="emit('close')">
    <p class="settings-intro">
      这是结构完全不同的第二个主框：没有子框，内容刻意超出高度。
      滚动只发生在框内, 底部操作栏始终可见。
    </p>

    <div v-for="(section, i) in sections" :key="section.key" class="form-row">
      <label :for="`set-${section.key}`">{{ i + 1 }}. {{ section.label }}</label>
      <select :id="`set-${section.key}`" v-model="settings[section.key]">
        <option v-for="opt in section.options" :key="opt" :value="opt">
          {{ opt }}
        </option>
      </select>
    </div>

    <div class="form-row">
      <label for="set-note">附加说明</label>
      <textarea
        id="set-note"
        rows="4"
        placeholder="再填一段文字, 试试 Tab 焦点圈和框内滚动"
      />
    </div>

    <template #footer>
      <button type="button" class="btn" @click="emit('close')">取消</button>
      <button type="button" class="btn btn-primary" data-autofocus @click="emit('close')">
        保存设置
      </button>
    </template>
  </BaseDialog>
</template>
