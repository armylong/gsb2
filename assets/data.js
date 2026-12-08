/*
 * 设备校对单 · 本地轻量版
 * 校对单数据：屏幕阅读与印刷预览共用这一份数据源。
 * 本文件属于「读单必要资源」，首屏即加载；印刷专用样式/模块/字体不在此列。
 */
(function (global) {
  'use strict';

  var SHEETS = [
    /* ---------------- 短单：每班开机点检（7 项，单页） ---------------- */
    {
      id: 'startup',
      kind: 'list',
      tabLabel: '开机点检',
      lengthLabel: '7 项 · 单页',
      title: '设备开机校对单',
      subtitle: '每班开机前逐项核对，全部正常后方可启动设备',
      docPrefix: 'KJ',
      defaultMeta: {
        deviceCode: 'CNC-VMC-07',
        deviceName: '立式加工中心',
        station: '机加一车间 · 03 工位'
      },
      columns: [
        { key: '_idx', label: '序号', width: '10mm', align: 'center' },
        { key: 'name', label: '校对项目', width: '42mm' },
        { key: 'standard', label: '标准要求 / 判定尺度', width: '115mm' },
        { key: '_check', label: '核对', width: '19mm', align: 'center' }
      ],
      groups: [
        {
          title: '一、安全与能源',
          rows: [
            { id: 's1', name: '电源与电压', standard: '三相电源 380V±10%，电源指示灯绿色常亮，无报警代码' },
            { id: 's2', name: '气源压力', standard: '压缩空气压力 0.55–0.70 MPa，三联件已排水，管路无漏气' },
            { id: 's3', name: '润滑系统', standard: '润滑油位在视窗 1/2–2/3 之间，电动润滑泵打油正常、管路无渗漏' },
            { id: 's4', name: '急停与防护', standard: '急停按钮按下可靠停机、旋转复位正常；安全门联锁有效，防护罩完好' }
          ]
        },
        {
          title: '二、运行准备',
          rows: [
            { id: 's5', name: '各轴回零', standard: 'X/Y/Z 轴回参考点完成，回零后坐标偏差 ≤ 0.01 mm' },
            { id: 's6', name: '刀具与夹具', standard: '刀号与当日程序单一致，刀柄拉钉紧固；夹具定位面无切屑、无磕碰' },
            { id: 's7', name: '冷却与排屑', standard: '冷却液液位充足、喷嘴对准切削区；排屑器运转正常、链条无卡阻' }
          ]
        }
      ]
    },

    /* ---------------- 中单：周度保养校准（16 项，约 2 页） ---------------- */
    {
      id: 'weekly',
      kind: 'list',
      tabLabel: '周度保养',
      lengthLabel: '16 项 · 分组',
      title: '周度保养校准校对单',
      subtitle: '每周停产窗口执行，机械、电气、计量、安全四类共 16 项',
      docPrefix: 'ZB',
      defaultMeta: {
        deviceCode: 'ASM-L320',
        deviceName: '柔性装配单元',
        station: '总装车间 · L3 线'
      },
      columns: [
        { key: '_idx', label: '序号', width: '10mm', align: 'center' },
        { key: 'name', label: '校对项目', width: '42mm' },
        { key: 'standard', label: '标准要求 / 判定尺度', width: '115mm' },
        { key: '_check', label: '核对', width: '19mm', align: 'center' }
      ],
      groups: [
        {
          title: '一、机械传动',
          rows: [
            { id: 'w1', name: '导轨与丝杠', standard: '直线导轨、滚珠丝杠清洁并补注润滑脂，全行程手动移动无卡滞、无异响' },
            { id: 'w2', name: '皮带与链条', standard: '传动皮带按压挠度 10–15 mm；链条张紧适度并润滑，链节无裂纹' },
            { id: 'w3', name: '紧固件抽检', standard: '机架、电机座、夹具连接螺栓按扭矩表抽检，无松动、无缺失' },
            { id: 'w4', name: '气动执行件', standard: '气缸动作平稳无爬行，电磁阀换向灵活，气管、接头无老化漏气' }
          ]
        },
        {
          title: '二、电气与控制',
          rows: [
            { id: 'w5', name: '接线与接地', standard: '电柜端子无松动、无过热变色；保护接地连续性电阻 ≤ 4 Ω' },
            { id: 'w6', name: '传感器', standard: '光电、接近开关安装牢固，触发距离正确，PLC 信号与实际动作一致' },
            { id: 'w7', name: '伺服与编码器', standard: '伺服驱动器无报警记录；编码器线缆屏蔽层单端接地良好' },
            { id: 'w8', name: '控制柜散热', standard: '柜内风扇、空调运转正常，滤网清洁；柜内温度 ≤ 40 ℃' }
          ]
        },
        {
          title: '三、计量与校准',
          rows: [
            { id: 'w9', name: '扭矩工具', standard: '拧紧枪、扭矩扳手在检定有效期内；标准扭矩抽检偏差 ≤ ±3%' },
            { id: 'w10', name: '视觉系统', standard: '相机镜头清洁；标准件复测 10 次，定位偏差 ≤ 0.05 mm' },
            { id: 'w11', name: '仪表检定', standard: '压力表、温控表指示准确，检定/校准标签在有效期内' },
            { id: 'w12', name: '夹具定位精度', standard: '定位销磨损量 ≤ 0.02 mm；工件重复定位精度满足工艺要求' }
          ]
        },
        {
          title: '四、安全与环境',
          rows: [
            { id: 'w13', name: '安全联锁', standard: '安全光栅、防护门锁、急停回路逐项触发验证，均能可靠停机' },
            { id: 'w14', name: '防护与标识', standard: '防护罩、防撞条完好；设备编号、警示标识、操作说明齐全清晰' },
            { id: 'w15', name: '油液状态', standard: '液压油、齿轮油油位正常、油质无乳化；按周期表执行换油' },
            { id: 'w16', name: '清洁与 5S', standard: '设备内外切屑、油污清理干净，周边通道无杂物、无积油' }
          ]
        }
      ]
    },

    /* ---------------- 长表：产线逐点校对（60 行，跨印刷页） ---------------- */
    {
      id: 'line-long',
      kind: 'table',
      tabLabel: '产线长表',
      lengthLabel: '60 点 · 跨页长表',
      title: 'A01 装配产线逐点校对长表',
      subtitle: '按六个工位顺序逐点校对；印刷时跨页自动重复表头并接续页码',
      docPrefix: 'JC',
      defaultMeta: {
        deviceCode: 'LINE-A01',
        deviceName: 'A01 柔性装配产线',
        station: '总装车间 · A 线'
      },
      columns: [
        { key: '_idx', label: '序号', width: '9mm', align: 'center' },
        { key: 'code', label: '点位编号', width: '20mm', align: 'center' },
        { key: 'station', label: '工位', width: '17mm', align: 'center' },
        { key: 'point', label: '校对点位', width: '32mm' },
        { key: 'standard', label: '标准要求', width: '40mm' },
        { key: 'tolerance', label: '允许偏差', width: '17mm', align: 'center' },
        { key: 'instrument', label: '校对器具', width: '23mm' },
        { key: '_check', label: '核对', width: '19mm', align: 'center' }
      ],
      rows: [
        { id: 'JC-001', code: 'JC-001', station: '上料段', point: '料仓升降平台水平度', standard: '平台台面水平，升降平稳', tolerance: '≤ 0.10 mm/m', instrument: '框式水平仪' },
        { id: 'JC-002', code: 'JC-002', station: '上料段', point: '推料气缸行程', standard: '额定行程 120 mm，到位无冲击', tolerance: '± 1 mm', instrument: '游标卡尺' },
        { id: 'JC-003', code: 'JC-003', station: '上料段', point: '上料皮带张力', standard: '皮带中部按压挠度 8–12 mm', tolerance: '± 2 mm', instrument: '皮带张力计' },
        { id: 'JC-004', code: 'JC-004', station: '上料段', point: '真空吸盘吸力', standard: '工作真空度不低于 -75 kPa', tolerance: '± 3 kPa', instrument: '真空表' },
        { id: 'JC-005', code: 'JC-005', station: '上料段', point: '吸盘唇口状态', standard: '唇口完整，无缺口、无硬化裂纹', tolerance: '外观合格', instrument: '目视 / 点检卡' },
        { id: 'JC-006', code: 'JC-006', station: '上料段', point: '分料阻挡气缸', standard: '阻挡到位时间 0.3–0.8 s', tolerance: '± 0.1 s', instrument: '秒表' },
        { id: 'JC-007', code: 'JC-007', station: '上料段', point: '料道导向间隙', standard: '工件与导板单侧间隙 0.5–1.2 mm', tolerance: '± 0.2 mm', instrument: '塞尺' },
        { id: 'JC-008', code: 'JC-008', station: '上料段', point: '上料光电开关位置', standard: '触发点距料端 5 mm', tolerance: '± 1 mm', instrument: '钢直尺' },
        { id: 'JC-009', code: 'JC-009', station: '上料段', point: '缺料报警功能', standard: '料仓缺料后 2 s 内报警并停料', tolerance: '响应 ≤ 3 s', instrument: '触发测试' },
        { id: 'JC-010', code: 'JC-010', station: '上料段', point: '上料段急停按钮', standard: '按下立即切断动力，复位需旋转', tolerance: '功能合格', instrument: '功能测试' },

        { id: 'JC-011', code: 'JC-011', station: '输送段', point: '主输送主动辊跳动', standard: '辊面径向跳动', tolerance: '≤ 0.05 mm', instrument: '百分表 + 表座' },
        { id: 'JC-012', code: 'JC-012', station: '输送段', point: '输送链张紧度', standard: '链条中部自然下垂量 10–15 mm', tolerance: '± 3 mm', instrument: '钢直尺' },
        { id: 'JC-013', code: 'JC-013', station: '输送段', point: '链板运行跑偏', standard: '链板中心线相对导轨跑偏', tolerance: '≤ 3 mm', instrument: '钢直尺' },
        { id: 'JC-014', code: 'JC-014', station: '输送段', point: '减速机油位与温升', standard: '油位在视镜中线，外壳温度正常', tolerance: '壳温 ≤ 65 ℃', instrument: '红外测温枪' },
        { id: 'JC-015', code: 'JC-015', station: '输送段', point: '输送线速度', standard: '额定线速度 0.30 m/s', tolerance: '± 5%', instrument: '转速表 / 测速仪' },
        { id: 'JC-016', code: 'JC-016', station: '输送段', point: '从动辊轴承声响', standard: '运转平稳，无异响、无周期性震动', tolerance: '听音合格', instrument: '机械听音棒' },
        { id: 'JC-017', code: 'JC-017', station: '输送段', point: '辊筒与链板间隙', standard: '各处间隙均匀', tolerance: '2–4 mm', instrument: '塞尺' },
        { id: 'JC-018', code: 'JC-018', station: '输送段', point: '光电计数器', standard: '通过样件计数与实际数量一致', tolerance: '准确率 100%', instrument: '标准样件' },
        { id: 'JC-019', code: 'JC-019', station: '输送段', point: '变频器参数与散热', standard: '运行频率 25 Hz，散热风扇运转', tolerance: '± 0.5 Hz', instrument: '变频器面板' },
        { id: 'JC-020', code: 'JC-020', station: '输送段', point: '输送线接地连续性', standard: '机架保护接地可靠连接', tolerance: '电阻 ≤ 4 Ω', instrument: '接地电阻测试仪' },

        { id: 'JC-021', code: 'JC-021', station: '定位夹具', point: '定位销直径磨损', standard: '定位销规格 φ20 h7', tolerance: '磨损 ≤ 0.02 mm', instrument: '外径千分尺' },
        { id: 'JC-022', code: 'JC-022', station: '定位夹具', point: '定位销垂直度', standard: '销轴线对夹具底板垂直', tolerance: '≤ 0.02 mm', instrument: '百分表 + 直角尺' },
        { id: 'JC-023', code: 'JC-023', station: '定位夹具', point: '夹具底板平面度', standard: '底板安装面平面度', tolerance: '≤ 0.03 mm/m', instrument: '大理石平台 + 百分表' },
        { id: 'JC-024', code: 'JC-024', station: '定位夹具', point: '夹紧气缸压力', standard: '夹紧工作压力 0.50–0.60 MPa', tolerance: '± 0.03 MPa', instrument: '压力表' },
        { id: 'JC-025', code: 'JC-025', station: '定位夹具', point: '夹紧到位信号', standard: '夹紧/松开磁性开关信号准确无漏报', tolerance: '信号 100% 正确', instrument: 'PLC 状态监控' },
        { id: 'JC-026', code: 'JC-026', station: '定位夹具', point: '定位面清洁度', standard: '定位面无切屑、无油污、无磕碰伤', tolerance: '目视合格', instrument: '目视 / 无尘白布' },
        { id: 'JC-027', code: 'JC-027', station: '定位夹具', point: '夹具与输送线对中', standard: '夹具中心相对输送中心线偏移', tolerance: '≤ 0.10 mm', instrument: '百分表' },
        { id: 'JC-028', code: 'JC-028', station: '定位夹具', point: '快换夹具锁紧', standard: '锁紧机构到位，拉钉贴合无间隙', tolerance: '间隙 ≤ 0.05 mm', instrument: '塞尺' },
        { id: 'JC-029', code: 'JC-029', station: '定位夹具', point: '夹具编号与程序版本', standard: '夹具编号、程序版本与工艺卡一致', tolerance: '核对一致', instrument: '工艺文件核对' },
        { id: 'JC-030', code: 'JC-030', station: '定位夹具', point: '防错销与防错传感器', standard: '异型号工件无法装入并触发防错', tolerance: '拦截率 100%', instrument: '异件样件验证' },

        { id: 'JC-031', code: 'JC-031', station: '拧紧装配', point: '拧紧轴扭矩精度', standard: '目标扭矩 25 N·m', tolerance: '偏差 ≤ ±3%', instrument: '动态扭矩测试仪' },
        { id: 'JC-032', code: 'JC-032', station: '拧紧装配', point: '拧紧轴转速', standard: '额定拧紧转速 300 rpm', tolerance: '± 10%', instrument: '控制器参数 / 转速表' },
        { id: 'JC-033', code: 'JC-033', station: '拧紧装配', point: '套筒规格与磨损', standard: '套筒规格 M8，内孔无磨圆、无裂纹', tolerance: '磨损 ≤ 0.1 mm', instrument: '量具 + 目视' },
        { id: 'JC-034', code: 'JC-034', station: '拧紧装配', point: '拧紧枪供气压力', standard: '供气压力 0.55–0.65 MPa', tolerance: '± 0.05 MPa', instrument: '气源压力表' },
        { id: 'JC-035', code: 'JC-035', station: '拧紧装配', point: '扭矩控制器校准', standard: '控制器校准证书在有效期内', tolerance: '证书有效', instrument: '证书 / 标签核对' },
        { id: 'JC-036', code: 'JC-036', station: '拧紧装配', point: '拧紧结果上传', standard: '每颗螺栓扭矩、角度数据完整上传 MES', tolerance: '上传率 100%', instrument: 'MES 记录核对' },
        { id: 'JC-037', code: 'JC-037', station: '拧紧装配', point: '浮锁滑牙判定', standard: '模拟浮锁、滑牙不良件可被拦截报警', tolerance: '拦截率 100%', instrument: '不良样件' },
        { id: 'JC-038', code: 'JC-038', station: '拧紧装配', point: '多轴同步偏差', standard: '各拧紧轴启动时差', tolerance: '≤ 50 ms', instrument: '控制器日志' },
        { id: 'JC-039', code: 'JC-039', station: '拧紧装配', point: '拧紧轴导轨润滑', standard: '直线导轨润滑脂充足、无干涩', tolerance: '润滑合格', instrument: '目视 / 润滑记录' },
        { id: 'JC-040', code: 'JC-040', station: '拧紧装配', point: '螺栓供料器', standard: '螺栓分选正确，无混料、无卡料', tolerance: '试运行合格', instrument: '连续试运行' },

        { id: 'JC-041', code: 'JC-041', station: '视觉检测', point: '相机镜头清洁', standard: '镜头无灰尘、油污、指纹', tolerance: '目视合格', instrument: '镜头纸 / 气吹' },
        { id: 'JC-042', code: 'JC-042', station: '视觉检测', point: '相机安装固定', standard: '支架无松动，焦距、光圈锁定', tolerance: '手动检查合格', instrument: '扳手 / 目视' },
        { id: 'JC-043', code: 'JC-043', station: '视觉检测', point: '光源亮度', standard: '光源控制器亮度设定 80%', tolerance: '衰减 ≤ 10%', instrument: '光源控制器' },
        { id: 'JC-044', code: 'JC-044', station: '视觉检测', point: '视觉定位重复精度', standard: '标准件连续定位 10 次', tolerance: '偏差 ≤ 0.05 mm', instrument: '标准件 + 软件读数' },
        { id: 'JC-045', code: 'JC-045', station: '视觉检测', point: '缺陷检出能力', standard: '标准缺陷样件全部检出', tolerance: '检出率 100%', instrument: '缺陷样件组' },
        { id: 'JC-046', code: 'JC-046', station: '视觉检测', point: '误报率', standard: '连续 50 件合格件测试', tolerance: '误报率 ≤ 1%', instrument: '统计记录' },
        { id: 'JC-047', code: 'JC-047', station: '视觉检测', point: '相机触发同步', standard: '工件到位到相机曝光延迟', tolerance: '≤ 20 ms', instrument: '示波器 / 光电信号' },
        { id: 'JC-048', code: 'JC-048', station: '视觉检测', point: '图像追溯', standard: '检测图片按产品序列号保存并可查询', tolerance: '可追溯率 100%', instrument: '系统查询' },
        { id: 'JC-049', code: 'JC-049', station: '视觉检测', point: '软件版本与配方', standard: '视觉软件版本、检测配方与工艺一致', tolerance: '版本核对一致', instrument: '版本信息核对' },
        { id: 'JC-050', code: 'JC-050', station: '视觉检测', point: '显示与操作终端', standard: '显示清晰无花屏，鼠标、键盘响应正常', tolerance: '功能合格', instrument: '功能检查' },

        { id: 'JC-051', code: 'JC-051', station: '下料码垛', point: '码垛机器人零点', standard: '各轴机械零点标定正确', tolerance: '偏差 ≤ 0.05°', instrument: '标定程序' },
        { id: 'JC-052', code: 'JC-052', station: '下料码垛', point: '抓取重复精度', standard: '标准块重复抓取 10 次落点', tolerance: '± 0.05 mm', instrument: '标准块 / 百分表' },
        { id: 'JC-053', code: 'JC-053', station: '下料码垛', point: '夹爪夹持力', standard: '额定夹持力 120 N', tolerance: '± 10%', instrument: '推拉力计' },
        { id: 'JC-054', code: 'JC-054', station: '下料码垛', point: '夹爪指面磨损', standard: '夹爪指面无明显磨沟', tolerance: '磨损 ≤ 1 mm', instrument: '游标卡尺' },
        { id: 'JC-055', code: 'JC-055', station: '下料码垛', point: '码垛托盘定位', standard: '托盘在定位边内到位', tolerance: '间隙 ≤ 2 mm', instrument: '钢直尺' },
        { id: 'JC-056', code: 'JC-056', station: '下料码垛', point: '码垛层间距', standard: '码垛层距设定 150 mm', tolerance: '± 1 mm', instrument: '参数核对 / 钢尺' },
        { id: 'JC-057', code: 'JC-057', station: '下料码垛', point: '围栏门锁联锁', standard: '开门即停机，关门后需复位才能启动', tolerance: '功能 100%', instrument: '功能测试' },
        { id: 'JC-058', code: 'JC-058', station: '下料码垛', point: '安全光栅响应', standard: '遮光后机器人停止响应时间', tolerance: '≤ 80 ms', instrument: '光栅测试仪' },
        { id: 'JC-059', code: 'JC-059', station: '下料码垛', point: '下料与主线联锁', standard: '下料输送与主线联锁信号正常，无误停', tolerance: '联动合格', instrument: '联动试运行' },
        { id: 'JC-060', code: 'JC-060', station: '下料码垛', point: '成品计数与标签', standard: '成品计数准确，标签打印清晰、信息可读', tolerance: '准确率 100%', instrument: '样件核对' }
      ]
    }
  ];

  global.CALIB_DATA = {
    version: 1,
    sheets: SHEETS,
    getSheet: function (id) {
      for (var i = 0; i < SHEETS.length; i++) {
        if (SHEETS[i].id === id) return SHEETS[i];
      }
      return SHEETS[0];
    },
    /* 统一展开为可核对条目：list 取分组行，table 取平铺行 */
    flattenItems: function (sheet) {
      if (sheet.kind === 'table') {
        return sheet.rows.map(function (r) { return { id: r.id, label: r.code + ' ' + r.point }; });
      }
      var out = [];
      sheet.groups.forEach(function (g) {
        g.rows.forEach(function (r) { out.push({ id: r.id, label: r.name }); });
      });
      return out;
    }
  };
})(window);
