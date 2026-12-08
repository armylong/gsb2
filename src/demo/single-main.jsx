import { mountTip } from '../embed/widget.jsx'

// 宿主演示页: 单个嵌入实例
mountTip(document.getElementById('tip-slot'), { tipId: 'humidity' })
