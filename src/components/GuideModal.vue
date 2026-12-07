<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'
import { catalogStore } from '../stores/catalog'

const store = catalogStore

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && store.state.guideOpen) store.toggleGuide(false)
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div v-if="store.state.guideOpen" class="modal-overlay" data-testid="guide-modal" @click="store.toggleGuide(false)">
      <div class="modal" role="dialog" aria-modal="true" aria-label="试用步骤" @click.stop>
        <header class="modal-head">
          <div>
            <h2>三分钟试用脚本：分批加载 + 详情返回定位</h2>
          </div>
          <button type="button" class="console-close" data-testid="guide-close" aria-label="关闭试用步骤" @click="store.toggleGuide(false)">
            ✕
          </button>
        </header>

        <div class="modal-body">
          <div class="guide-step">
            <span class="guide-num">1</span>
            <div>
              <h4>启动并打开列表</h4>
              <p>
                执行 <code>npm install &amp;&amp; npm run dev</code>，浏览器打开
                <code>http://127.0.0.1:5173/</code>。列表共 300 条虚构标本，每页 12 条，
                向下滚动自动请求下一页；工具条可在「按编号 / 按名称」两种排序间切换，
                名称序由拼音键决定，和编号序明显不同。
              </p>
            </div>
          </div>

          <div class="guide-step">
            <span class="guide-num">2</span>
            <div>
              <h4>注入一次加载失败，再单独重试该页</h4>
              <ol>
                <li>先只让第 1 页加载出来（首屏已自动加载），不要继续滚动；</li>
                <li>点右上角「演练台」，在「让第 <code>2</code> 页首次加载失败」处点「武装」；</li>
                <li>关闭抽屉，向下滚动触发第 2 页 —— 该页位置出现红色错误块，其他页不受影响；</li>
                <li>点错误块里的「重试本页」，第 2 页卡片正常补入，日志里能看到 <code>FAIL</code> 后紧跟 <code>OK</code>。</li>
              </ol>
            </div>
          </div>

          <div class="guide-step">
            <span class="guide-num">3</span>
            <div>
              <h4>指定页延迟 + 乱序到达，验证页槽归位</h4>
              <ol>
                <li>演练台里把「延迟第 <code>3</code> 页」设为 <code>1800ms</code> 并「应用」；</li>
                <li>勾选「乱序到达（后页先回）」，把基础延迟拖到 0；</li>
                <li>点列表工具条的「乱序并发 1–4 页」：四个页槽同时骨架屏，响应按页号倒着回来，</li>
                <li>但卡片始终按第 1→4 页的位置归位，不会串行、不会重复；日志中每条 <code>OK pN</code> 的页号与内容一致。</li>
              </ol>
            </div>
          </div>

          <div class="guide-step">
            <span class="guide-num">4</span>
            <div>
              <h4>核心验收：翻到后几页 → 进详情 → 两种返回都回到同一项</h4>
              <ol>
                <li>刷新页面还原配置，滚动到第 5～6 页（例如 <code>sp-0065</code> 附近）；</li>
                <li>先点某张卡的「展开长说明」让卡片变高，记住它在视口中的位置；</li>
                <li>点击该卡片进入详情（URL 形如 <code>/specimen/sp-0065</code>）；</li>
                <li>分别用详情页「← 返回图鉴列表」按钮、以及浏览器后退按钮各试一次：</li>
                <li>列表重新出现后，视口仍停在刚才那张卡片的同一附近位置，高亮框标记目标卡；</li>
                <li>同一条记录在列表中只出现一次（key 为稳定记录 id + 按 id 去重）。</li>
              </ol>
              <div class="guide-note">
                定位依据是点击时拍下的记录 <code>id</code> 与卡片视口偏移，不是页码或滚动像素；
                已展开的长说明状态也会保留。工具条「滚动锚定」开关可对比：关闭后上方补页 / 展开会把正在看的卡片推走。
              </div>
            </div>
          </div>

          <div class="guide-step">
            <span class="guide-num">5</span>
            <div>
              <h4>停留详情期间改动数据：插入 / 删除 / 换排序</h4>
              <ol>
                <li>从第 6 页某张卡片进入详情，打开「演练台」；</li>
                <li>点「＋ 插入一条虚构标本」，再点详情页返回：列表提示已按原记录找回并定位到新页码；</li>
                <li>再次进入同一条详情，在演练台点「删除当前详情标本」：详情立即变成删除态；</li>
                <li>点「返回列表并定位邻近条目」：底部出现琥珀色提示，说明原记录已删、当前定位到哪条邻居，高亮落在邻居卡上，可直接继续向下滚动浏览；</li>
                <li>再进一条详情，在演练台直接切到「按名称」排序后返回：同一条记录在新排序中被重新定位；</li>
                <li>若在旧排序请求未回来时切排序，日志里旧响应标记为 <code>DROP</code>（已丢弃），当前列表只可能是新排序数据。</li>
              </ol>
            </div>
          </div>

          <div class="guide-step">
            <span class="guide-num">6</span>
            <div>
              <h4>详情直链与窄屏长说明</h4>
              <ol>
                <li>详情页「可直接打开的本地链接」展示完整 URL，点「复制本地直链」或「在新标签页打开直链」；</li>
                <li>直接访问 <code>http://127.0.0.1:5173/specimen/sp-0042</code> 可独立打开详情（无列表历史时返回按钮回首页）；</li>
                <li>DevTools 切到 390px 窄屏，打开 <code>sp-0007</code> / <code>sp-0013</code>（带超长追溯码的长说明样例），</li>
                <li>展开长说明、滚动加载后续页，观察超长串换行且当前卡片不发生跳动。</li>
              </ol>
            </div>
          </div>

          <div class="guide-note">
            自动化冒烟：<code>npm run build &amp;&amp; npm run e2e</code>
            （脚本会自行启动 preview，使用本机 Chrome + playwright-core，覆盖失败重试、两种返回定位、删除邻近、换排序重定位、直链与窄屏锚定开关共 29 项检查）。
          </div>
        </div>

        <footer class="modal-foot">
          <button type="button" class="btn btn-primary" data-testid="guide-ok" @click="store.toggleGuide(false)">
            开始试用
          </button>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
