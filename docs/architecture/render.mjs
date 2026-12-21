#!/usr/bin/env node
/* global Buffer */
// Renders docs/architecture/exports/ from drawing.mjs:
//   <basename>.svg                          static hold frame, follows prefers-color-scheme
//   <basename>-{light,dark}.png             static stills @1x and @2x
//   <basename>-{light,dark}.mp4             DURATION loop, 4:3 frame, H.264, +faststart
//   <basename>-loop-{light,dark}.gif        README loop, 960px wide, 12.5 fps, 96 colours
//
// Needs node 22+, Google Chrome (headless) and ffmpeg. No npm dependencies.
// Usage: node docs/architecture/render.mjs [--stills-only]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import * as D from "./drawing.mjs";
import { launchChrome } from "./cdp.mjs";
import { exportNames, frameSize, gifSize, GIF_FPS, toolPath } from "./spec.mjs";

const { DURATION, FPS, HEIGHT, HOLD_TIME, TOKENS, WIDTH, svgForFrame } = D;
const BASENAME = D.BASENAME || "architecture";
const NAMES = exportNames(BASENAME);
const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "exports");
const FFMPEG = toolPath("FFMPEG_PATH", ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"], "ffmpeg");
const STILLS_ONLY = process.argv.includes("--stills-only");
const FRAME = frameSize(WIDTH, HEIGHT);
const GIF = gifSize(WIDTH, HEIGHT);

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}\n${err.slice(-800)}`)),
    );
  });
}

async function capture(cdp, theme, t, { width, height, dsf, top, bg }) {
  await cdp.setMetrics({ width, height, dsf });
  const html = svgForFrame(t, { theme });
  const expression = `(() => {
    const s = document.getElementById("stage");
    document.documentElement.style.background = ${JSON.stringify(bg)};
    document.body.style.background = ${JSON.stringify(bg)};
    s.style.top = ${JSON.stringify(`${top}px`)};
    s.style.width = ${JSON.stringify(`${width}px`)};
    s.innerHTML = ${JSON.stringify(html)};
    return s.childElementCount;
  })()`;
  const count = await cdp.evaluate(expression);
  if (!count) throw new Error("stage rendered no SVG");
  return cdp.screenshot("png");
}

const sourceHash = () => {
  const hash = createHash("sha256");
  for (const file of ["isometric.mjs", "tokens.mjs", "drawing.mjs"]) {
    hash.update(readFileSync(join(HERE, file)));
  }
  return hash.digest("hex").slice(0, 16);
};

async function main() {
  if (WIDTH % 2) throw new Error(`WIDTH must be even for H.264 yuv420p (got ${WIDTH})`);
  mkdirSync(OUT, { recursive: true });
  const svgPath = join(OUT, NAMES.svg);
  // The drawing's SVG string ends with its own newline; keep exactly one at EOF.
  writeFileSync(svgPath, `${svgForFrame(HOLD_TIME).replace(/\n+$/, "")}\n`);
  console.log(`svg   ${NAMES.svg} (${WIDTH}x${HEIGHT})`);

  const cdp = await launchChrome({ width: WIDTH, height: FRAME.height });
  try {
    await cdp.evaluate(
      'document.body.style.cssText="margin:0;padding:0;overflow:hidden"; document.documentElement.style.overflow="hidden"; document.body.innerHTML = \'<div id="stage" style="position:absolute;left:0;top:0;line-height:0"></div>\'; 1',
    );
    await sleep(200);

    // Warm up fonts before the first capture.
    await capture(cdp, "light", HOLD_TIME, {
      width: WIDTH,
      height: HEIGHT,
      dsf: 1,
      top: 0,
      bg: TOKENS.light.page,
    });
    await sleep(250);

    for (const theme of ["light", "dark"]) {
      for (const dsf of [1, 2]) {
        const name = NAMES.png(theme, dsf);
        const png = await capture(cdp, theme, HOLD_TIME, {
          width: WIDTH,
          height: HEIGHT,
          dsf,
          top: 0,
          bg: TOKENS[theme].page,
        });
        writeFileSync(join(OUT, name), png);
        console.log(`png   ${name} (${WIDTH * dsf}x${HEIGHT * dsf})`);
      }
    }

    if (!STILLS_ONLY) {
      const frames = Math.round(DURATION * FPS);
      for (const theme of ["light", "dark"]) {
        const dir = mkdtempSync(join(tmpdir(), `arch-diagram-${theme}-`));
        try {
          for (let i = 0; i < frames; i++) {
            const png = await capture(cdp, theme, i / FPS, {
              width: WIDTH,
              height: FRAME.height,
              dsf: 1,
              top: FRAME.top,
              bg: TOKENS[theme].page,
            });
            writeFileSync(join(dir, `f_${String(i).padStart(4, "0")}.png`), png);
          }
          await run(FFMPEG, [
            "-y",
            "-v",
            "error",
            "-framerate",
            String(FPS),
            "-i",
            join(dir, "f_%04d.png"),
            "-c:v",
            "libx264",
            "-preset",
            "medium",
            "-crf",
            "16",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            join(OUT, NAMES.mp4(theme)),
          ]);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
        console.log(`mp4   ${NAMES.mp4(theme)} (${frames} frames, ${WIDTH}x${FRAME.height})`);
        await run(FFMPEG, [
          "-y",
          "-v",
          "error",
          "-i",
          join(OUT, NAMES.mp4(theme)),
          "-vf",
          `crop=${WIDTH}:${HEIGHT}:0:${FRAME.top},fps=${GIF_FPS},scale=${GIF.width}:${GIF.height}:flags=lanczos,split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle`,
          "-loop",
          "0",
          join(OUT, NAMES.gif(theme)),
        ]);
        console.log(`gif   ${NAMES.gif(theme)} (${GIF.width}x${GIF.height})`);
      }
    }
  } finally {
    cdp.close();
  }
  // Records which drawing source the exports belong to. The test fails when this is missing,
  // stale, or written by a --stills-only run (video: false), so old MP4/GIF files cannot pass.
  const manifest = {
    basename: BASENAME,
    width: WIDTH,
    height: HEIGHT,
    frame: FRAME,
    gif: GIF,
    sourceHash: sourceHash(),
    video: !STILLS_ONLY,
  };
  writeFileSync(join(OUT, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`manifest ${JSON.stringify(manifest)}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
