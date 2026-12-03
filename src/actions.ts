/**
 * 命令动作执行器：所有命令的真实副作用集中在这里。
 * 面板拿到 ActionResult 后负责写最近执行、时序日志、Toast 与开关面板。
 * 页面组件与面板操作同一份 store，所以动作发生后页面上能直接看到变化。
 */
import { store } from './store';
import { navigate, pageUrl, scrollToSection } from './router';
import { HOME_SCHEDULE, pageTitle } from './data/docs';
import { FAST_QUERY, SLOW_QUERY } from './data/directory';
import type { CommandAction } from './types';

export interface ActionResult {
  ok: boolean;
  /** 一句能在 Toast / 最近记录里看懂的回执 */
  message: string;
  detail?: string;
  /** 覆盖命令自身的 keepOpen（一般由 Command.keepOpen 决定） */
  keepOpen?: boolean;
}

/** 剪贴板复制，带 execCommand 兜底（非安全上下文也能用）。 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到兜底方案 */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const DUTY_TEXT = HOME_SCHEDULE.map(
  (s) => `· ${s.time} ${s.title}（${s.location}，负责人：${s.owner}）`,
).join('\n');

const LEDGER_TEXT = [
  '匠造工坊 · 设备台账编号（GSB-EQ）',
  '· GSB-EQ-001  台锯 SawStop 类 · 木工锯切区',
  '· GSB-EQ-002  带锯 350 · B 区设备演示台',
  '· GSB-EQ-003  压刨 300 · 刨削区',
  '· GSB-EQ-004  平刨 250 · 刨削区',
  '· GSB-EQ-005  砂光机 · 打磨区',
  '· GSB-EQ-006  中央除尘系统 · 车间东北角',
].join('\n');

/** 竞态演示脚本：t=0 慢查询，t≈0.7s 快查询；轮次守卫在 useDirectorySearch 里拦截旧响应。 */
function startRaceDemo(): ActionResult {
  store.set({ paletteOpen: true, paletteQuery: SLOW_QUERY, traceOpen: true });
  store.addTrace(
    'demo:start',
    `竞态演示开始 t=0：发起慢查询 ${JSON.stringify(SLOW_QUERY)}（内置 ${2600}ms 延迟，轮次 R1）`,
    'demo',
  );
  window.setTimeout(() => {
    store.set({ paletteQuery: FAST_QUERY });
    store.addTrace(
      'demo:switch',
      `t≈700ms：用户快速改词，发起新查询 ${JSON.stringify(FAST_QUERY)}（约 420–660ms 返回，轮次 R2）；慢请求 R1 仍在途中`,
      'demo',
    );
  }, 700);
  return {
    ok: true,
    message: '竞态演示已启动：慢查询 race-slow 先发，0.7 秒后改发「设备」',
    detail: '请展开底部「时序日志」：快结果先渲染；2.6 秒后慢响应到达时会被轮次守卫丢弃并记录',
    keepOpen: true,
  };
}

