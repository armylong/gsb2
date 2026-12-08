import zlib from 'node:zlib';

export default function gzipSize(input) {
  if (input === null || input === undefined) return 0;
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input));
  return zlib.gzipSync(buf, { level: 9 }).length;
}
