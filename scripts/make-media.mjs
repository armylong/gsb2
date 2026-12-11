// Regenerates the two sample reels in public/media with ffmpeg.
//
// The reels are checked into the repository, so this is only needed when the
// samples must change. Both builds use exactly these files.
//
// Usage: node scripts/make-media.mjs

import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';

const ffmpeg = process.env.FFMPEG || 'ffmpeg';
mkdirSync('public/media', { recursive: true });

const jobs = [
  {
    out: 'public/media/reel-a.mp4',
    filter:
      'gradients=size=640x360:rate=30:duration=16:c0=0x0f172a:c1=0x155e75:c2=0xc0843c:c3=0xf1f5f9:nb_colors=4:speed=0.012',
  },
  {
    out: 'public/media/reel-b.mp4',
    filter:
      'gradients=size=640x360:rate=30:duration=14:c0=0x1a0f25:c1=0x7a2e3b:c2=0xd6a05c:c3=0xf5ead9:nb_colors=4:speed=0.022',
  },
];

for (const job of jobs) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    job.filter,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-preset',
    'veryfast',
    '-crf',
    '31',
    '-movflags',
    '+faststart',
    '-an',
    '-y',
    job.out,
  ];
  const result = spawnSync(ffmpeg, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`ffmpeg failed for ${job.out}`);
    process.exit(result.status ?? 1);
  }
  console.log(`wrote ${job.out}`);
}
