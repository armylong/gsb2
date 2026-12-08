# 镜尺 MirrorFit · 真实 Chrome 本地演练报告

- 生成时间：2026-12-08T20:09:52.097Z
- 环境：darwin / Node v22.23.5 / 158.0.8127.108（headless 新模式）
- 服务：http://127.0.0.1:50684
- 结果：场景 **6/6** 通过；断言 **145/145** 通过（失败 0）

## 点击 → 真实首帧时间（可复查）

| 轮次 | 点击→首帧(ms) | 请求开始→首帧(ms) | 请求→授权返回(ms) | 首帧确认方式 | 阶段 |
| --- | ---: | ---: | ---: | --- | --- |
| 02-允许摄像头：点击到 #1 | 392 | 349 | 77 | rvfc | live |
| 02-允许摄像头：点击到 #2 | 130.9 | 112.9 | 1 | rvfc | live |
| 02-允许摄像头：点击到 #3 | 131 | 114.2 | 1 | rvfc | live |
| 拒绝场景 | — | — | 请求→NotAllowedError 301ms | 真实 Chrome 拒绝 | denied |

## 重复开启残留检查（场景 02 三轮）

| 轮次 | 存活流峰值 | RAF循环 | 舞台 | RAF未决 | 返回后轨道 |
| --- | ---: | ---: | ---: | ---: | --- |
| 1 | 1 | 1 | 1 | 1 | 全部 ended |
| 2 | 1 | 1 | 1 | 1 | 全部 ended |
| 3 | 1 | 1 | 1 | 1 | 全部 ended |

- 总 getUserMedia 调用：3（期望 3）
- RAF 启停配对：3 开 / 3 停
- 峰值活动流：1（期望 1）

## 资产检查

| 路径 | 状态 | 类型 | 字节 | 结果 |
| --- | ---: | --- | ---: | --- |
| /assets/sample/manifest.json | 200 | application/json; charset=utf-8 | 12602 | ✓ |
| /assets/sample/frames/frame_001.png | 200 | image/png | 5620 | ✓ |
| /assets/sample/mirror-sample.webm | 200 | video/webm | 29728 | ✓ |
| /assets/sample/mirror-sample.mp4 | 200 | video/mp4 | 51208 | ✓ |
| /assets/sample/frames/frame_001.png | 200 | image/png | 5620 | ✓ |
| /assets/sample/frames/frame_013.png | 200 | image/png | 6117 | ✓ |
| /assets/sample/frames/frame_025.png | 200 | image/png | 7772 | ✓ |
| /assets/sample/frames/frame_037.png | 200 | image/png | 8628 | ✓ |
| /assets/sample/frames/frame_049.png | 200 | image/png | 8622 | ✓ |
| /assets/sample/frames/frame_061.png | 200 | image/png | 8668 | ✓ |

## 各场景断言

### ✅ 01-说明页与手动路径（无摄像头、资源懒加载）
- ✓ 距离说明含光学下限与推荐距离区间文字
- ✓ 首屏未加载姿势模块与样片资源 — `[]`
- ✓ 说明页入口模块 explain.js 已加载
- ✓ 175cm/150cm 手动建议款型 = 70×170 — `{"heightCm":175,"distanceCm":150,"purpose":"full","skuId":"mf-std-70170","skuName":"镜尺 Standard 70×170cm","widthCm":70,"heightCmOut":170,"fit":"刚好合适","seq":5,"name":"manual:generate","t":1008.8,"wall":"2026-12-08T20:09:3`
- ✓ 结果卡片渲染具体尺寸建议 — `"\n  \n    刚好合适\n    镜尺 Standard 70×170cm\n    建议尺寸 70 × 170 cm（宽 × 高）\n  \n  \n    \n    距离舒适：120–260cm 是全身试衣的舒适区间：全身能入镜，镜中细节也足够"`
- ✓ 结果含安装高度说明
- ✓ 手动路径全程未调用 getUserMedia — `0`
- ✓ 手动出建议后姿势资源仍未加载
- ✓ 页面无 pageerror/console.error — `[]`

截图：![screenshots/01-manual-result.jpeg](screenshots/01-manual-result.jpeg)

