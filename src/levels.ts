import type { Direction, LevelSpec } from "./engine";

export interface SymbolMeta {
  readonly id: string;
  readonly label: string;
  readonly glyph: string;
}

export const SYMBOL_META: Record<string, SymbolMeta> = {
  moon: { id: "moon", label: "月", glyph: "☾" },
  star: { id: "star", label: "星", glyph: "★" },
  bell: { id: "bell", label: "钟", glyph: "♫" },
  anchor: { id: "anchor", label: "锚", glyph: "⚓" },
  fish: { id: "fish", label: "鱼", glyph: "≈" },
  leaf: { id: "leaf", label: "叶", glyph: "❧" },
};

/** Standard six-symbol order used by every flap in both levels. */
const CYCLE = ["moon", "star", "bell", "anchor", "fish", "leaf"] as const;

export type BeatPlan = Readonly<Record<string, Direction>>;

export interface Level extends LevelSpec {
  /** A reference plan, one entry per beat. Used by the demo and tests. */
  readonly solution: readonly BeatPlan[];
  readonly accent: string;
}

export const LEVELS: readonly Level[] = [
  {
    id: "platform-bell",
    name: "月台初响",
    tagline: "两根杆，三拍。先扳，再等它转。",
    hint:
      "联杆同时带动「月台」和「发车」，但两块每扳一次的行程不同：月台只翻 1 页，发车翻 3 页。\n" +
      "第一拍扳联杆和钟杆，之后空过两拍，让发车和站钟把各自的三页自己翻完。\n" +
      "发车和站钟一路上都会路过别的图案；只有正好翻满行程的那一拍才算停稳。",
    accent: "#d9a441",
    flaps: [
      {
        id: "platform",
        label: "月台",
        cycle: CYCLE,
        start: "bell",
        travel: 1,
        waitSlots: 1,
      },
      {
        id: "departure",
        label: "发车",
        cycle: CYCLE,
        start: "star",
        travel: 3,
        waitSlots: 1,
      },
      {
        id: "clock",
        label: "站钟",
        cycle: CYCLE,
        start: "moon",
        travel: 3,
        waitSlots: 1,
      },
    ],
    levers: [
      {
        id: "link",
        label: "联杆",
        flaps: [
          { flapId: "platform" },
          { flapId: "departure" },
        ],
      },
      {
        id: "clock-lever",
        label: "钟杆",
        flaps: [{ flapId: "clock" }],
      },
    ],
    target: {
      platform: "anchor",
      departure: "fish",
      clock: "anchor",
    },
    solution: [
      { link: 1, "clock-lever": 1 },
      {},
      {},
    ],
  },
  {
    id: "reversed-night",
    name: "倒针之夜",
    tagline: "先排好动作，再让等待位替你数拍。",
    hint:
      "倒针杆把同一次扳动反向送给「站钟」：去向牌每次只进 1 格，站钟却朝反方向走 2 格。\n" +
      "三块牌要同拍停稳：去向需要 2 次正拨（2 格）到「月」，尾灯需要 1 次（2 格）到「鱼」，站钟需要 2 次反拨（共 4 格）到「锚」。\n" +
      "站钟共 4 格得两次扳动，所以第二拍趁它还在转，把第二个动作塞进它的等待位；之后两拍都空过，让两块各自走完剩余行程。\n" +
      "注意等待位只有 1 格，塞满的当拍不能再扳同一根杆；尾灯没有等待位，转着的时候扳尾灯杆会被整次拒绝。\n" +
      "参考节拍：第一拍倒针杆 + 尾灯杆，第二拍倒针杆，第三、四拍空过。",
    accent: "#7fb3c8",
    flaps: [
      {
        id: "board",
        label: "去向",
        cycle: CYCLE,
        start: "fish",
        travel: 1,
        waitSlots: 1,
      },
      {
        id: "clock",
        label: "站钟",
        cycle: CYCLE,
        start: "star",
        travel: 2,
        waitSlots: 1,
      },
      {
        id: "lamp",
        label: "尾灯",
        cycle: CYCLE,
        start: "bell",
        travel: 2,
        waitSlots: 0,
      },
    ],
    levers: [
      {
        id: "reverse",
        label: "倒针杆",
        flaps: [
          { flapId: "board" },
          { flapId: "clock", invertDirection: true },
        ],
      },
      {
        id: "lamp-lever",
        label: "尾灯杆",
        flaps: [{ flapId: "lamp" }],
      },
    ],
    target: {
      board: "moon",
      clock: "anchor",
      lamp: "fish",
    },
    solution: [
      { reverse: 1, "lamp-lever": 1 },
      { reverse: 1 },
      {},
      {},
    ],
  },
];

export function getLevel(id: string): Level {
  const level = LEVELS.find((candidate) => candidate.id === id);
  if (!level) throw new Error(`未知关卡: ${id}`);
  return level;
}
