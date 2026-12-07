/**
 * 应用引导。
 *
 * popstate 探针由 index.html 里的经典脚本（pop-spy-bootstrap.js）在所有
 * ES 模块之前同步注册，监听顺序天然先于 vue-router，因此这里用普通静态
 * import 即可，不必再为加载顺序做动态导入。
 */
import { createApp } from 'vue'
import App from './App.vue'
import { createAppRouter } from './router'
import { bindPopSpy } from './router/popSpy'
import { installGuard } from './store/leaveGuard'
import './styles.css'

// 探针已在经典脚本阶段绑定，这里做存在性校验，再创建 router、安装守卫
bindPopSpy()
const router = createAppRouter()
installGuard(router)

// 仅供本地 e2e 脚本使用的应用内导航钩子（走真实 router，不污染 popSpy 的位置簿记）
;(window as unknown as { __drillPush?: (p: string) => void }).__drillPush = (p: string) => {
  void router.push(p)
}

createApp(App).use(router).mount('#app')
