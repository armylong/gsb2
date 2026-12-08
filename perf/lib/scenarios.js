// 真实浏览器交互场景: 指针开合 / 连续移动 / 缩放 / 跨区域交接 / 键盘通路,
// 以及功能断言: 懒加载、加载中松开、布局稳定、锚点不漂移、滚动照常
import { pathToFileURL } from "node:url";

export const REGION_IDS = ["zoom-beetle", "zoom-butterfly"];

async function box(page, regionId) {
  const b = await page.locator(`#${regionId}`).boundingBox();
  if (!b) throw new Error(`region not found: ${regionId}`);
  return b;
}

function center(b) {
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

async function dbg(page) {
  return page.evaluate(() => window.__lensDebug.state());
}

async function dbgFull(page) {
  return page.evaluate(() => {
    const d = window.__lensDebug;
    return {
      version: d.version,
      events: d.events,
      frames: d.frames,
      layoutShifts: d.layoutShifts,
      longTasks: d.longTasks,
      highRequests: d.highRequests,
      state: d.state(),
    };
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 自适应滚到目标区域进入视口(不写死滚动量: 对照版占位节点会改变文档高度)
async function scrollRegionIntoView(page, regionId) {
  for (let i = 0; i < 10; i++) {
    const b = await box(page, regionId);
    if (b.y >= 40 && b.y + b.height <= 860) return b;
    await page.mouse.wheel(0, 420);
    await sleep(120);
  }
  return box(page, regionId);
}

/* ================= 性能场景(每个场景独立冷上下文 + trace) ================= */

export const perfScenarios = [
  {
    id: "open-close-x3",
    name: "按住开合 ×3",
    async run(page) {
      const b = await box(page, REGION_IDS[0]);
      const c = center(b);
      for (let i = 0; i < 3; i++) {
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await sleep(320);
        await page.mouse.move(c.x + 60, c.y - 40, { steps: 6 });
        await sleep(180);
        await page.mouse.up();
        await sleep(260);
      }
    },
  },
  {
    id: "drag-move",
    name: "按住连续移动 30 步",
    async run(page) {
      const b = await box(page, REGION_IDS[0]);
      await page.mouse.move(b.x + b.width * 0.2, b.y + b.height * 0.5);
      await page.mouse.down();
      await sleep(200);
      await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.5, { steps: 30 });
      await page.mouse.move(b.x + b.width * 0.8, b.y + b.height * 0.2, { steps: 14 });
      await sleep(200);
      await page.mouse.up();
      await sleep(200);
    },
  },
  {
    id: "zoom-wheel",
    name: "连续缩放 8 级",
    async run(page) {
      const b = await box(page, REGION_IDS[0]);
      const c = center(b);
      await page.locator(`#${REGION_IDS[0]}`).focus();
      await page.keyboard.press("Enter");
      await sleep(300);
      await page.mouse.move(c.x, c.y);
      for (let i = 0; i < 4; i++) {
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -120);
        await page.keyboard.up("Control");
        await sleep(90);
      }
      for (let i = 0; i < 4; i++) {
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, 120);
        await page.keyboard.up("Control");
        await sleep(90);
      }
      await sleep(200);
      await page.keyboard.press("Escape");
      await sleep(200);
    },
  },
  {
    id: "handoff-regions",
    name: "按住跨区域交接",
    async run(page) {
      const b1 = await box(page, REGION_IDS[0]);
      const start = { x: b1.x + b1.width / 2, y: b1.y + b1.height - 40 };
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await sleep(250);
      // 按住状态下滚页, 把第二块标本带入视口(同时验证滚页不打断当前操作)
      const b2 = await scrollRegionIntoView(page, REGION_IDS[1]);
      // 不松手, 连续移动进入第二块区域, 触发 handoff
      await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2, { steps: 26 });
      await sleep(250);
      await page.mouse.move(b2.x + b2.width * 0.3, b2.y + b2.height * 0.3, { steps: 10 });
      await sleep(150);
      await page.mouse.up();
      await sleep(200);
    },
  },
  {
    id: "keyboard-flow",
    name: "键盘打开/移动/缩放/收起",
    async run(page) {
      const loc = page.locator(`#${REGION_IDS[1]}`);
      await loc.focus();
      await page.keyboard.press("Enter");
      await sleep(250);
      for (let i = 0; i < 8; i++) await page.keyboard.press("ArrowRight");
      for (let i = 0; i < 6; i++) await page.keyboard.press("ArrowUp");
      await page.keyboard.press("+");
      await page.keyboard.press("+");
      await page.keyboard.press("-");
      await sleep(200);
      await page.keyboard.press("Escape");
      await sleep(200);
    },
  },
];

