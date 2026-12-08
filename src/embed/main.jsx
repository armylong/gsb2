import { mountTip } from './widget.jsx'

// 嵌入入口独立打开时: 渲染一条默认提示
mountTip(document.getElementById('tip-root'), { tipId: 'humidity' })