### ✅ 02-允许摄像头：点击到首帧 + 三轮重复开启无残留
- ✓ 第1轮 点击到真实首帧在 0–15s 内 — `{"clickToFirstFrame":392,"requestStartToFirstFrame":349,"getUserMediaResolve":77,"hookWrapperDuration":77,"firstFrameHow":"rvfc"}`
- ✓ 第1轮 请求开始到首帧可复查 — `{"clickToFirstFrame":392,"requestStartToFirstFrame":349,"getUserMediaResolve":77,"hookWrapperDuration":77,"firstFrameHow":"rvfc"}`
- ✓ 第1轮 首帧由真实解码帧事件确认 — `"rvfc"`
- ✓ 第1轮 overlay 对齐层确有绘制 — `{"alphaPixels":51847}`
- ✓ 第1轮 阶段状态=live — `"live"`
- ✓ 第1轮 对齐状态文案更新 — `"人物偏大，请后退一点"`
- ✓ 第1轮 同时只有 1 个活动流 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第1轮 只有 1 个对齐 RAF 循环 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第1轮 只有 1 个存活舞台 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第1轮 RAF 循环在调度中 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ [cycle1-return] 回收后应用侧 activeStreams=0 — `0`
- ✓ [cycle1-return] 回收后 liveTracks=0 — `0`
- ✓ [cycle1-return] 回收后对齐 RAF 循环=0 — `0`
- ✓ [cycle1-return] 回收后存活舞台=0 — `0`
- ✓ [cycle1-return] 注入钩子交叉核对 RAF 未决=0 — `{"requested":49,"fired":48,"canceled":1,"outstanding":0}`
- ✓ [cycle1-return] 所有媒体轨道 stop 后实时 readyState=ended — `[{"id":"347c50a4-2a67-495b-ba9e-a0e67d38b276","label":"fake_device_0","kind":"video","readyState":"ended","cachedReadyState":"live","endedFired":false,"stopCalled":true,"callSeq":1}]`
- ✓ [cycle1-return] 舞台 video 已解除 srcObject — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-4g0wgj-mxf4upbv","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ [cycle1-return] 已回到说明视图 — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-4g0wgj-mxf4upbv","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ 第2轮 点击到真实首帧在 0–15s 内 — `{"clickToFirstFrame":130.9,"requestStartToFirstFrame":112.9,"getUserMediaResolve":1,"hookWrapperDuration":1,"firstFrameHow":"rvfc"}`
- ✓ 第2轮 请求开始到首帧可复查 — `{"clickToFirstFrame":130.9,"requestStartToFirstFrame":112.9,"getUserMediaResolve":1,"hookWrapperDuration":1,"firstFrameHow":"rvfc"}`
- ✓ 第2轮 首帧由真实解码帧事件确认 — `"rvfc"`
- ✓ 第2轮 overlay 对齐层确有绘制 — `{"alphaPixels":69248}`
- ✓ 第2轮 阶段状态=live — `"live"`
- ✓ 第2轮 对齐状态文案更新 — `"人物偏大，请后退一点"`
- ✓ 第2轮 同时只有 1 个活动流 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第2轮 只有 1 个对齐 RAF 循环 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第2轮 只有 1 个存活舞台 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第2轮 RAF 循环在调度中 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ [cycle2-return] 回收后应用侧 activeStreams=0 — `0`
- ✓ [cycle2-return] 回收后 liveTracks=0 — `0`
- ✓ [cycle2-return] 回收后对齐 RAF 循环=0 — `0`
- ✓ [cycle2-return] 回收后存活舞台=0 — `0`
- ✓ [cycle2-return] 注入钩子交叉核对 RAF 未决=0 — `{"requested":94,"fired":92,"canceled":2,"outstanding":0}`
- ✓ [cycle2-return] 所有媒体轨道 stop 后实时 readyState=ended — `[{"id":"347c50a4-2a67-495b-ba9e-a0e67d38b276","label":"fake_device_0","kind":"video","readyState":"ended","cachedReadyState":"live","endedFired":false,"stopCalled":true,"callSeq":1},{"id":"12015f5e-323e-473c-b90a-0358bbb`
- ✓ [cycle2-return] 舞台 video 已解除 srcObject — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-2q0gtq-mxf4uqgu","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ [cycle2-return] 已回到说明视图 — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-2q0gtq-mxf4uqgu","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ 第3轮 点击到真实首帧在 0–15s 内 — `{"clickToFirstFrame":131,"requestStartToFirstFrame":114.2,"getUserMediaResolve":1,"hookWrapperDuration":1,"firstFrameHow":"rvfc"}`
- ✓ 第3轮 请求开始到首帧可复查 — `{"clickToFirstFrame":131,"requestStartToFirstFrame":114.2,"getUserMediaResolve":1,"hookWrapperDuration":1,"firstFrameHow":"rvfc"}`
- ✓ 第3轮 首帧由真实解码帧事件确认 — `"rvfc"`
- ✓ 第3轮 overlay 对齐层确有绘制 — `{"alphaPixels":63281}`
- ✓ 第3轮 阶段状态=live — `"live"`
- ✓ 第3轮 对齐状态文案更新 — `"人物偏大，请后退一点"`
- ✓ 第3轮 同时只有 1 个活动流 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第3轮 只有 1 个对齐 RAF 循环 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第3轮 只有 1 个存活舞台 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ 第3轮 RAF 循环在调度中 — `{"activeStreams":1,"liveTracks":1,"rafLoops":1,"stagesAlive":1,"rafOutstanding":1}`
- ✓ [cycle3-return] 回收后应用侧 activeStreams=0 — `0`
- ✓ [cycle3-return] 回收后 liveTracks=0 — `0`
- ✓ [cycle3-return] 回收后对齐 RAF 循环=0 — `0`
- ✓ [cycle3-return] 回收后存活舞台=0 — `0`
- ✓ [cycle3-return] 注入钩子交叉核对 RAF 未决=0 — `{"requested":139,"fired":136,"canceled":3,"outstanding":0}`
- ✓ [cycle3-return] 所有媒体轨道 stop 后实时 readyState=ended — `[{"id":"347c50a4-2a67-495b-ba9e-a0e67d38b276","label":"fake_device_0","kind":"video","readyState":"ended","cachedReadyState":"live","endedFired":false,"stopCalled":true,"callSeq":1},{"id":"12015f5e-323e-473c-b90a-0358bbb`
- ✓ [cycle3-return] 舞台 video 已解除 srcObject — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-3dzcrn-mxf4urd7","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ [cycle3-return] 已回到说明视图 — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-3dzcrn-mxf4urd7","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ 三轮重复开启共发起 3 次 getUserMedia（无额外请求） — `3`
- ✓ RAF 循环启停次数配对（3 开 3 停） — `{"starts":3,"stops":3}`
- ✓ 任意时刻峰值活动流=1（重复开启未叠加） — `1`
- ✓ 3 条摄像头轨道最终全部 ended — `[{"id":"347c50a4-2a67-495b-ba9e-a0e67d38b276","label":"fake_device_0","kind":"video","readyState":"ended","cachedReadyState":"live","endedFired":false,"stopCalled":true,"callSeq":1},{"id":"12015f5e-323e-473c-b90a-0358bbb`
- ✓ 每轮是全新舞台实例且均已销毁（UID 互不相同） — `["stage-4g0wgj-mxf4upbv","stage-2q0gtq-mxf4uqgu","stage-3dzcrn-mxf4urd7"]`
- ✓ 三轮流程无页面错误 — `[]`

