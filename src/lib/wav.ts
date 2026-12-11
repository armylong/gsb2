/**
 * 最小 PCM WAV 解码器：只支持本项目生成的 16bit/mono PCM，
 * 避免 decodeAudioData 对容器/头部的兼容差异，让时序完全由样本计数决定。
 */
export interface PcmContainer {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  audioFormat: number;
  dataOffset: number;
  dataByteLength: number;
}

export function parseWavHeader(bytes: ArrayBuffer): PcmContainer {
  const view = new DataView(bytes);
  const riff = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  const wave = String.fromCharCode(view.getUint8(8), view.getUint8(9), view.getUint8(10), view.getUint8(11));
  if (riff !== 'RIFF' || wave !== 'WAVE') throw new Error('不是 RIFF/WAVE 文件');
  let offset = 12;
  let foundFmt = false;
  let dataOffset = 0;
  let dataByteLength = 0;
  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 16000;
  let bitsPerSample = 16;
  while (offset + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(...new Uint8Array(bytes, offset, 4));
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 'fmt ') {
      audioFormat = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      bitsPerSample = view.getUint16(body + 14, true);
      foundFmt = true;
    } else if (id === 'data') {
      dataOffset = body;
      dataByteLength = size;
      break;
    }
    offset = body + size + (size % 2);
  }
  if (!foundFmt || !dataOffset) throw new Error('WAV 缺少 fmt/data 块');
  if (audioFormat !== 1 || bitsPerSample !== 16) throw new Error('仅支持 16bit PCM WAV');
  return { sampleRate, channels, bitsPerSample, audioFormat, dataOffset, dataByteLength };
}

/** 把一段 16bit little-endian PCM 解码为 AudioBuffer（支持任意 sampleRate，由 ctx 重采样） */
export function decodePcm16(ctx: BaseAudioContext, bytes: ArrayBuffer, header: PcmContainer): AudioBuffer {
  const frameBytes = header.channels * 2;
  const availableFrames = Math.floor((bytes.byteLength - header.dataOffset) / frameBytes);
  const declaredFrames = Math.floor(header.dataByteLength / frameBytes);
  const frameCount = Math.max(0, Math.min(availableFrames, declaredFrames));
  const view = new DataView(bytes, header.dataOffset);
  const buffer = ctx.createBuffer(header.channels, frameCount, header.sampleRate);
  for (let ch = 0; ch < header.channels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < data.length; i++) {
      data[i] = view.getInt16((i * header.channels + ch) * 2, true) / 32768;
    }
  }
  return buffer;
}
