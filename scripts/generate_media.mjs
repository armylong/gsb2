// Regenerates the sample clips in public/media.
// Each clip has a moving light and a one-second ruler so that any frame can be
// matched to the subtitle shown beside it. Usage: node scripts/generate_media.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'media');
mkdirSync(outDir, { recursive: true });

const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';

function run(args) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${args.slice(-3).join(' ')}`);
}

// The sprite has a soft radial falloff; it is generated once and reused.
const sprite = path.join(outDir, '.sprite-warm.png');
const spriteCool = path.join(outDir, '.sprite-cool.png');

function makeSprite(file, size, color) {
  if (existsSync(file)) return;
  run([
    '-f', 'lavfi', '-i', `color=c=black:s=${size}x${size}`,
    '-vf', `format=rgba,geq=r=${color.r}:g=${color.g}:b=${color.b}:a='255*pow(max(0,1-hypot(X-${size / 2},Y-${size / 2})/${size / 2}),1.7)':i=bilinear`,
    '-frames:v', '1', '-y', file,
  ]);
}

makeSprite(sprite, 240, { r: 244, g: 205, b: 138 });
makeSprite(spriteCool, 260, { r: 132, g: 210, b: 238 });

// A soft sine drone plus a once-per-second tick, so audio gives a second
// reference independent of the picture.
function audioExpr(duration, rootHz) {
  const tick = `0.13*sin(2*PI*(760+120*floor(t))*t)*exp(-30*mod(t,1))`;
  const pad = `0.05*sin(2*PI*${rootHz}*t)+0.028*sin(2*PI*${rootHz * 1.5}*t)+0.02*sin(2*PI*${rootHz * 2}*t)`;
  return `${pad}+${tick}`;
}

function renderClip({ id, duration, rootHz, colors, spriteA, spriteB, spriteC, out }) {
  const args = [
    '-f', 'lavfi', '-i', `gradients=s=640x360:r=12:d=${duration}:c0=${colors[0]}:c1=${colors[1]}:c2=${colors[2]}:nb_colors=3:type=spiral:speed=0.011`,
    '-loop', '1', '-i', spriteA,
    '-loop', '1', '-i', spriteB,
    '-loop', '1', '-i', spriteC,
    '-f', 'lavfi', '-i', `aevalsrc='${audioExpr(duration, rootHz)}':s=24000:d=${duration}`,
    '-t', String(duration),
  ];
  const overlays = [
    `[0:v]format=yuv420p[b0]`,
    `[1:v]format=rgba,colorchannelmixer=aa=0.42[v1]`,
    `[2:v]format=rgba,colorchannelmixer=aa=0.30[v2]`,
    `[3:v]format=rgba,colorchannelmixer=aa=0.34[v3]`,
    `[b0][v1]overlay=x='210+96*sin(0.17*t)':y='176+48*cos(0.20*t)':eval=frame[s1]`,
    `[s1][v2]overlay=x='438+66*sin(0.25*t+1.7)':y='118+38*cos(0.23*t)':eval=frame[s2]`,
    `[s2][v3]overlay=x='96+54*sin(0.31*t+3.4)':y='252+24*cos(0.18*t)':eval=frame[s3]`,
    `[s3]drawbox=x=24:y=330:w=592:h=3:color=0xffffff@0.16:t=fill,drawbox=x=24:y=330:w=40:h=3:color=0xffffff@0.82:t=fill,format=yuv420p[o]`,
  ];
  run([
    ...args,
    '-filter_complex', overlays.join(';'),
    '-map', '[o]', '-map', '4:a',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '33', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-c:a', 'aac', '-b:a', '32k', '-ac', '1',
    '-t', String(duration), '-y', path.join(outDir, out),
  ]);
}

renderClip({
  id: 'cloudline', duration: 14, rootHz: 196,
  colors: ['0x0b1a2a', '0x24506b', '0xcf8d5a'],
  spriteA: sprite, spriteB: spriteCool, spriteC: sprite,
  out: 'cloudline.mp4',
});

renderClip({
  id: 'tideline', duration: 11, rootHz: 174,
  colors: ['0x06202a', '0x1b5566', '0xd9b07a'],
  spriteA: spriteCool, spriteB: sprite, spriteC: spriteCool,
  out: 'tideline.mp4',
});

renderClip({
  id: 'nightflight', duration: 9, rootHz: 220,
  colors: ['0x070d1c', '0x1a2a55', '0x8fb6e0'],
  spriteA: spriteCool, spriteB: spriteCool, spriteC: sprite,
  out: 'nightflight.mp4',
});

console.log('media written to', outDir);