截图：![screenshots/02-camera-alignment.jpeg](screenshots/02-camera-alignment.jpeg) ![screenshots/07-after-three-cycles.jpeg](screenshots/07-after-three-cycles.jpeg)

### ✅ 03-摄像头切本地样片再切回（复用对齐层/设置一致）
- ✓ 试姿页修改身高后说明页表单同步 — `{"trialHeight":"195","explainHeight":"195"}`
- ✓ 195cm/175cm 共享设置给出 80×180 建议 — `"\n  \n    刚好合适\n    镜尺 Comfort 80×180cm\n    建议尺寸 80 × 180 cm（宽 × 高）\n  \n  \n    \n    距离舒适：120–260cm 是全身试衣的舒适区间：全身能入镜，镜中细节也足够清楚。\n  \n  \n    \n      \n        人物偏大，请后退一点\n"`
- ✓ 切到样片后 overlay canvas / 舞台实例保持同一个（复用对齐显示） — `{"uidBefore":"stage-9oktpu-mxf4usf6","uidSample":"stage-9oktpu-mxf4usf6"}`
- ✓ 样片视频元素加载内置样片 — `"http://127.0.0.1:50684/assets/sample/mirror-sample.webm"`
- ✓ 样片解码分辨率 480×640 — `{"src":"http://127.0.0.1:50684/assets/sample/mirror-sample.webm","currentTime":1.0907,"paused":false,"w":480,"h":640}`
- ✓ 样片 currentTime 持续前进（真实返放） — `{"tA":1.1,"tB":1.4}`
- ✓ 切换来源后尺寸设置未被重置 — `"195"`
- ✓ 切换后建议款型与设置保持一致 — `"\n  \n    刚好合适\n    镜尺 Comfort 80×180cm\n    建议尺寸 80 × 180 cm（宽 × 高）\n  \n  \n    \n    距离舒适：120–260cm 是全身试衣的舒适区间：全身能入镜，镜中细节也足够清楚。\n  \n  \n    \n      \n        微调站位，让全身落入引"`
- ✓ 样片画面走同一对齐状态文案 — `"微调站位，让全身落入引导框"`
- ✓ 切到样片没有新增 getUserMedia（原摄像头已停） — `1`
- ✓ 切走摄像头时原轨道全部停止 — `[{"id":"ff4e0d2c-b75b-4b88-a2b4-c22f3c0a8b77","label":"fake_device_0","kind":"video","readyState":"ended","cachedReadyState":"live","endedFired":false,"stopCalled":true,"callSeq":1}]`
- ✓ 切到样片后无活动摄像头流 — `0`
- ✓ 切换后背景模型已重置：指标针对样片人物，而非旧摄像头的全屏掩码 — `{"ok":true,"status":"adjust","statusText":"微调站位，让全身落入引导框","score":72,"bbox":{"x":0.323,"y":0.32,"w":0.354,"h":0.656},"coverage":0.656,"cx":0.5,"top":0.32,"bottom":0.977,"density":0.151,"maskCount":1851}`
- ✓ 切回摄像头后仍是同一个对齐舞台 — `{"uidBefore":"stage-9oktpu-mxf4usf6","uidBack":"stage-9oktpu-mxf4usf6"}`
- ✓ 切回摄像头重新发起 1 次 getUserMedia（总计 2） — `2`
- ✓ 切回后单一流 + 单一循环 — `{"cameraRequests":2,"cameraSuccess":2,"cameraErrors":0,"activeStreams":1,"peakActiveStreams":1,"liveTracks":1,"totalTracks":2,"rafLoops":1,"rafLoopStarts":1,"rafLoopStops":0,"stagesAlive":1,"stageCreations":1,"alignmentT`
- ✓ 切回摄像头后尺寸/建议仍一致 — `"\n  \n    刚好合适\n    镜尺 Comfort 80×180cm\n    建议尺寸 80 × 180 cm（宽 × 高）\n  \n  \n    \n    距离舒适：120–260cm 是全身试衣的舒适区间：全身能入镜，镜中细节也足够清楚。\n  \n  \n    \n      \n        人物偏大，请后退一点\n"`
- ✓ [switch-return] 回收后应用侧 activeStreams=0 — `0`
- ✓ [switch-return] 回收后 liveTracks=0 — `0`
- ✓ [switch-return] 回收后对齐 RAF 循环=0 — `0`
- ✓ [switch-return] 回收后存活舞台=0 — `0`
- ✓ [switch-return] 注入钩子交叉核对 RAF 未决=0 — `{"requested":202,"fired":201,"canceled":1,"outstanding":0}`
- ✓ [switch-return] 所有媒体轨道 stop 后实时 readyState=ended — `[{"id":"ff4e0d2c-b75b-4b88-a2b4-c22f3c0a8b77","label":"fake_device_0","kind":"video","readyState":"ended","cachedReadyState":"live","endedFired":false,"stopCalled":true,"callSeq":1},{"id":"d1d943d3-1bd4-43b5-ab22-b0c9ac6`
- ✓ [switch-return] 舞台 video 已解除 srcObject — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-9oktpu-mxf4usf6","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ [switch-return] 已回到说明视图 — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-9oktpu-mxf4usf6","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ 来源切换全程无页面错误 — `[]`

