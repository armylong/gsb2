/**
 * 记账区加载器（阅读包内一个很短的懒加载钩子）
 *
 * 只有用户点击“体验记账”时才动态 import 面板包；面板包及其样式不参与首屏请求。
 */
let ledgerModule = null;
let opening = null;

export function isLedgerOpen() {
  return Boolean(ledgerModule);
}

export async function openLedger() {
  if (opening) return opening;
  opening = import('../ledger/panel.js').then((mod) => {
    mod.openLedger();
    ledgerModule = mod;
    return mod;
  });
  return opening;
}

export async function closeLedger() {
  ledgerModule?.closeLedger?.();
  ledgerModule = null;
  opening = null;
}

export function toggleLedger() {
  return isLedgerOpen() ? closeLedger() : openLedger();
}