/** 设备巡检模拟：进度写入全局 store，设备页实时可见，完成后 Toast 回执。 */
function runEquipmentInspection(): ActionResult {
  const s = store.getState();
  if (s.equipment.inspecting) {
    return { ok: false, message: '一轮巡检正在进行中', detail: '请等待当前巡检进度走完，或在设备页查看日志' };
  }
  const logId = Date.now();
  store.set({
    equipment: {
      ...s.equipment,
      inspecting: true,
      progress: 0,
      log: [
        ...s.equipment.log,
        { id: logId, at: Date.now(), text: '开始一轮设备巡检（命令面板触发，模拟）', tone: 'info' as const },
      ].slice(-20),
    },
  });

  const steps = ['读取 6 台设备台账', '核对安全锁与急停', '检查传动皮带与润滑', '检测除尘风管压差', '生成巡检报告'];
  const startedAt = Date.now();
  const DURATION = 2400;
  let stepIndex = 0;

  const timer = window.setInterval(() => {
    const current = store.getState().equipment;
    const progress = Math.min(100, Math.round(((Date.now() - startedAt) / DURATION) * 100));
    const nextStepIndex = Math.min(steps.length - 1, Math.floor((progress / 100) * steps.length));
    const patch: Partial<typeof current> = { progress };

    if (nextStepIndex > stepIndex) {
      stepIndex = nextStepIndex;
      patch.log = [
        ...current.log,
        { id: Date.now() + stepIndex, at: Date.now(), text: `巡检步骤 ${stepIndex + 1}/${steps.length}：${steps[stepIndex]}`, tone: 'info' as const },
      ].slice(-20);
    }

    if (progress >= 100) {
      window.clearInterval(timer);
      patch.inspecting = false;
      patch.progress = 100;
      patch.lastRunAt = Date.now();
      patch.log = [
        ...(patch.log ?? current.log),
        {
          id: Date.now() + 99,
          at: Date.now(),
          text: '巡检完成：6 台设备在线，0 项严重异常，GSB-EQ-003 压刨建议补加润滑油',
          tone: 'ok' as const,
        },
      ].slice(-20);
      store.set({ equipment: { ...store.getState().equipment, ...patch } });
      store.addToast('success', '设备巡检完成', '6 台设备已核对：0 项严重异常，1 条保养建议已写入日志');
      store.addTrace('exec:equip-inspect', '设备巡检模拟完成（约 2.4s），日志与进度已更新到设备管理页', 'ok');
      return;
    }
    store.set({ equipment: { ...current, ...patch } });
  }, 180);

  return {
    ok: true,
    message: '设备巡检已开始（约 2.4 秒）',
    detail: '关闭面板后可在「设备管理」页看到进度条推进与巡检日志，完成时有回执',
  };
}