截图：![screenshots/03-sample-alignment.jpeg](screenshots/03-sample-alignment.jpeg) ![screenshots/03b-camera-back.jpeg](screenshots/03b-camera-back.jpeg)

### ✅ 04-本地样片直入：复用对齐、阶段覆盖、设置同步
- ✓ 样片入口以明确动作启动试姿视图 — `{"entry":"sample","seq":6,"name":"trial:launch","t":124,"wall":"2026-12-08T20:09:38.735Z"}`
- ✓ 样片出现真实首帧 — `{"how":"poll","url":"assets/sample/mirror-sample.webm","seq":11,"name":"sample:first-frame","t":217.9,"wall":"2026-12-08T20:09:38.829Z"}`
- ✓ 样片路径完全不调用 getUserMedia — `0`
- ✓ 样片前段被分析为「人物偏小」 — `["too-far","adjust","aligned","too-near"]`
- ✓ 样片理想段被分析为「对齐良好」 — `["too-far","adjust","aligned","too-near"]`
- ✓ 样片偏近/偏右段出现警告状态 — `["too-far","adjust","aligned","too-near"]`
- ✓ 画面人物占比随编排明显变化 — `{"min":0.281,"max":0.992}`
- ✓ 样片页改身高 168 → 同一引擎给出 70×170 — `"\n  \n    刚好合适\n    镜尺 Standard 70×170cm\n    建议尺寸 70 × 170 cm（宽 × 高）\n  \n  \n    \n    距离舒适：120–260cm 是全身试衣的舒适区间：全身能入镜，镜中细节也足够清楚。\n  \n  \n    \n      \n        对齐良好，保持这个距"`
- ✓ [sample-direct-return] 回收后应用侧 activeStreams=0 — `0`
- ✓ [sample-direct-return] 回收后 liveTracks=0 — `0`
- ✓ [sample-direct-return] 回收后对齐 RAF 循环=0 — `0`
- ✓ [sample-direct-return] 回收后存活舞台=0 — `0`
- ✓ [sample-direct-return] 注入钩子交叉核对 RAF 未决=0 — `{"requested":485,"fired":484,"canceled":1,"outstanding":0}`
- ✓ [sample-direct-return] 所有媒体轨道 stop 后实时 readyState=ended — `[]`
- ✓ [sample-direct-return] 舞台 video 已解除 srcObject — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-yk66il-mxf4uvfz","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ [sample-direct-return] 已回到说明视图 — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-yk66il-mxf4uvfz","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ 返回说明后手动表单保留试姿页设置 168 — `"168"`
- ✓ 说明页建议同步为 70×170 — `"\n  \n    刚好合适\n    镜尺 Standard 70×170cm\n    建议尺寸 70 × 170 cm（宽 × 高）\n  \n  \n    \n    距离舒适：120–260cm 是全身试衣的舒适区间：全身能入镜，镜中细节也足够"`
- ✓ 返回后样片 video 已暂停并释放 src — `{"src":"","paused":true,"readyState":0}`
- ✓ 整个样片场景无摄像头请求 — `0`
- ✓ 样片场景无页面错误 — `[]`

