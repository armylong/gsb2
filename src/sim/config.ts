import type {
  AvailabilityWindow,
  Layout,
  PageContent,
  Scenario,
  SignConfig,
} from "./types";

const H = 60 * 60 * 1000;
const min = 60 * 1000;

export function windowLabel(windows: AvailabilityWindow[]): string {
  return windows
    .map((w) => `${clock(w.start)}–${clock(w.end)}`)
    .join(" / ");
}

function clock(ms: number): string {
  const h = Math.floor(ms / H);
  const m = Math.floor((ms % H) / min);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** 2026-12-03 08:45:00 UTC 为演练起点。 */
export const SCENARIO_BASE = Date.UTC(2026, 11, 3, 8, 45, 0);

export const SIGNS: SignConfig[] = [
  {
    id: "sign-a",
    name: "研发中心 A 牌",
    location: "3F 楼梯口",
    windows: [{ start: 9 * H, end: 18 * H }],
    refreshMs: 45_000,
    layoutSwitchMs: 20_000,
    initialPage: {
      title: "研发中心 · 三楼",
      subtitle: "今日可用 09:00–18:00",
      footer: "EPD-01",
      layout: "standard",
    },
  },
  {
    id: "sign-b",
    name: "会议室 B 牌",
    location: "2F 会议室门口",
    windows: [
      { start: 8 * H, end: 12 * H },
      { start: 13 * H, end: 17 * H + 30 * min },
    ],
    refreshMs: 30_000,
    layoutSwitchMs: 15_000,
    initialPage: {
      title: "会议室 B",
      subtitle: "空闲 · 可预约",
      footer: "EPD-02",
      layout: "standard",
    },
  },
  {
    id: "sign-c",
    name: "前台 C 牌",
    location: "1F 前台",
    windows: [{ start: 8 * H, end: 20 * H }],
    refreshMs: 60_000,
    layoutSwitchMs: 25_000,
    initialPage: {
      title: "前台指引",
      subtitle: "访客请登记",
      footer: "EPD-03",
      layout: "standard",
    },
  },
];

const at = (hh: number, mm = 0, ss = 0) =>
  Date.UTC(2026, 11, 3, hh, mm, ss);

const page = (
  title: string,
  subtitle: string,
  footer: string,
  layout: Layout = "standard",
): PageContent => ({ title, subtitle, footer, layout });

export const SCENARIOS: Scenario[] = [
  {
    id: "power-loss",
    name: "刷到一半断电",
    short: "断电",
    description:
      "A 牌正刷到一半时断电，旧画面保留。断电期间又发了一版，等恢复供电时它已过期；最早那版恢复后继续刷完。",
    startAt: at(9, 0, 0),
    durationMs: 10 * min,
    focusSignId: "sign-a",
    steps: [
      {
        at: at(9, 0, 0),
        kind: "dispatch",
        targets: ["sign-a", "sign-b"],
        content: page(
          "临时改期通知",
          "今日 14:00 场地维护",
          "前台 2026-12-03",
        ),
        ttlMs: 150_000,
        note: "首版：A、B 同时改字。A 需 45 秒，B 需 30 秒。",
      },
      {
        at: at(9, 0, 20),
        kind: "power",
        signId: "sign-a",
        on: false,
        note: "A 牌刷到第 20 秒时断电。",
      },
      {
        at: at(9, 0, 35),
        kind: "dispatch",
        targets: ["sign-a"],
        content: page(
          "临时改期通知（修订）",
          "维护改到 15:00",
          "前台 2026-12-03",
        ),
        ttlMs: 30_000,
        note: "断电期间补发修订版，有效期只有 30 秒。",
      },
      {
        at: at(9, 1, 35),
        kind: "power",
        signId: "sign-a",
        on: true,
        note: "恢复供电：修订版已过期，首版仍在有效期内。",
      },
      {
        at: at(9, 2, 40),
        kind: "dispatch",
        targets: ["sign-a", "sign-c"],
        content: page(
          "场地维护完成",
          "14:00 恢复使用",
          "物业 2026-12-03",
          "poster",
        ),
        ttlMs: 10 * min,
        note: "换版面：A 的版面切换与 C 的刷新正好有重叠。",
      },
    ],
  },
  {
    id: "backlog",
    name: "刷新中连发两版",
    short: "排队",
    description:
      "B 牌正在刷第一版时，又连发两版。三份稿件依次排队，页面能看出它接下来先处理哪份，已显示画面与最近送出的稿分开。",
    startAt: at(9, 0, 0),
    durationMs: 6 * min,
    focusSignId: "sign-b",
    steps: [
      {
        at: at(9, 0, 0),
        kind: "dispatch",
        targets: ["sign-b"],
        content: page("上午会议", "9:30 项目评审", "会议室 B"),
        ttlMs: 4 * min,
        note: "第一版开始刷新（30 秒）。",
      },
      {
        at: at(9, 0, 10),
        kind: "dispatch",
        targets: ["sign-b"],
        content: page("上午会议（加场）", "10:00 需求澄清", "会议室 B"),
        ttlMs: 4 * min,
        note: "刷新期间发第二版。",
      },
      {
        at: at(9, 0, 20),
        kind: "dispatch",
        targets: ["sign-b"],
        content: page("上午会议（终版）", "10:00 需求澄清 · 11:00 复盘", "会议室 B"),
        ttlMs: 4 * min,
        note: "刷新期间再发第三版。",
      },
      {
        at: at(9, 1, 30),
        kind: "dispatch",
        targets: ["sign-a", "sign-b"],
        content: page("午间轮值", "12:00–13:00 前台值守", "行政", "compact"),
        ttlMs: 8 * min,
        note: "A、B 同一稿，版面切换。",
      },
    ],
  },
  {
    id: "window-gap",
    name: "跨时段与过期",
    short: "时段",
    description:
      "11:59:40 发稿时 B 牌只剩 20 秒可用时段，不够 45 秒的刷新。短有效期那版会过期；长有效期那版一直等到 13:00 下一时段才开始。",
    startAt: at(11, 58, 0),
    durationMs: 70 * min,
    focusSignId: "sign-b",
    steps: [
      {
        at: at(11, 59, 40),
        kind: "dispatch",
        targets: ["sign-b"],
        content: page("午后闭门", "12:00–13:00 设备检修", "会议室 B"),
        ttlMs: 10 * min,
        note: "短有效期：12:09:40 到期，赶不上 13:00。",
      },
      {
        at: at(11, 59, 45),
        kind: "dispatch",
        targets: ["sign-b"],
        content: page("设备检修（保留）", "13:00 恢复开放", "行政"),
        ttlMs: 120 * min,
        note: "长有效期：能撑到下一时段。",
      },
      {
        at: at(12, 40, 0),
        kind: "dispatch",
        targets: ["sign-a"],
        content: page("午休", "13:30 继续办公", "研发中心"),
        ttlMs: 30 * min,
        note: "A 牌时段内正常刷新。",
      },
    ],
  },
  {
    id: "layout-overlap",
    name: "版面切换重叠",
    short: "重叠",
    description:
      "A 与 B 都要换版面。错开 20 秒发稿，两个版面切换区间仍然重叠，事件流会标出来。演练结束可核对各牌最终画面。",
    startAt: at(9, 0, 0),
    durationMs: 5 * min,
    focusSignId: "sign-a",
    steps: [
      {
        at: at(9, 0, 0),
        kind: "dispatch",
        targets: ["sign-a"],
        content: page("年度开放日", "10:00 展厅开放", "研发中心", "poster"),
        ttlMs: 5 * min,
        note: "A 换海报版：45 秒刷新 + 20 秒版面切换。",
      },
      {
        at: at(9, 0, 20),
        kind: "dispatch",
        targets: ["sign-b"],
        content: page("访客登记", "请至 2F 前台", "行政", "compact"),
        ttlMs: 5 * min,
        note: "B 换紧凑版：30 秒刷新 + 15 秒版面切换。",
      },
      {
        at: at(9, 1, 30),
        kind: "dispatch",
        targets: ["sign-c"],
        content: page("欢迎参观", "开放日签到处", "前台", "poster"),
        ttlMs: 5 * min,
        note: "C 也换版面，刷新 60 秒。",
      },
    ],
  },
];

export function scenarioById(id: string): Scenario {
  const scenario = SCENARIOS.find((s) => s.id === id);
  if (!scenario) throw new Error(`未知剧本: ${id}`);
  return scenario;
}

