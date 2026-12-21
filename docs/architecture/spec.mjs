// Shared export geometry, tool lookup and file names, used by render.mjs, cdp.mjs and tests.
import { existsSync } from "node:fs";

/** Resolve a binary from an env override, then local candidates, then bare PATH lookup. */
export function toolPath(envName, candidates, fallback) {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv;
  return candidates.find((candidate) => existsSync(candidate)) || fallback;
}

/** README GIF width; height follows the drawing aspect ratio, rounded to even. */
export const GIF_WIDTH = 960;
export const GIF_FPS = 25 / 2; // 12.5 fps: 125 frames for a 10 s loop

/** Video frame: 4:3 at least as tall as the drawing, letterboxed vertically. Height must be even for H.264 yuv420p. */
export function frameSize(width, height) {
  const minHeight = Math.max(height, Math.ceil((width * 3) / 4 / 2) * 2);
  const frameHeight = minHeight % 2 ? minHeight + 1 : minHeight;
  return {
    width,
    height: frameHeight,
    top: Math.floor((frameHeight - height) / 2),
  };
}

export function gifSize(width, height) {
  const w = Math.min(GIF_WIDTH, width);
  const h = Math.max(2, Math.round((w * height) / width / 2) * 2);
  return { width: w, height: h };
}

export function exportNames(basename) {
  return {
    svg: `${basename}.svg`,
    png: (theme, dsf) => `${basename}-${theme}${dsf === 2 ? "@2x" : ""}.png`,
    mp4: (theme) => `${basename}-${theme}.mp4`,
    gif: (theme) => `${basename}-loop-${theme}.gif`,
  };
}
