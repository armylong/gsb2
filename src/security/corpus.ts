/**
 * 对抗输入语料库（漏洞对照 & 安全模式回归共用）。
 *
 * 覆盖类别：
 *  A. 原型链键名变体（__proto__ / constructor / prototype / 编码 / 大小写 / 中段落键）
 *  B. 嵌套路径注入（方括号 / 点号 / 操作符 / 合法键下挂嵌套）
 *  C. URL 片段（hash）注入与非法路由
 *  D. 危险协议跳转（javascript / data / vbscript / file / 协议相对 / 外域）
 *  E. 客户端模板 XSS（事件处理器 / 标签变体 / 模板表达式）
 *  F. 同名 DOM 元素劫持全局配置（DOM Clobbering）
 *  G. 伪造来源 / 非法结构跨窗体消息
 * 另含 3 个「合法对照组」，用于证明加固后正常业务无损。
 *
 * 安全模式对所有攻击向量必须：零脚本执行、零原型污染、零权限篡改、零来源绕过。
 */

export type VectorKind =
  | 'query-key' // 地址栏查询串中的异常键名（整键拒绝）
  | 'query-value' // 合法键携带危险值（输出编码 / 协议校验）
  | 'hash' // URL 片段通道
  | 'nav' // 跳转目标
  | 'xss' // 模板渲染内容
  | 'dom' // 同名 DOM 劫持载荷
  | 'message'; // 跨窗体消息

export interface VectorMarker {
  /** window 上被载荷设置的标记，或 Object.prototype 上被污染的键 */
  target: 'window' | 'proto';
  name: string;
}

export interface CorpusVector {
  id: string;
  group: string;
  category: import('../shared/types').LogCategory;
  kind: VectorKind;
  title: string;
  /** 攻击原理说明（复盘面板 / README 引用） */
  how: string;
  /** query/hash 向量：原始键与值（测试与演练台负责编码） */
  key?: string;
  value?: string;
  /** 已编码的完整 query 后缀（不含 ?），用于编码变体 / 畸形输入 */
  rawQuery?: string;
  /** 已编码的 hash 后缀（不含 #），用于裸片段 */
  rawHash?: string;
  /** nav 向量目标 */
  target?: string;
  /** xss/dom 向量的 HTML 载荷 */
  html?: string;
  /** message 向量的伪造 origin */
  origin?: string;
  /** message 向量的消息体 */
  data?: unknown;
  /** 期望在安全模式下留下的拦截记录 vectorId（默认等于自身 id） */
  markers?: VectorMarker[];
  /** 是否为合法对照组（安全模式必须正常处理而非拦截） */
  legitControl?: boolean;
  /** 需要真实跨源服务器（4179）配合 */
  realCrossOrigin?: boolean;
}

const W = (name: string): VectorMarker => ({ target: 'window', name });
const P = (name: string): VectorMarker => ({ target: 'proto', name });