export async function runAction(action: CommandAction): Promise<ActionResult> {
  const state = store.getState();

  switch (action.type) {
    case 'navigate': {
      const pageId = String(action.pageId);
      navigate(pageId);
      return { ok: true, message: `已打开《${pageTitle(pageId)}》`, detail: 'hash 路由已切换，左侧导航高亮与正文已更新' };
    }

    case 'open-help': {
      store.set({ helpOpen: true });
      return { ok: true, message: '已打开快捷键与演示说明弹窗' };
    }

    case 'theme-toggle': {
      const next = state.theme === 'light' ? 'dark' : 'light';
      store.set({ theme: next });
      return { ok: true, message: `主题已切换为${next === 'dark' ? '深色（工坊夜灯）' : '浅色（暖纸）'}`, detail: '选择已持久化，刷新后保持' };
    }

    case 'sidebar-toggle': {
      const next = !state.sidebarCollapsed;
      store.set({ sidebarCollapsed: next });
      return { ok: true, message: next ? '侧边导航已折叠' : '侧边导航已展开', detail: '正文阅读宽度已相应调整' };
    }

    case 'scroll-top': {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return { ok: true, message: '已平滑滚动到页面顶部' };
    }

    case 'scroll-section': {
      const sectionId = String(action.sectionId);
      const heading = String(action.heading ?? sectionId);
      // 等面板关闭、页面渲染稳定后再滚动（章节元素就在当前页）。
      window.requestAnimationFrame(() => scrollToSection(sectionId));
      return { ok: true, message: `已跳转到本节「${heading}」`, detail: '页面平滑滚动，章节标题带吸顶偏移' };
    }

    case 'copy-page-link': {
      const pageId = window.location.hash.replace(/^#\/?/, '').split('/')[0] || 'home';
      const url = pageUrl(pageId);
      const ok = await copyText(url);
      return ok
        ? { ok: true, message: '本页链接已复制到剪贴板', detail: url }
        : { ok: false, message: '复制失败：浏览器拒绝了剪贴板访问', detail: '可直接复制地址栏中的 URL' };
    }

    case 'print-page': {
      store.addTrace('exec:print', '本站「导出手册」动作：调用 window.print()（打印 / 另存 PDF）', 'info');
      // 给面板关闭一帧时间，避免打印对话框截获面板状态。
      window.setTimeout(() => window.print(), 120);
      return { ok: true, message: '已调起浏览器打印对话框', detail: '目标打印机选择「另存为 PDF」即可导出当前说明页——这是本站动作' };
    }

    case 'directory-task': {
      const summary = String(action.taskSummary ?? '目录任务已提交');
      store.addTrace('exec:directory', `目录命令动作（模拟）：${summary}`, 'ok');
      return { ok: true, message: summary, detail: '这是「模拟目录」返回的条目动作，与本站同名命令的打印动作不同' };
    }

    case 'race-demo':
      return startRaceDemo();

    case 'directory-fault-toggle': {
      const next = !state.directoryFault;
      store.set({ directoryFault: next });
      store.addTrace(
        next ? 'dir:fault-on' : 'dir:fault-off',
        next ? '目录故障开关已打开：后续目录请求将在约 380ms 后失败' : '目录故障开关已关闭：目录检索恢复正常',
        next ? 'warn' : 'ok',
      );
      return {
        ok: true,
        message: next ? '目录服务故障模拟已开启' : '目录服务已恢复',
        detail: next
          ? '目录组会显示失败态与「重试目录」；本站常用与当前页命令不受影响'
          : '目录组将按当前输入重新查询',
        keepOpen: true,
      };
    }

    // —— 工坊总览页动作 ——
    case 'home-copy-duty': {
      const ok = await copyText(`【匠造工坊 · 今日值班表】\n${DUTY_TEXT}`);
      return ok
        ? { ok: true, message: '今日值班表已复制', detail: '4 个时段、工位与负责人共 4 行' }
        : { ok: false, message: '值班表复制失败', detail: '可在首页排程卡片中手动查看' };
    }

    case 'home-mark-all-read': {
      const allRead: Record<string, boolean> = {};
      HOME_SCHEDULE.forEach((s) => {
        allRead[s.id] = true;
      });
      store.set({ home: { scheduleRead: allRead } });
      return { ok: true, message: `今日排程 ${HOME_SCHEDULE.length} 条已全部标为已读`, detail: '首页排程卡片的阅读进度已变为 4/4' };
    }

    case 'home-reset-read': {
      store.set({ home: { scheduleRead: {} } });
      return { ok: true, message: '今日排程阅读状态已重置为未读' };
    }

    // —— 设备管理页动作 ——
    case 'equip-filter': {
      const filter = String(action.filter) as AppStateEquipmentFilter;
      store.set((s) => ({ equipment: { ...s.equipment, filter } }));
      const label = filter === 'all' ? '全部设备' : filter === 'available' ? '可用设备' : '维护中设备';
      return { ok: true, message: `设备台账筛选已切换为「${label}」`, detail: '设备管理页表格已同步过滤' };
    }

    case 'equip-check-all': {
      const checks = { lock: true, lubrication: true, blade: true, grounding: true, emergencyStop: true };
      store.set((s) => ({ equipment: { ...s.equipment, checks } }));
      return { ok: true, message: '巡检清单 5 项已全部勾选', detail: '清单进度显示 100%' };
    }

    case 'equip-reset-checks': {
      const checks = { lock: false, lubrication: false, blade: false, grounding: false, emergencyStop: false };
      store.set((s) => ({ equipment: { ...s.equipment, checks } }));
      return { ok: true, message: '巡检清单勾选已重置' };
    }

    case 'equip-inspect':
      return runEquipmentInspection();

    case 'equip-copy-ledger': {
      const ok = await copyText(LEDGER_TEXT);
      return ok
        ? { ok: true, message: '设备台账编号已复制', detail: 'GSB-EQ-001 ~ 006 共 6 台设备' }
        : { ok: false, message: '台账编号复制失败' };
    }

    default:
      return { ok: false, message: `未知动作类型：${action.type}` };
  }
}

type AppStateEquipmentFilter = 'all' | 'available' | 'maintenance';
