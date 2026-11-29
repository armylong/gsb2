import type { SharedState } from '../types';

/**
 * 筛选条件的分享编码: JSON → UTF-8 → base64url。
 * 条件里只存 cellId、框坐标和补测值,不含读数本身,
 * 因此“同样的数据 + 同样的条件”必然重现同样的对照;数据版本不匹配时拒绝载入。
 */

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, '='));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function encodeShare(state: SharedState): string {
  const json = JSON.stringify(state);
  const bytes = new TextEncoder().encode(json);
  return toBase64Url(bytes);
}

export function decodeShare(token: string): SharedState {
  const bytes = fromBase64Url(token);
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json) as SharedState;
}

/** 生成可直接发给同事的完整链接(哈希片段,不会发到服务器) */
export function buildShareUrl(state: SharedState, base: string = window.location.origin + window.location.pathname): string {
  return `${base}#s=${encodeShare(state)}`;
}

export function readShareFromLocation(hash: string = window.location.hash): SharedState | null {
  const m = hash.match(/[#&]s=([^&]+)/);
  if (!m) return null;
  return decodeShare(m[1]);
}
