# 内部设备故障公告 · HTML 安全净化与预览

面向维护人员的本地公告编辑/预览应用。核心净化能力完全自研(不依赖 DOMPurify 等第三方净化库),针对多命名空间混排反转、原始文本上下文逃逸、注释与畸形属性截断、嵌套模板与二次挂载变异等高阶绕过手法做了体系化防御。

## 运行

```bash
npm install
npm run dev        # 开发预览(默认本机端口)
npm test           # Playwright + 本机 Chrome 跑全部安全回归
npm run build      # 类型检查 + 产物构建(dist/)
```

打开页面后:
- **编辑与预览**:左侧粘贴公告 HTML → 「净化并预览」。右侧为 `sandbox=""` 沙箱预览帧(禁脚本/表单/弹窗,第二道防线),下方展示净化输出与风控明细(每一条被拦截的元素/属性及原因)。
- **安全测试**:内置 60+ 条、覆盖 35+ 类高阶绕过手法的攻击语料,在主文档(无沙箱)真实挂载净化结果,插桩检测脚本执行 / 弹窗 / 外部请求,并做 3 轮「浏览器序列化 → 再净化 → 回挂载」验证幂等。

## 净化器设计(`src/sanitizer.ts`)

三道防线:

1. **浏览器自解析坍缩差异** — 用 `DOMParser`(不执行脚本、不发请求)把输入解析成 DOM。命名空间切换、畸形闭合、注释截断等"解析歧义"在此坍缩为唯一确定的树。
2. **白名单遍历** — 仅保留公告排版所需标签(标题/段落/表格/列表/引用/代码块/链接等);非 HTML 命名空间(svg/math)整体剔除;脚本、样式、原始文本、嵌入、表单类元素连同子树丢弃;`on*` 事件、`style`、`id`/`name`(防 DOM clobbering)等属性一律移除;`href` 做控制字符剥离 + 协议白名单(http/https/mailto/tel)。
3. **自研安全序列化** — 标签名来自硬编码常量,文本与属性值全量转义。输出中不存在原始文本上下文、外部命名空间或未转义断点,因此重复「解析 → 序列化」严格幂等,不会衍生新的危险节点。

## 测试覆盖(`src/attacks.ts` + `tests/sanitize.spec.ts`)

- 基础执行向量(script/事件处理器全家族)
- 多命名空间混排反转(svg/math/annotation-xml/foreignObject、DOMPurify 历史 CVE 手法)
- 原始文本元素逃逸(noscript/textarea/title/xmp/noembed/noframes/plaintext)
- 注释截断与畸形标签(伪注释、条件注释、空字节、反引号、嵌套残缺标签)
- 协议编码混淆(javascript: 大小写/制表符/换行/实体编码/全角伪装、data:、vbscript:)
- 表单与文档劫持(form action/formaction、base、meta refresh、isindex)
- 嵌入与样式外联(iframe srcdoc、object、embed、@import、CSS 背景外联、UI 伪装)
- 嵌套模板与二次挂载变异(template 潜伏、select/table 解析差异、frameset)
- DOM clobbering 与重复属性覆盖

验证标准:真实浏览器渲染 + 模拟交互 + 3 轮序列化回挂载后,**零脚本执行、零弹窗、零非预期外部请求、幂等稳定**;正常公告样本**零误伤**。全部本地闭环,不访问外网。
