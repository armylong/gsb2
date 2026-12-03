<script setup lang="ts">
/**
 * ReuseGuide —— 说明如何把 error-nav 内核套到别的表单（页面底部）。
 * 内容为静态文档 + 一小段用法示例，不参与表单逻辑。
 */
const snippet = `// 1. 每个表单一个 hub
const hub = createErrorHub()

// 2. 控件上写稳定 key（动态列表用业务 uid，不要用下标）
//    <input data-field-key="caption:cap_3:text" />

// 3. 折叠/分步表单注册「怎么找到它」的钩子
hub.setStepNavigator(async (issue) => {
  step.value = issue.step          // 回到对应步骤
  await nextTick()
})
hub.registerAnchor({
  key: 'caption:cap_3:text',
  step: 2,
  reveal: async () => { panelOpen.value = true; await nextTick() },
})

// 4. 控制器接你的同步规则与延迟异步检查
const ctrl = new FormErrorController({
  hub,
  getState: () => form,
  validate: validateMyForm,          // 每次编辑全量重算
  buildAsyncTasks: buildMyAsync,    // 带代次守卫，旧结果自动丢弃
})

// 5. 模板：<ErrorSummary :hub> + 字段下 <FieldError/> <NextIssueButton/>
//    输入事件里：ctrl.notifyChange(fieldKey)`
</script>

<template>
  <section class="reuse-guide" aria-labelledby="reuse-title">
    <h2 id="reuse-title">这套办法怎么套到别的表单</h2>
    <div class="reuse-guide__grid">
      <div>
        <h3>五个可复用的零件</h3>
        <ol class="reuse-guide__list">
          <li><code>ErrorHub</code>：问题列表、稳定锚点注册表、定位/上下项/焦点与滚动，与业务无关。</li>
          <li><code>FormErrorController</code>：同步校验 + 延迟异步检查编排；会话与车道代次保证旧结果不覆盖新状态。</li>
          <li><code>AsyncGate</code>：每条检查车道的 token 守卫，迟到结果直接作废。</li>
          <li><code>ErrorSummary / FieldError / NextIssueButton</code>：摘要列表、字段错误、字段旁「去下一项」。</li>
          <li><code>CollapsePanel</code>：可键盘操作的折叠区，定位时由 <code>reveal</code> 钩子自动展开。</li>
        </ol>
        <h3>身份原则</h3>
        <p>
          锚点 key 绑定业务身份（如图注 <code>uid</code>、字段名），摘要里的「图注 2」只是按当前顺序
          派生的展示文案。所以交换两条图注顺序、删掉一条之后，摘要依然能定位到眼下的那个输入框。
        </p>
      </div>
      <div class="reuse-guide__code">
        <pre><code>{{ snippet }}</code></pre>
      </div>
    </div>
  </section>
</template>
