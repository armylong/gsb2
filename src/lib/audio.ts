// 简单音高提示: 正弦/三角波蜂鸣, 不做真实音色
let ctx: AudioContext | null = null

function ac(): AudioContext {
  if (!ctx) ctx = new AudioContext()
  if (ctx.state === 'suspended') void ctx.resume()
  return ctx
}

export function playPitch(midi: number, dur = 0.5, when = 0): void {
  const c = ac()
  const t = c.currentTime + when
  const o = c.createOscillator()
  const g = c.createGain()
  o.type = 'triangle'
  o.frequency.value = 440 * Math.pow(2, (midi - 69) / 12)
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(0.25, t + 0.02)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  o.connect(g)
  g.connect(c.destination)
  o.start(t)
  o.stop(t + dur + 0.05)
}

export function playChord(midis: number[], dur = 0.8): void {
  midis.forEach((m) => playPitch(m, dur))
}

/** 逐拍播放, 每拍一个和弦 */
export function playSequence(beats: number[][], beatDur = 0.6): void {
  beats.forEach((chord, i) => chord.forEach((m) => playPitch(m, beatDur * 1.05, i * beatDur)))
}