截图：![screenshots/04-sample-alignment-full-phase.jpeg](screenshots/04-sample-alignment-full-phase.jpeg)

### ✅ 05-真实Chrome拒绝权限 → 提示与温和退回/重试
- ✓ 真实 Chrome 以 NotAllowedError 拒绝（启动参数 --deny-permission-prompts + 假设备） — `{"requestSeq":1,"errorName":"NotAllowedError","kind":"denied","message":"Permission denied","durationMs":301,"seq":9,"name":"camera:request-error","t":1034.6,"wall":"2026-12-08T20:09:48.372Z"}`
- ✓ 拒绝后显示专用拒绝面板
- ✓ 阶段药丸状态=denied — `"denied"`
- ✓ 拒绝文案可读 — `"Permission denied"`
- ✓ 「再次请求」第二次仍得到真实拒绝 — `{"requestSeq":2,"errorName":"NotAllowedError","kind":"denied","message":"Permission denied","durationMs":16,"seq":12,"name":"camera:request-error","t":1339.1,"wall":"2026-12-08T20:09:48.677Z"}`
- ✓ 两次请求对应两次 getUserMedia 调用 — `2`
- ✓ [deny-return] 回收后应用侧 activeStreams=0 — `0`
- ✓ [deny-return] 回收后 liveTracks=0 — `0`
- ✓ [deny-return] 回收后对齐 RAF 循环=0 — `0`
- ✓ [deny-return] 回收后存活舞台=0 — `0`
- ✓ [deny-return] 注入钩子交叉核对 RAF 未决=0 — `{"requested":27,"fired":26,"canceled":1,"outstanding":0}`
- ✓ [deny-return] 所有媒体轨道 stop 后实时 readyState=ended — `[]`
- ✓ [deny-return] 舞台 video 已解除 srcObject — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-c69sk6-mxf4v2na","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ [deny-return] 已回到说明视图 — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-c69sk6-mxf4v2na","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ 拒绝路径没有产生任何轨道 — `0`
- ✓ 两次调用均记录为拒绝 — `[{"seq":1,"t0":733.3,"t1":1034.4,"state":"rejected","errorName":"NotAllowedError","durationMs":301},{"seq":2,"t0":1323.1,"t1":1339.1,"state":"rejected","errorName":"NotAllowedError","durationMs":16}]`
- ✓ 拒绝流程无页面错误（拒绝是被正常处理的状态） — `[]`

