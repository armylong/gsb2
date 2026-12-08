// 智能调度版入口：loader 模块在第一次进入细节时才动态 import。
import { boot } from "../common/shell.js";

boot({
  mode: "smart",
  loaderUrl: new URL("./loader.js", import.meta.url).href,
}).catch((err) => {
  console.error("smart app boot failed", err);
  const hint = document.getElementById("boot-error");
  if (hint) hint.textContent = `应用启动失败：${err.message}`;
});
