// 基线对照版入口：同样在第一次进入细节时才加载其加载器与清单。
import { boot } from "../common/shell.js";

boot({
  mode: "naive",
  loaderUrl: new URL("./loader.js", import.meta.url).href,
}).catch((err) => {
  console.error("naive app boot failed", err);
  const hint = document.getElementById("boot-error");
  if (hint) hint.textContent = `应用启动失败：${err.message}`;
});