截图：![screenshots/05-denied.jpeg](screenshots/05-denied.jpeg)

### ✅ 06-权限迟迟未决 → 中途返回 → 迟到流被回收
- ✓ 等待授权期间计时持续走动 — `{"elapsedA":"0.0s","elapsedB":"0.7s"}`
- ✓ getUserMedia 请求悬而未决（模拟用户迟迟不选择）
- ✓ 未决定期间应用未收到成功/失败
- ✓ 返回瞬间对齐循环与舞台已停 — `{"cameraRequests":1,"cameraSuccess":0,"cameraErrors":0,"activeStreams":0,"peakActiveStreams":0,"liveTracks":0,"totalTracks":0,"rafLoops":0,"rafLoopStarts":1,"rafLoopStops":1,"stagesAlive":0,"stageCreations":1,"alignmentT`
- ✓ 返回瞬间无未决 RAF — `{"requested":12,"fired":11,"canceled":1,"outstanding":0}`
- ✓ 已回到说明页 — `{"trialHidden":true,"explainHidden":false,"stageUid":"stage-j8p0dr-mxf4v3zl","videoSrcObject":false,"videoPaused":true,"videoSrc":""}`
- ✓ 迟到的授权流被识别为过期并立即停止 — `{"requestSeq":1,"requestMs":1298,"trackCount":1,"seq":12,"name":"camera:stale-stream-stopped","t":1816.7,"wall":"2026-12-08T20:09:51.284Z"}`
- ✓ 迟到流的轨道已停止（无残留视频工作） — `[{"id":"bbda07e8-b412-4bc1-a4ed-728a1471017c","label":"Ac6ateN2yd9+ME0NFx8myZzBYBH8OT+jccehP+tcDvgNJ71qqxBc+tyhyrbjx2xSF1CBehxCZulqiQC/8XivrA==","kind":"video","readyState":"ended","cachedReadyState":"live","endedFired":`
- ✓ 迟到流未计入活动工作 — `{"cameraRequests":1,"cameraSuccess":0,"cameraErrors":0,"activeStreams":0,"peakActiveStreams":0,"liveTracks":0,"totalTracks":0,"rafLoops":0,"rafLoopStarts":1,"rafLoopStops":1,"stagesAlive":0,"stageCreations":1,"alignmentT`
- ✓ 取消后迟到的成功没有把画面重新挂起（无 request-ok） — `0`
- ✓ 页面仍停留在说明页，没有被迟到回调带回试姿
- ✓ 未决/取消/迟到流程无页面错误 — `[]`

截图：![screenshots/06-pending.jpeg](screenshots/06-pending.jpeg) ![screenshots/07-pending-late-cleanup.jpeg](screenshots/07-pending-late-cleanup.jpeg)

## 复查入口

- 结构化计时与全部断言：`reports/chrome/timing-report.json`
- 每场景原始事件/钩子数据：`reports/chrome/events/*.json`
- 截图：`reports/chrome/screenshots/`
- 页面内实时事件流：浏览器控制台 `window.__mirrorLab.events`、`window.__mediaHook`