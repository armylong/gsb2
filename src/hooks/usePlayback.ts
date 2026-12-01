import { useCallback, useEffect, useRef, useState } from 'react';

export interface PlaybackState {
  playing: boolean;
  /** 当前帧（0 起） */
  frame: number;
  /** 本次循环还剩几遍；0 表示不做有限循环 */
  loopsLeft: number;
}

export interface PlaybackOptions {
  frameCount: number;
  fps: number;
  /** 循环起点帧 */
  loopStart: number;
  /** 要检查的遍数（含当前这遍），Infinity 表示一直循环 */
  loopTimes: number;
  onFrame: (frame: number) => void;
}

/**
  requestAnimationFrame 驱动的逐帧播放。
 * 换 fps 只改变每帧停留的墙钟时间（1/fps），帧号与画的对应关系不变。
 * 有限循环跑满 loopTimes 遍后自动停在循环起点。
 */
export function usePlayback({
  frameCount,
  fps,
  loopStart,
  loopTimes,
  onFrame,
}: PlaybackOptions) {
  const [state, setState] = useState<PlaybackState>({
    playing: false,
    frame: 0,
    loopsLeft: 0,
  });
  const rafRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number>(0);
  const accRef = useRef<number>(0);
  const frameRef = useRef(0);
  const loopsRef = useRef(0);
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;

  const stop = useCallback(() => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    setState((s) => ({ ...s, playing: false }));
  }, []);

  const tick = useCallback(
    (now: number) => {
      const frameMs = 1000 / Math.max(fps, 1);
      if (lastTimeRef.current === 0) lastTimeRef.current = now;
      accRef.current += now - lastTimeRef.current;
      lastTimeRef.current = now;

      let guard = 0;
      while (accRef.current >= frameMs && guard < frameCount + 2) {
        accRef.current -= frameMs;
        guard += 1;
        let next = frameRef.current + 1;
        if (next >= frameCount) {
          next = Math.min(loopStart, frameCount - 1);
          if (loopsRef.current > 0) {
            loopsRef.current -= 1;
            if (loopsRef.current === 0) {
              frameRef.current = next;
              onFrameRef.current(next);
              setState({ playing: false, frame: next, loopsLeft: 0 });
              rafRef.current = null;
              return;
            }
          }
        }
        frameRef.current = next;
        onFrameRef.current(next);
        setState((s) => ({ ...s, frame: next, loopsLeft: loopsRef.current }));
      }
      rafRef.current = requestAnimationFrame(tick);
    },
    [fps, frameCount, loopStart],
  );

  const play = useCallback(
    (fromFrame: number) => {
      if (frameCount === 0) return;
      stop();
      frameRef.current = fromFrame;
      // 从循环起点开始时，当前这遍也算一遍；从中间起播则在第一次回到起点时再计数
      const finite = Number.isFinite(loopTimes);
      loopsRef.current = finite ? Math.max(loopTimes - (fromFrame === loopStart ? 1 : 0), 0) : 0;
      lastTimeRef.current = 0;
      accRef.current = 0;
      setState({ playing: true, frame: fromFrame, loopsLeft: loopsRef.current });
      rafRef.current = requestAnimationFrame(tick);
    },
    [frameCount, loopTimes, stop, tick],
  );

  const seek = useCallback(
    (frame: number) => {
      const f = Math.min(Math.max(frame, 0), Math.max(frameCount - 1, 0));
      frameRef.current = f;
      onFrameRef.current(f);
      setState((s) => ({ ...s, frame: f }));
    },
    [frameCount],
  );

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  return { ...state, play, stop, seek };
}
