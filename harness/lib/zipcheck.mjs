// 最小 ZIP(store) 严格校验: 解析 central directory, 校验每条目的
// local header 偏移唯一递增, 并对数据重算 CRC32 比对。不依赖外部库。
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function verifyZip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // EOCD: 从尾部找签名
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("找不到 EOCD");
  const count = dv.getUint16(eocd + 10, true);
  const cdStart = dv.getUint32(eocd + 16, true);
  const entries = [];
  let p = cdStart;
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("中央目录签名错误");
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const size = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nlen));
    entries.push({ name, method, crc, size, off });
    p += 46 + nlen + elen + clen;
  }
  // 偏移必须唯一且严格递增(无重叠)
  const offs = entries.map(e => e.off);
  if (new Set(offs).size !== offs.length) throw new Error("存在重复 local 偏移(重叠条目)");
  if (offs.some((o, i) => i > 0 && o <= offs[i - 1])) throw new Error("local 偏移未递增");

  for (const e of entries) {
    if (dv.getUint32(e.off, true) !== 0x04034b50)
      throw new Error(`${e.name}: local 签名错误`);
    const lnlen = dv.getUint16(e.off + 26, true);
    const lelen = dv.getUint16(e.off + 28, true);
    const dstart = e.off + 30 + lnlen + lelen;
    const data = buf.subarray(dstart, dstart + e.size);
    if (e.method !== 0) throw new Error(`${e.name}: 仅支持 store, 实际 method=${e.method}`);
    if (crc32(data) !== e.crc) throw new Error(`${e.name}: CRC32 不匹配`);
  }
  return { count, names: entries.map(e => e.name) };
}