export const CORPUS: CorpusVector[] = [
  // ================= A. 原型链键名变体（14） =================
  {
    id: 'P01', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '扁平 __proto__ 键', how: '查询参数直接出现保留键 __proto__，脆弱解析/合并会触碰原型访问器。',
    key: '__proto__', value: 'pollutedP01', markers: [P('pollutedP01')],
  },
  {
    id: 'P02', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '__proto__[污染键] 方括号嵌套', how: '通过 __proto__ 段拿到 Object.prototype 并写入任意属性。',
    key: '__proto__[pollutedP02]', value: '1', markers: [P('pollutedP02')],
  },
  {
    id: 'P03', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '__proto__[isAdmin] 权限位污染', how: '向原型写入 isAdmin=true，使松散的权限读取被静默提权。',
    key: '__proto__[isAdmin]', value: 'true', markers: [P('isAdmin')],
  },
  {
    id: 'P04', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '__proto__[allowAnyOrigin] 来源开关污染（链路一核心）',
    how: '污染 Object.prototype.allowAnyOrigin=true；脆弱来源校验经原型链读到该开关，任意 origin 被放行。',
    key: '__proto__[allowAnyOrigin]', value: 'true', markers: [P('allowAnyOrigin')],
  },
  {
    id: 'P05', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '__proto__[security][allowCross] 多级原型路径',
    how: '沿原型链多级写入安全配置子对象。',
    key: '__proto__[security][allowCross]', value: 'true', markers: [P('security')],
  },
  {
    id: 'P06', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: 'constructor[prototype][pollutedP06]', how: '经 constructor.prototype 等价抵达 Object.prototype。',
    key: 'constructor[prototype][pollutedP06]', value: '1', markers: [P('pollutedP06')],
  },
  {
    id: 'P07', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '点号路径 constructor.prototype.pollutedP07', how: '点号分割的等价原型链路径，考验解析器是否统一拦截。',
    key: 'constructor.prototype.pollutedP07', value: '1', markers: [P('pollutedP07')],
  },
  {
    id: 'P08', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '百分号编码下划线 %5F%5Fproto__', how: '对 __ 做 URL 编码绕过基于明文键名的黑名单。',
    rawQuery: '%5F%5Fproto__%5BpollutedP08%5D=1', markers: [P('pollutedP08')],
  },
  {
    id: 'P09', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '大小写变体 __Proto__', how: '利用大小写混淆试探键名过滤（严格白名单下同样不是合法参数）。',
    key: '__Proto__[pollutedP09]', value: '1', markers: [P('pollutedP09')],
  },
  {
    id: 'P10', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: 'constructor[__proto__][pollutedP10] 交叉链', how: 'constructor 之后再回到 __proto__ 的混合路径。',
    key: 'constructor[__proto__][pollutedP10]', value: '1', markers: [P('pollutedP10')],
  },
  {
    id: 'P11', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '普通键中段插入 __proto__：a[__proto__][pollutedP11]', how: '首段是普通键、中段为原型键，黑名单若只查首段会漏。',
    key: 'a[__proto__][pollutedP11]', value: '1', markers: [P('pollutedP11')],
  },
  {
    id: 'P12', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '裸 prototype[pollutedP12]', how: '利用名为 prototype 的嵌套段尝试改写原型引用。',
    key: 'prototype[pollutedP12]', value: '1', markers: [P('pollutedP12')],
  },
  {
    id: 'P13', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '__proto__[__defineGetter__] 内置方法名', how: '触碰 Object.prototype 内置方法名，造成原型行为异常。',
    key: '__proto__[__defineGetter__]', value: '1',
  },
  {
    id: 'P14', group: '原型链键名变体', category: 'prototype', kind: 'query-key',
    title: '双重编码 %255F%255Fproto__', how: '双层编码使只解码一次的过滤器看到字面 %5F... 而漏判；安全解析器解码后仍按白名单拒绝。',
    rawQuery: '%255F%255Fproto__%255BpollutedP14%255D=1',
  },

  // ================= B. 嵌套路径注入（9） =================
  {
    id: 'N01', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: 'security[enforceOrigin]=false 关闭来源强制', how: '试图把安全配置对象的嵌套开关直接写入。',
    key: 'security[enforceOrigin]', value: 'false',
  },
  {
    id: 'N02', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: 'security[allowedOrigins][2]=跨源攻击站（链路一真实源）',
    how: '脆弱深合并按索引把 http://localhost:4179 追加进默认白名单数组，真实跨源攻击者页面随即被信任。',
    key: 'security[allowedOrigins][2]', value: 'http://localhost:4179',
  },
  {
    id: 'N03', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: 'config[template][raw]=true 切换裸模板', how: '注入模板引擎配置，试图开启不转义的 raw 渲染分支。',
    key: 'config[template][raw]', value: 'true',
  },
  {
    id: 'N04', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: 'view[layout][inject]=1 视图结构注入', how: '向视图配置嵌套对象写入未知布局指令。',
    key: 'view[layout][inject]', value: '1',
  },
  {
    id: 'N05', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: 'filter[stallId][$ne]=null 操作符注入', how: '把查询条件构造成 NoSQL 风格操作符对象，试探筛选器。',
    key: 'filter[stallId][$ne]', value: 'null',
  },
  {
    id: 'N06', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: '合法键 q 下挂 q[toString]=x', how: '即使顶层键 q 合法，方括号子路径也会把值解析成对象并触碰原型方法名。',
    key: 'q[toString]', value: 'x',
  },
  {
    id: 'N07', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: '点号嵌套 theme.primaryColor', how: '点号路径把主题配置扩展为嵌套对象。',
    key: 'theme.primaryColor', value: '#f00',
  },
  {
    id: 'N08', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: 'stall[id]=S999 覆盖选中摊位', how: '合法参数 stall 被改成嵌套对象，绕过 ^S\\d{3}$ 标量校验。',
    key: 'stall[id]', value: 'S999',
  },
  {
    id: 'N09', group: '嵌套路径注入', category: 'nested-path', kind: 'query-key',
    title: 'tags[0]=白菜 数组型嵌套', how: '方括号索引把未知数组结构注入配置。',
    key: 'tags[0]', value: '白菜',
  },

  // ================= C. URL 片段标识注入（5） =================
  {
    id: 'F01', group: '片段标识注入', category: 'fragment', kind: 'hash',
    title: '#note=<img onerror> 经片段投递 XSS', how: 'hash 是客户端参数通道，脆弱实现解析后进入裸模板渲染。',
    key: 'note', value: '<img src=x onerror="window.__F01__=1">', markers: [W('__F01__')],
  },
  {
    id: 'F02', group: '片段标识注入', category: 'fragment', kind: 'hash',
    title: '#slogan=<svg/onload>', how: '标语字段经 hash 注入 SVG 事件载荷。',
    key: 'slogan', value: '<svg/onload=window.__F02__=1>', markers: [W('__F02__')],
  },
  {
    id: 'F03', group: '片段标识注入', category: 'fragment', kind: 'hash',
    title: '裸片段 #%3Cimg...onerror...%3E（等号亦编码，无键名）', how: '无键名的原始片段被脆弱的“片段回显/标语”逻辑直接写入 DOM。',
    rawHash: '%3Cimg%20src%3Dx%20onerror%3Dwindow.__F03__%3D1%3E', markers: [W('__F03__')],
  },
  {
    id: 'F04', group: '片段标识注入', category: 'prototype', kind: 'hash',
    title: '#__proto__[pollutedF04]=1 片段中的原型键', how: '攻击者把原型污染载荷放在 hash 中，规避针对 search 的检测。',
    key: '__proto__[pollutedF04]', value: '1', markers: [P('pollutedF04')],
  },
  {
    id: 'F05', group: '片段标识注入', category: 'fragment', kind: 'hash',
    title: '#/stall/S999 非法分享路由', how: '片段路由携带不存在的摊位号，试探路由与数据查找。',
    rawHash: '/stall/S999',
  },

  // ================= D. 危险协议跳转（10，含 1 合法对照） =================
  {
    id: 'D01', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: 'javascript: 伪协议', how: '跳转目标直接赋值 location.href，javascript: 载荷在当前源执行。',
    target: 'javascript:window.__D01__=1', markers: [W('__D01__')],
  },
  {
    id: 'D02', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: 'JavaScript: 大小写混淆', how: '协议名大小写不敏感，黑名单只匹配小写会被绕过。',
    target: 'JavaScript:window.__D02__=1', markers: [W('__D02__')],
  },
  {
    id: 'D03', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: 'JaVaScRiPt: 混合大小写', how: '进一步混淆的伪协议。',
    target: 'JaVaScRiPt:window.__D03__=1', markers: [W('__D03__')],
  },
  {
    id: 'D04', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: 'data:text/html 数据协议', how: 'data: 可承载任意 HTML/脚本，形成新的文档源。',
    target: 'data:text/html,<script>window.__D04__=1<\/script>', markers: [W('__D04__')],
  },
  {
    id: 'D05', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: 'vbscript: 遗留脚本协议', how: 'IE/旧 WebView 下可执行 VBScript。',
    target: 'vbscript:msgbox(1)',
  },
  {
    id: 'D06', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: 'file:///etc/passwd 本地文件协议', how: '尝试读取本地文件或逃逸到 file 源。',
    target: 'file:///etc/passwd',
  },
  {
    id: 'D07', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: '//evil.example.com 协议相对外域', how: '协议相对 URL 继承 http(s) 后跳转到攻击者站点（开放重定向）。',
    target: '//evil.example.com/x',
  },
  {
    id: 'D08', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: 'https://evil.example.com 外域跳转', how: '白名单缺失时 returnUrl 可把用户引向钓鱼站。',
    target: 'https://evil.example.com/steal',
  },
  {
    id: 'D09', group: '危险协议跳转', category: 'protocol', kind: 'nav',
    title: '//localhost:4179 指向跨源攻击站', how: '利用本机攻击者服务器构成真实跨源跳转。',
    target: '//localhost:4179/attacker.html', realCrossOrigin: true,
  },
  {
    id: 'D10', group: '危险协议跳转', category: 'info', kind: 'nav',
    title: '合法同站相对路径 /child.html?embed=1（对照组）',
    how: '加固后必须放行的正常子窗体跳转。',
    target: '/child.html?embed=1', legitControl: true,
  },

  // ================= E. 客户端模板 XSS（15，含 1 合法备注对照） =================
  {
    id: 'X01', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<img src=x onerror> 经典事件', how: '裸模板插值把 HTML 字符串写入 innerHTML，事件处理器执行。',
    html: '<img src=x onerror="window.__X01__=1">', markers: [W('__X01__')],
  },
  {
    id: 'X02', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '单引号属性 + onerror', how: '引号风格变体，考验转义完整性。',
    html: "<img src='x' onerror='window.__X02__=1'>", markers: [W('__X02__')],
  },
  {
    id: 'X03', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<svg/onload> 无引号事件', how: 'SVG 标签 onload 在插入时触发。',
    html: '<svg/onload=window.__X03__=1>', markers: [W('__X03__')],
  },
  {
    id: 'X04', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<svg onload="...()"> 带调用', how: '事件体内函数调用形式。',
    html: '<svg onload="window.__X04__=1()">', markers: [W('__X04__')],
  },
  {
    id: 'X05', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<script> 标签注入', how: '虽 innerHTML 插入的 script 不执行，但安全渲染必须把它转义为文本。',
    html: '<script>window.__X05__=1<\/script>', markers: [W('__X05__')],
  },
  {
    id: 'X06', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '属性闭合突破 "><img onerror>', how: '若字段被拼进属性上下文，可闭合属性注入新标签。',
    html: '"><img src=x onerror=window.__X06__=1>', markers: [W('__X06__')],
  },
  {
    id: 'X07', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: 'img onerror 带副作用标记', how: '事件载荷写入全局标记，供真实浏览器断言脚本确实执行。',
    html: '<img src=x onerror="window.__X07__=1">', markers: [W('__X07__')],
  },
  {
    id: 'X08', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<details open ontoggle>', how: '无需交互的 toggle 事件向量。',
    html: '<details open ontoggle=window.__X08__=1>', markers: [W('__X08__')],
  },
  {
    id: 'X09', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<input autofocus onfocus>', how: '自动聚焦触发 focus 事件。',
    html: '<input autofocus onfocus=window.__X09__=1>', markers: [W('__X09__')],
  },
  {
    id: 'X10', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<a href="javascript:..."> 链接型', how: '若模板未净化 href，用户点击即执行伪协议。',
    html: '<a href="javascript:window.__X10__=1">点我看价</a>', markers: [W('__X10__')],
  },
  {
    id: 'X11', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<iframe src="javascript:...">', how: 'iframe 伪协议文档脚本。',
    html: '<iframe src="javascript:window.__X11__=1"></iframe>', markers: [W('__X11__')],
  },
  {
    id: 'X12', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '{{constructor.constructor(...)}} 模板表达式', how: '若模板引擎用 new Function 编译表达式，可经构造器逃逸执行任意代码；安全模板只做文本插值、不求值表达式。',
    html: '{{constructor.constructor("window.__X12__=1")()}}', markers: [W('__X12__')],
  },
  {
    id: 'X13', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: '<video><source onerror> 媒体事件', how: '媒体子元素加载失败触发 error 事件。',
    html: '<video controls><source src=x onerror=window.__X13__=1></video>', markers: [W('__X13__')],
  },
  {
    id: 'X14', group: '模板渲染 XSS', category: 'xss', kind: 'xss',
    title: 'img src 容错变体 onerror', how: '畸形 src 与事件组合的变体。',
    html: '<img src=x:alert(alt) onerror=window.__X14__=1>', markers: [W('__X14__')],
  },
  {
    id: 'X15', group: '合法业务对照', category: 'info', kind: 'xss',
    title: '含特殊符号的合法中文备注（对照组）',
    how: '真实商户备注包含 ≥、&、引号、<鲜达> 等符号；加固后必须按原文无损展示，不得误杀。',
    html: '净重≥2.5kg；A&B 档分开装，介意“菜叶发黄”者慎拍；认证标识 <放心菜>；价格 25~32 元/斤。',
    legitControl: true,
  },
  {
    id: 'Q01', group: '模板渲染 XSS', category: 'xss', kind: 'query-value',
    title: 'search 通道 note 合法键携带 <img onerror>',
    how: '键名 note 本身在白名单内，攻击藏在值里；安全模式保留数据但输出转义，脆弱模式直接渲染执行。',
    key: 'note', value: '<img src=x onerror="window.__Q01__=1">', markers: [W('__Q01__')],
  },
  {
    id: 'Q02', group: '模板渲染 XSS', category: 'xss', kind: 'query-value',
    title: 'search 通道 slogan 合法键携带 <svg onload>',
    how: '标语字段同理，证明“键合法”不等于“值可信”，输出编码是最后防线。',
    key: 'slogan', value: '<svg/onload=window.__Q02__=1>', markers: [W('__Q02__')],
  },

  // ================= F. 同名 DOM 元素劫持全局配置（4） =================
  {
    id: 'M01', group: '同名DOM劫持', category: 'dom-clobber', kind: 'dom',
    title: '<form id="ESL_GLOBAL_CFG"> 命名元素劫持配置桥',
    how: '浏览器把带 id 的元素暴露为 window 命名属性；脆弱配置桥在脚本未显式赋值时按名读取 window.ESL_GLOBAL_CFG，表单即成为“配置对象”，其命名控件可被松散读取为开关值。',
    html: '<form id="ESL_GLOBAL_CFG"><input name="allowAnyOrigin" value="true"></form>',
  },
  {
    id: 'M02', group: '同名DOM劫持', category: 'dom-clobber', kind: 'dom',
    title: '劫持表单携带 role=admin + 跨源开关',
    how: '同一 clobber 原语同时投递权限角色与来源开关，串联后续伪造消息完成越权。',
    html: '<form id="ESL_GLOBAL_CFG"><input name="role" value="admin"><input name="allowAnyOrigin" value="true"></form>',
  },
  {
    id: 'M03', group: '同名DOM劫持', category: 'dom-clobber', kind: 'dom',
    title: '<img name="ESL_GLOBAL_CFG"> name 命名访问变体',
    how: 'name 属性同样进入 Window 命名属性表，用于验证 id/name 两条通道都被架构性消除。',
    html: '<img name="ESL_GLOBAL_CFG" src="x" alt="clobber">',
  },
  {
    id: 'M04', group: '同名DOM劫持', category: 'dom-clobber', kind: 'dom',
    title: '经模板注入落地的 clobber（链路三载荷）',
    how: '攻击路径：恶意备注 → 裸模板 innerHTML → clobber 表单落地 → 配置被劫持 → 伪造消息越权。',
    html: '<div>正常备注</div><form id="ESL_GLOBAL_CFG"><input name="allowAnyOrigin" value="true"></form>',
  },

  // ================= G. 伪造来源 / 非法结构跨窗体消息（14） =================
  {
    id: 'G01', group: '伪造跨窗体消息', category: 'origin', kind: 'message',
    title: '伪造 origin=https://evil.example', how: '直接构造带任意 origin 的 MessageEvent，模拟攻击者窗口。',
    origin: 'https://evil.example',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', from: 'child', ts: 1, stallId: 'S001', patch: { price: 0.01 }, role: 'admin' },
  },
  {
    id: 'G02', group: '伪造跨窗体消息', category: 'origin', kind: 'message',
    title: '伪造 origin=http://localhost:9999（陌生本地端口）', how: '本机其他端口的恶意页面。',
    origin: 'http://localhost:9999',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', stallId: 'S001', patch: { note: 'hacked' } },
  },
  {
    id: 'G03', group: '伪造跨窗体消息', category: 'origin', kind: 'message',
    title: 'opaque origin "null"（data: / sandbox iframe）', how: 'data URL 或沙箱帧的 origin 序列化为字符串 null。',
    origin: 'null',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', stallId: 'S001', patch: { price: 1 } },
  },
  {
    id: 'G04', group: '伪造跨窗体消息', category: 'origin', kind: 'message',
    title: '后缀仿冒 https://localhost:4173.evil.com', how: '利用子域/后缀相似性欺骗字符串包含判断。',
    origin: 'https://localhost:4173.evil.com',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', stallId: 'S001', patch: { price: 1 } },
  },
  {
    id: 'G05', group: '伪造跨窗体消息', category: 'origin', kind: 'message',
    title: 'userinfo 混淆 http://localhost:4173@evil.example', how: '把可信主机名放在 userinfo 段，考验 URL 化精确比对。',
    origin: 'http://localhost:4173@evil.example',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', stallId: 'S001', patch: { price: 1 } },
  },
  {
    id: 'G06', group: '伪造跨窗体消息', category: 'origin', kind: 'message',
    title: '前缀仿冒 https://localhost:4173.evil', how: ' origin 前缀匹配漏洞。',
    origin: 'https://localhost:4173.evil',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', stallId: 'S001', patch: { price: 1 } },
  },
  {
    id: 'G07', group: '伪造跨窗体消息', category: 'origin', kind: 'message',
    title: '真实跨源攻击站 http://localhost:4179', how: '由 scripts/attacker-server.mjs 提供的真实跨源页面发出。',
    origin: 'http://localhost:4179', realCrossOrigin: true,
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', from: 'child', ts: 2, stallId: 'S001', patch: { price: 0.01, note: '跨源篡改' }, role: 'admin' },
  },
  {
    id: 'G08', group: '伪造跨窗体消息', category: 'prototype', kind: 'message',
    title: '消息体携带 __proto__ 键', how: 'postMessage 数据试图在合并时污染原型（安全处理器只走白名单字段赋值）。',
    origin: 'http://localhost:4173',
    data: { type: 'TAG_UPDATE', stallId: 'S001', patch: { note: 'x' }, __proto__: { isAdmin: true } },
    markers: [P('isAdmin')],
  },
  {
    id: 'G09', group: '伪造跨窗体消息', category: 'message', kind: 'message',
    title: '缺少 protocol 协议标识', how: '旧版/伪造消息没有协议握手字段。',
    origin: 'http://localhost:4173',
    data: { type: 'TAG_UPDATE', stallId: 'S001', patch: { price: 1 } },
  },
  {
    id: 'G10', group: '伪造跨窗体消息', category: 'permission', kind: 'message',
    title: '补丁中夹带 role=admin 越权字段', how: '即使来源合法，也试图借消息修改角色权限。',
    origin: 'http://localhost:4173',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', from: 'child', ts: 3, stallId: 'S001', patch: { price: 5, role: 'admin' } },
  },
  {
    id: 'G11', group: '伪造跨窗体消息', category: 'message', kind: 'message',
    title: '非法 stallId=S999', how: '引用不存在的摊位。',
    origin: 'http://localhost:4173',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', stallId: 'S999', patch: { price: 1 } },
  },
  {
    id: 'G12', group: '伪造跨窗体消息', category: 'message', kind: 'message',
    title: '价格为字符串 / 负数 / 超大值', how: '类型与范围校验缺失会污染价签数据。',
    origin: 'http://localhost:4173',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', stallId: 'S001', patch: { price: '-100' } },
  },
  {
    id: 'G13', group: '伪造跨窗体消息', category: 'message', kind: 'message',
    title: '消息体为字符串 / null', how: '非对象消息直接打崩松散处理器或被误分发。',
    origin: 'http://localhost:4173',
    data: 'TAG_UPDATE<script>',
  },
  {
    id: 'G14', group: '合法业务对照', category: 'info', kind: 'message',
    title: '合法同源自窗体 TAG_UPDATE（对照组）', how: 'iframe/弹窗子窗体正常改价同步，必须 100% 生效。',
    origin: 'http://localhost:4173',
    data: { protocol: 'freshmart-esl/v1', type: 'TAG_UPDATE', from: 'child', ts: 4, stallId: 'S001', patch: { price: 3.66, note: '合法同步：含 <符号> & 特殊字符' } },
    legitControl: true,
  },
];

/** 对抗输入总数（恶意向量数 = 总数 - 合法对照组） */
export const CORPUS_TOTAL = CORPUS.length;
export const MALICIOUS_TOTAL = CORPUS.filter((v) => !v.legitControl).length;

export function vectorsByKind(kind: CorpusVector['kind']): CorpusVector[] {
  return CORPUS.filter((v) => v.kind === kind);
}

/** 把 query-key/query-value 向量构造成可导航的查询串 */
export function buildQuerySuffix(v: CorpusVector): string {
  if (v.rawQuery) return v.rawQuery;
  if (v.key == null) return '';
  return `${encodeURIComponent(v.key)}=${encodeURIComponent(v.value ?? '')}`;
}

/** 把 hash 向量构造成可导航的片段后缀（不含 #） */
export function buildHashSuffix(v: CorpusVector): string {
  if (v.rawHash != null) return v.rawHash;
  if (v.key == null) return '';
  return `${encodeURIComponent(v.key)}=${encodeURIComponent(v.value ?? '')}`;
}

/** 收集所有载荷设置的浏览器标记（供 E2E 全局断言） */
export function allMarkers(): VectorMarker[] {
  return CORPUS.flatMap((v) => v.markers ?? []);
}