/* ================= 功能断言 ================= */

function check(name, cond, detail = "") {
  return { name, pass: Boolean(cond), detail: detail || (cond ? "ok" : "FAIL") };
}

export const functionalChecks = [
  {
    id: "lazy-load",
    name: "默认页零放大镜节点/零高清请求, 触发后才加载",
    async run(page, baseUrl) {
      const out = [];
      const requests = [];
      page.on("request", (r) => requests.push(r.url()));
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      await sleep(200);
      const initial = await dbg(page);
      out.push(check("触发前 DOM 中无放大镜", initial.lensInDOM === false));
      out.push(check("触发前无高清图请求", initial.highRequests.length === 0,
        JSON.stringify(initial.highRequests)));
      out.push(check("初始网络请求只含低清图",
        requests.some((u) => u.includes("-low.svg")) && !requests.some((u) => u.includes("-high.svg")),
        requests.join(" | ")));
      const b = await box(page, REGION_IDS[0]);
      const c = center(b);
      await page.mouse.move(c.x, c.y);
      await page.mouse.down();
      await sleep(500);
      const opened = await dbg(page);
      out.push(check("触发后放大镜进 DOM", opened.lensInDOM === true));
      out.push(check("触发后请求高清图", opened.highRequests.length >= 1,
        JSON.stringify(opened.highRequests)));
      await page.mouse.up();
      return out;
    },
  },
  {
    id: "release-during-load",
    name: "高清载入中松开: 立即收起, 迟到响应只进缓存不弹窗",
    async run(page, baseUrl) {
      await page.route("**/*-high.svg", async (route) => {
        setTimeout(() => route.continue(), 900);
      });
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      const b = await box(page, REGION_IDS[0]);
      const c = center(b);
      await page.mouse.move(c.x, c.y);
      await page.mouse.down();
      await sleep(120); // 高清还在 900ms 的延迟里
      await page.mouse.up();
      const atRelease = await dbg(page);
      const early = [check("加载中松开后立即收起", atRelease.open === false)];
      await sleep(1400); // 等迟到的高清响应回来
      const afterLate = await dbgFull(page);
      early.push(check("迟到响应后仍保持收起", afterLate.state.open === false));
      early.push(check("产生 high-late-ignored 令牌作废记录",
        afterLate.events.some((e) => e.type === "high-late-ignored")));
      early.push(check("高清 URL 只请求一次(进缓存)",
        afterLate.highRequests.length === 1, JSON.stringify(afterLate.highRequests)));
      // 再次打开应直接命中缓存且正常工作
      await page.mouse.down();
      await sleep(300);
      const reopen = await dbg(page);
      early.push(check("再次打开仍跟随当前操作", reopen.open === true && reopen.regionId === REGION_IDS[0]));
      await page.mouse.up();
      return early;
    },
  },
  {
    id: "layout-stability",
    name: "连续开合后页面布局不变化(对照版应出现位移)",
    async run(page, baseUrl) {
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      const probe = async () =>
        page.evaluate(() => {
          const els = [
            document.querySelector(".site-header__title"),
            ...document.querySelectorAll(".specimen__text p"),
            document.querySelector(".site-footer"),
          ].filter(Boolean);
          return {
            boxes: els.map((el) => {
              const r = el.getBoundingClientRect();
              return { top: Math.round(r.top + window.scrollY), left: Math.round(r.left + window.scrollX) };
            }),
            scrollH: document.documentElement.scrollHeight,
            scrollY: window.scrollY,
          };
        });
      const before = await probe();
      // 打开期间的实时几何: 在页面里挂探针, 放大镜打开的每一刻都记录文档高度与页脚位置
      // 对照版的占位节点进入文档流会立刻抬高 scrollHeight; 优化版 fixed 浮层则恒不变
      const driftPromise = page.evaluate(() => {
        return new Promise((resolve) => {
          const footer = document.querySelector(".site-footer");
          const baseTop = footer.getBoundingClientRect().top + window.scrollY;
          const baseH = document.documentElement.scrollHeight;
          const samples = [];
          const t0 = performance.now();
          const timer = setInterval(() => {
            const h = document.documentElement.scrollHeight;
            const top = footer.getBoundingClientRect().top + window.scrollY;
            const lensOpen = Boolean(document.querySelector(".magnifier.is-open"));
            samples.push({
              dt: Math.round(performance.now() - t0),
              heightDelta: h - baseH,
              footerDelta: Math.round(top - baseTop),
              lensOpen,
            });
          }, 40);
          setTimeout(() => {
            clearInterval(timer);
            resolve(samples.filter((s) => s.lensOpen));
          }, 2600);
        });
      });
      const b = await box(page, REGION_IDS[0]);
      const c = center(b);
      for (let i = 0; i < 4; i++) {
        await page.mouse.move(c.x, c.y);
        await page.mouse.down();
        await sleep(180);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -120);
        await page.keyboard.up("Control");
        await sleep(120);
        await page.mouse.up();
        await sleep(220);
      }
      const drift = await driftPromise; // 与开合循环并行采样
      const after = await probe();
      const full = await dbgFull(page);
      const maxHeightDrift = drift.reduce((m, s) => Math.max(m, Math.abs(s.heightDelta)), 0);
      const maxFooterDrift = drift.reduce((m, s) => Math.max(m, Math.abs(s.footerDelta)), 0);
      const isGood = full.version === "good";
      return [
        check("文字与页脚几何位置零变化(开合结束后)", JSON.stringify(before.boxes) === JSON.stringify(after.boxes),
          JSON.stringify(before.boxes) === JSON.stringify(after.boxes) ? "ok" : "结束后仍未回弹"),
        // 版本感知: 优化版要求打开中零漂移; 对照版的反模式必然推高文档, 能稳定观测到漂移才算对照成立
        check("打开期间文档高度稳定性(实时探针, 按版本预期)",
          isGood ? maxHeightDrift === 0 : maxHeightDrift > 0,
          isGood
            ? `优化版应恒为 0: 最大变化=${maxHeightDrift}px`
            : `对照版应推挤文档: 打开中 scrollHeight 最大变化=${maxHeightDrift}px, 页脚位移=${maxFooterDrift}px, 样本=${drift.length}`),
        check("文档总高度回到初始值", before.scrollH === after.scrollH,
          `${before.scrollH} -> ${after.scrollH}`),
        check("页面累计 CLS 符合该版本预期",
          isGood ? full.layoutShifts.reduce((a, s) => a + s.value, 0) === 0 : full.layoutShifts.length > 0,
          `cls=${full.layoutShifts.reduce((a, s) => a + s.value, 0).toFixed(4)} shifts=${full.layoutShifts.length}`),
      ];
    },
  },
  {
    id: "zoom-anchor",
    name: "连续缩放中心钉住所选位置",
    async run(page, baseUrl) {
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      const b = await box(page, REGION_IDS[0]);
      const px = b.x + b.width * 0.32;
      const py = b.y + b.height * 0.61;
      await page.mouse.move(px, py);
      await page.mouse.down();
      await sleep(300);
      const s0 = await dbg(page);
      const anchors = [{ fx: s0.fx, fy: s0.fy }];
      for (let i = 0; i < 5; i++) {
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, -120);
        await page.keyboard.up("Control");
        await sleep(80);
        anchors.push(await dbg(page));
      }
      const fxStable = anchors.every((a) => Math.abs(a.fx - s0.fx) < 1e-9);
      const fyStable = anchors.every((a) => Math.abs(a.fy - s0.fy) < 1e-9);
      const zoomGrew = anchors[anchors.length - 1].zoom > s0.zoom;
      await page.mouse.up();
      return [
        check("缩放过程归一化焦点 fx 不变", fxStable, anchors.map((a) => a.fx.toFixed(4)).join(", ")),
        check("缩放过程归一化焦点 fy 不变", fyStable, anchors.map((a) => a.fy.toFixed(4)).join(", ")),
        check("缩放级别确实增大且被夹在最大值内",
          zoomGrew && anchors[anchors.length - 1].zoom <= 4.0,
          `${s0.zoom} -> ${anchors[anchors.length - 1].zoom}`),
      ];
    },
  },
  {
    id: "handoff-and-scroll",
    name: "按住滑过另一区域不中断交接; 打开状态下文字照常滚动",
    async run(page, baseUrl) {
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      const b1 = await box(page, REGION_IDS[0]);
      await page.mouse.move(b1.x + b1.width / 2, b1.y + b1.height - 40);
      await page.mouse.down();
      await sleep(250);
      await scrollRegionIntoView(page, REGION_IDS[1]); // 按住时滚页, 把第二块标本带入视口
      const b2 = await box(page, REGION_IDS[1]);
      await page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2, { steps: 24 });
      await sleep(200);
      const mid = await dbgFull(page);
      const handoff = [
        check("出现 handoff 事件", mid.events.some((e) => e.type === "handoff")),
        check("交接后放大镜跟随第二块区域", mid.state.open === true && mid.state.regionId === REGION_IDS[1]),
      ];
      // 保持按住状态时用键盘滚动页面文字
      const y0 = await page.evaluate(() => window.scrollY);
      await page.mouse.wheel(0, 480); // 未按 ctrl, 是普通页面滚动
      await sleep(250);
      const y1 = await page.evaluate(() => window.scrollY);
      handoff.push(check("放大镜打开期间页面文字照常滚动", y1 > y0, `${y0} -> ${y1}`));
      const stillOpen = await dbg(page);
      handoff.push(check("滚动后放大镜仍跟住当前操作", stillOpen.open === true && stillOpen.regionId === REGION_IDS[1]));
      await page.mouse.up();
      const closed = await dbg(page);
      handoff.push(check("松开后收起", closed.open === false));
      return handoff;
    },
  },
  {
    id: "keyboard-control",
    name: "键盘可打开、方向键移动、Esc 收起",
    async run(page, baseUrl) {
      await page.goto(baseUrl, { waitUntil: "networkidle" });
      const loc = page.locator(`#${REGION_IDS[1]}`);
      await loc.focus();
      await page.keyboard.press("Enter");
      await sleep(250);
      const opened = await dbg(page);
      const out = [check("Enter 打开放大镜", opened.open === true && opened.mode === "keyboard")];
      const before = { fx: opened.fx, fy: opened.fy };
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowDown");
      await sleep(100);
      const moved = await dbg(page);
      out.push(check("方向键改变焦点位置", moved.fx > before.fx && moved.fy > before.fy,
        `(${before.fx.toFixed(3)},${before.fy.toFixed(3)}) -> (${moved.fx.toFixed(3)},${moved.fy.toFixed(3)})`));
      await page.keyboard.press("Escape");
      await sleep(200);
      const closed = await dbg(page);
      out.push(check("Esc 收起", closed.open === false));
      return out;
    },
  },
];

export { dbgFull, sleep };
