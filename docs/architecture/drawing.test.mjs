// Generic gates for an architecture drawing. Run: node --test docs/architecture/drawing.test.mjs
//
// These tests depend only on the drawing.mjs contract:
//   WIDTH, HEIGHT, DURATION, FPS, HOLD_TIME, TOKENS, SVG_TITLE, SVG_DESC, svgForFrame(t, {theme}),
//   labelSpans()
// Optional: BASENAME, TOKENS_SOURCE ("bdesign" | "project"), PAGE.
// Append project-specific invariants (seat order, hold-state content, label geometry) at the end;
// keep every generic gate below intact.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as D from "./drawing.mjs";
import { BDESIGN_TOKENS, TOKEN_ROLES, tokenGates } from "./tokens.mjs";
import { exportNames, frameSize, gifSize, GIF_FPS, toolPath } from "./spec.mjs";

const {
  DURATION,
  FPS,
  HEIGHT,
  HOLD_TIME,
  SVG_DESC,
  SVG_TITLE,
  TOKENS,
  WIDTH,
  svgForFrame,
} = D;
const BASENAME = D.BASENAME || "architecture";
const NAMES = exportNames(BASENAME);
const TOKEN_SOURCE = D.TOKENS_SOURCE || "bdesign";
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..", "..");
const EXPORTS = join(HERE, "exports");
const FFMPEG = toolPath("FFMPEG_PATH", ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"], "ffmpeg");
const FFPROBE = toolPath("FFPROBE_PATH", ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"], "ffprobe");
const FRAME = frameSize(WIDTH, HEIGHT);
const GIF = gifSize(WIDTH, HEIGHT);
const count = (s, re) => (s.match(re) || []).length;
const xml = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const frames = Math.round(DURATION * FPS);
const gifFrames = Math.round(DURATION * GIF_FPS);
// render.mjs writes this hash into exports/manifest.json so stale or stills-only exports fail.
const sourceHash = () => {
  const hash = createHash("sha256");
  for (const file of ["isometric.mjs", "tokens.mjs", "drawing.mjs"]) {
    hash.update(readFileSync(join(HERE, file)));
  }
  return hash.digest("hex").slice(0, 16);
};

test("drawing.mjs exports the contract", () => {
  for (const [name, value] of Object.entries({ WIDTH, HEIGHT, DURATION, FPS, HOLD_TIME })) {
    assert.ok(Number.isFinite(value) && value > 0, `${name} is a positive number`);
  }
  assert.ok(HOLD_TIME < DURATION, "HOLD_TIME sits inside the loop");
  assert.ok(Number.isInteger(frames), "DURATION * FPS is an integer frame count");
  assert.equal(WIDTH % 2, 0, "WIDTH must be even for H.264 yuv420p");
  assert.equal(typeof SVG_TITLE, "string");
  assert.equal(typeof SVG_DESC, "string");
  assert.ok(SVG_TITLE.length > 0 && SVG_DESC.length > 0);
  for (const theme of ["light", "dark"]) {
    assert.ok(TOKENS[theme], `TOKENS.${theme}`);
    for (const role of TOKEN_ROLES) assert.equal(typeof TOKENS[theme][role], "string", `${theme}.${role}`);
  }
  assert.equal(typeof svgForFrame, "function");
  assert.equal(typeof D.labelSpans, "function", "export labelSpans() (return [] for a label-free drawing)");
  assert.ok(TOKEN_SOURCE === "bdesign" || TOKEN_SOURCE === "project", `TOKENS_SOURCE must be "bdesign" or "project" (got ${TOKEN_SOURCE})`);
  // pure + interleaved calls: repeated arguments give identical bytes and do not leak state
  const first = svgForFrame(HOLD_TIME);
  const other = svgForFrame(1.25, { theme: "dark" });
  assert.equal(first, svgForFrame(HOLD_TIME), "svgForFrame(hold) is pure");
  assert.equal(other, svgForFrame(1.25, { theme: "dark" }), "svgForFrame(t, {theme}) is pure");
  assert.equal(first, svgForFrame(HOLD_TIME), "interleaved calls do not leak state");
});

test("every frame is well-formed, accessible and keeps one stroke width", () => {
  for (let i = 0; i <= frames; i++) {
    const t = i / FPS;
    const svg = svgForFrame(t);
    assert.doesNotMatch(svg, /NaN|undefined|Infinity/, `t=${t}`);
    assert.equal(count(svg, /stroke-width:/g), 1, `one stroke width declaration at t=${t}`);
    assert.match(svg, /stroke-width: 1\.5;/);
    assert.match(svg, new RegExp(`viewBox="0 0 ${WIDTH} ${HEIGHT}"`));
    assert.match(svg, new RegExp(`width="${WIDTH}" height="${HEIGHT}"`));
    assert.match(svg, /^<svg[^>]*role="img"[^>]*aria-labelledby="arch-title arch-desc"/);
    assert.ok(svg.includes(`<title id="arch-title">${xml(SVG_TITLE)}</title>`));
    assert.ok(svg.includes(`<desc id="arch-desc">${xml(SVG_DESC)}</desc>`));
    assert.match(svg, /\.iso \{ [^}]*color-scheme: light dark/);
    // every rule in the SVG stylesheet is scoped under .iso so it cannot leak into a host page
    const style = svg.slice(svg.indexOf("<style>") + 7, svg.indexOf("</style>"));
    for (const selector of style.match(/^ {2}[^{@\n][^{]*\{/gm) || []) {
      assert.match(selector, /^ {2}\.iso[ .[{:]/m, `scoped selector: ${selector.trim()}`);
    }
    const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, "ids are unique");
    for (const ref of [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1])) {
      assert.ok(ids.includes(ref), `url(#${ref}) resolves at t=${t}`);
    }
  }
  assert.match(svgForFrame(HOLD_TIME, { theme: "dark" }), /^<svg[^>]*data-theme="dark"/);
  assert.match(svgForFrame(HOLD_TIME, { theme: "light" }), /^<svg[^>]*data-theme="light"/);
  assert.doesNotMatch(svgForFrame(HOLD_TIME), /^<svg[^>]*data-theme=/);
});

test("loop seam: first, wrap and last frames are identical", () => {
  const first = svgForFrame(0);
  assert.equal(first, svgForFrame(DURATION));
  assert.equal(first, svgForFrame((frames - 1) / FPS));
});

test("idle frame carries no accent; hold frame differs and shows the final state", () => {
  const idle = svgForFrame(0);
  const idleBody = idle.slice(idle.indexOf("</style>"));
  assert.equal(count(idle, /class="accent-fill"/g), 0, "idle has no accent-fill");
  assert.equal(count(idle, /class="accent-soft"/g), 0, "idle has no accent-soft");
  assert.doesNotMatch(idleBody, /(fill|stroke)\s*[:=]\s*["']?var\(--iso-accent\)/);
  for (const m of idleBody.matchAll(/var\(--iso-accent\)\s+([0-9.]+)%/g)) {
    assert.equal(Number(m[1]), 0, "idle accent mix is 0%");
  }
  const hold = svgForFrame(HOLD_TIME);
  assert.notEqual(hold, idle, "hold frame differs from idle");
  const holdBody = hold.slice(hold.indexOf("</style>"));
  assert.match(
    holdBody,
    /class="accent-(fill|soft)"|var\(--iso-accent\)\s+[1-9]/,
    "hold frame carries accent on data-driven parts",
  );
});

test("labels fit the frame, never overlap, and no leader crosses another label", () => {
  const spans = D.labelSpans();
  assert.ok(Array.isArray(spans), "labelSpans() returns an array");
  for (const s of spans) {
    assert.ok(s.left >= 12 && s.right <= WIDTH - 12, `${s.name} inside frame`);
    assert.ok(s.right > s.left, `${s.name} span has width`);
    assert.ok(Number.isFinite(s.ax), `${s.name} has an anchor x`);
  }
  const tierRank = { A: 1, B: 2, C: 3 };
  const rank = (tier) => tierRank[tier] || 1;
  const tiers = [...new Set(spans.map((s) => s.tier || "A"))];
  for (const tier of tiers) {
    const row = spans.filter((s) => (s.tier || "A") === tier).sort((a, b) => a.ax - b.ax);
    for (let i = 1; i < row.length; i++) {
      assert.ok(row[i].left >= row[i - 1].right + 6, `${row[i - 1].name} | ${row[i].name}`);
    }
  }
  // A tier-A leader stops above row A; a tier-B leader passes through rows B and A.
  for (const leader of spans) {
    const own = rank(leader.tier || "A");
    for (const other of spans) {
      if (other === leader || rank(other.tier || "A") > own) continue;
      assert.ok(
        leader.ax <= other.left - 4 || leader.ax >= other.right + 4,
        `${leader.name} leader (x=${leader.ax.toFixed(1)}) crosses ${other.name} text [${other.left.toFixed(0)}, ${other.right.toFixed(0)}]`,
      );
    }
  }
});

test("role colours meet their contrast floors and shade top-lightest in both themes", () => {
  assert.deepEqual(tokenGates(TOKENS), []);
  assert.ok(TOKEN_SOURCE === "bdesign" || TOKEN_SOURCE === "project", `TOKENS_SOURCE must be "bdesign" or "project" (got ${TOKEN_SOURCE})`);
  if (TOKEN_SOURCE === "bdesign") {
    assert.deepEqual(TOKENS, BDESIGN_TOKENS, "default path must keep the bdesign tokens");
  } else {
    const designPath = join(REPO, "DESIGN.md");
    if (existsSync(designPath)) {
      // Only the fenced YAML token blocks count as the source of truth (prose may quote hexes too).
      const design = readFileSync(designPath, "utf8");
      const yaml = (design.match(/```yaml[\s\S]*?```/g) || []).join("\n");
      for (const theme of ["light", "dark"]) {
        for (const key of ["page", "surface", "ink", "accent", "name", "file"]) {
          assert.ok(yaml.includes(TOKENS[theme][key]), `${theme}.${key} = ${TOKENS[theme][key]} is in DESIGN.md`);
        }
      }
    }
  }
});

test("index.html is self-contained, theme-aware, motion-aware and fresh", () => {
  const html = readFileSync(join(HERE, "index.html"), "utf8");
  assert.match(html, /<meta name="color-scheme" content="light dark"/);
  assert.match(html, /prefers-reduced-motion: reduce/);
  assert.match(html, /data-theme-choice="auto"/);
  assert.match(html, /data-theme-choice="light"/);
  assert.match(html, /data-theme-choice="dark"/);
  assert.match(html, /id="play" hidden/);
  assert.ok(html.includes(SVG_DESC), "the drawing's description is in the page");
  assert.match(html, /function svgForFrame\(/);
  assert.doesNotMatch(html, /import\s.*from\s+["']\.\//, "no external module imports");
  const withoutXmlns = html.replaceAll('xmlns="http://www.w3.org/2000/svg"', "");
  assert.doesNotMatch(withoutXmlns, /https?:\/\//, "no network references");
  // the page's token snapshot comes from TOKENS
  const root = html.slice(html.indexOf(":root {"), html.indexOf("}", html.indexOf(":root {")));
  assert.match(root, /color-scheme: light dark/);
  for (const theme of ["light", "dark"]) {
    for (const role of ["page", "surface", "ink", "accent", "name", "edge"]) {
      assert.ok(
        root.toLowerCase().includes(TOKENS[theme][role].toLowerCase()),
        `:root snapshot includes ${theme}.${role} (${TOKENS[theme][role]})`,
      );
    }
  }
  assert.ok(statSync(join(HERE, "index.html")).size > 10000, "bundle is inlined");
  try {
    execFileSync(process.execPath, [join(HERE, "build-page.mjs"), "--check"], { stdio: "pipe" });
  } catch (error) {
    assert.fail(`index.html is stale — run node docs/architecture/build-page.mjs\n${error.stderr}`);
  }
});

test("exports: PNG stills, standalone SVG, MP4 loops and GIF loops match the spec", () => {
  const dims = (file) => {
    const b = readFileSync(join(EXPORTS, file));
    assert.equal(b.subarray(1, 4).toString(), "PNG");
    return [b.readUInt32BE(16), b.readUInt32BE(20)];
  };
  assert.deepEqual(dims(NAMES.png("light", 1)), [WIDTH, HEIGHT]);
  assert.deepEqual(dims(NAMES.png("dark", 1)), [WIDTH, HEIGHT]);
  assert.deepEqual(dims(NAMES.png("light", 2)), [WIDTH * 2, HEIGHT * 2]);
  assert.deepEqual(dims(NAMES.png("dark", 2)), [WIDTH * 2, HEIGHT * 2]);
  const gifDims = (file) => {
    const b = readFileSync(join(EXPORTS, file));
    assert.equal(b.subarray(0, 6).toString(), "GIF89a");
    return [b.readUInt16LE(6), b.readUInt16LE(8)];
  };
  assert.deepEqual(gifDims(NAMES.gif("light")), [GIF.width, GIF.height]);
  assert.deepEqual(gifDims(NAMES.gif("dark")), [GIF.width, GIF.height]);
  const svg = readFileSync(join(EXPORTS, NAMES.svg), "utf8");
  assert.match(svg, /class="iso"/);
  assert.match(svg, /^<svg[^>]*role="img"/);
  assert.ok(svg.includes(xml(SVG_DESC)));
  assert.doesNotMatch(svg, /^<svg[^>]*data-theme=/, "standalone svg follows the system scheme");
  assert.equal(svg.trim(), svgForFrame(HOLD_TIME).trim(), "exported svg is the hold frame");

  const manifest = JSON.parse(readFileSync(join(EXPORTS, "manifest.json"), "utf8"));
  assert.equal(manifest.sourceHash, sourceHash(), "exports match the current drawing source — rerun render.mjs");
  assert.equal(manifest.video, true, "full video exports are required — run render.mjs without --stills-only");
  assert.equal(manifest.basename, BASENAME);

  for (const theme of ["light", "dark"]) {
    const mp4 = join(EXPORTS, NAMES.mp4(theme));
    assert.ok(existsSync(mp4), `missing ${NAMES.mp4(theme)}`);
    const probe = JSON.parse(
      execFileSync(FFPROBE, [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-count_frames",
        "-show_entries",
        "stream=codec_name,width,height,pix_fmt,r_frame_rate,nb_read_frames:format=duration",
        "-of",
        "json",
        mp4,
      ]).toString(),
    );
    const s = probe.streams[0];
    assert.equal(s.codec_name, "h264");
    assert.equal(s.width, WIDTH);
    assert.equal(s.height, FRAME.height);
    assert.equal(s.pix_fmt, "yuv420p");
    assert.equal(s.r_frame_rate, `${FPS}/1`);
    assert.equal(Number(s.nb_read_frames), frames);
    assert.ok(Math.abs(Number(probe.format.duration) - DURATION) <= 0.02);
    const mp4Bytes = readFileSync(mp4);
    const moov = mp4Bytes.indexOf("moov");
    const mdat = mp4Bytes.indexOf("mdat");
    assert.ok(moov > 0 && mdat > 0 && moov < mdat, `${theme} mp4 is faststart (moov before mdat)`);
    // first and last frames are the same idle drawing (loop), and the middle differs
    const gray = (n) =>
      execFileSync(FFMPEG, [
        "-v",
        "error",
        "-i",
        mp4,
        "-vf",
        `select=eq(n\\,${n}),scale=180:135`,
        "-fps_mode",
        "passthrough",
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "gray",
        "-",
      ]);
    const mad = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
    const f0 = gray(0);
    const fMid = gray(Math.min(frames - 1, Math.round(DURATION * 0.3 * FPS)));
    const fHold = gray(Math.min(frames - 1, Math.round(HOLD_TIME * FPS)));
    const fLast = gray(frames - 1);
    assert.ok(mad(f0, fLast) <= 0.6, `${theme} loop seam`);
    assert.ok(mad(f0, fMid) > 0.15, `${theme} animates before the hold`);
    assert.ok(mad(f0, fHold) > 0.15, `${theme} hold state differs from idle`);
    const gifPath = join(EXPORTS, NAMES.gif(theme));
    const gifProbe = JSON.parse(
      execFileSync(FFPROBE, [
        "-v",
        "error",
        "-count_frames",
        "-show_entries",
        "stream=width,height,nb_read_frames:format=duration",
        "-of",
        "json",
        gifPath,
      ]).toString(),
    );
    assert.equal(Number(gifProbe.streams[0].width), GIF.width);
    assert.equal(Number(gifProbe.streams[0].height), GIF.height);
    assert.equal(Number(gifProbe.streams[0].nb_read_frames), gifFrames);
    assert.ok(Math.abs(Number(gifProbe.format.duration) - DURATION) <= 0.02);
    const gifBytes = readFileSync(gifPath);
    const netscape = gifBytes.indexOf(Buffer.from("NETSCAPE2.0"));
    assert.ok(netscape > 0, `${theme} gif has a loop extension`);
    assert.equal(gifBytes[netscape + 11], 3);
    assert.equal(gifBytes[netscape + 12], 1);
    assert.equal(gifBytes[netscape + 13], 0, `${theme} gif loops forever`);
    assert.equal(gifBytes[netscape + 14], 0);
    assert.ok(gifBytes[10] & 0x80, `${theme} gif has a global colour table`);
    const holdGifFrame = Math.min(gifFrames - 1, Math.round(HOLD_TIME * GIF_FPS));
    const rawGif = execFileSync(
      FFMPEG,
      [
        "-v",
        "error",
        "-i",
        gifPath,
        "-vf",
        `select=eq(n\\,${holdGifFrame})`,
        "-fps_mode",
        "passthrough",
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const gifColors = new Set();
    for (let i = 0; i + 2 < rawGif.length; i += 3) {
      gifColors.add((rawGif[i] << 16) | (rawGif[i + 1] << 8) | rawGif[i + 2]);
    }
    assert.ok(gifColors.size <= 96, `${theme} gif hold frame uses ≤96 colours (got ${gifColors.size})`);
  }
});

// ---------------------------------------------------------------------------------------------
// Project invariants — dual-track-player. These pin the scene to the loop it draws: the pipeline
// order, the hold / idle states, reverse reset, the measured labels and the bdesign default.
// ---------------------------------------------------------------------------------------------
const PROJECT_PARTS = {
  demo: "demo UI",
  react: "react bindings",
  core: "core · createPlayer",
  rules: "planFollowerSync",
  group: "MediaGroup",
  audio: "audio · master",
  video: "video · follower",
  bench: "testing & boundary",
};
const PROJECT_ORDER = ["demo", "react", "core", "rules", "group", "audio", "video", "bench"];
const PROJECT_VALUES = [
  "controls · debug · events",
  "Provider · hooks · MediaSlot",
  "PlayerMachine · derive · snapshot",
  "pure · 0.05s / 0.15s · settling",
  "transport · readings · apply",
  "complete audio · clock",
  "muted · loop · visual",
  "FakeMediaAdapter · 13 PBT",
];

test("project: defaults stay fixed (bdesign tokens, basename, 1440 / 10 s / 30 fps, part order)", () => {
  assert.equal(D.TOKENS_SOURCE, "bdesign");
  assert.equal(D.BASENAME, "dual-track-player-architecture");
  assert.equal(D.WIDTH, 1440);
  assert.equal(D.DURATION, 10);
  assert.equal(D.FPS, 30);
  assert.ok(D.HOLD_TIME >= D.T.holdStart && D.HOLD_TIME <= D.T.holdEnd, "HOLD_TIME inside the hold stretch");
  assert.deepEqual(D.PART_IDS, PROJECT_ORDER, "parts run in pipeline / reading order");
  assert.equal(D.labelSpans().length, PROJECT_ORDER.length, "one label per part");
  assert.deepEqual(
    D.labelSpans().map((s) => s.name),
    PROJECT_ORDER.map((id) => PROJECT_PARTS[id]),
    "label names match the parts",
  );
});

test("project: hold frame carries every label, light, check cell and parked pip", () => {
  const hold = D.svgForFrame(D.HOLD_TIME);
  for (const id of PROJECT_ORDER) {
    assert.ok(hold.includes(`>${xml(PROJECT_PARTS[id])}</text>`), `hold label ${PROJECT_PARTS[id]}`);
    assert.deepEqual(D.partStateAt(id, D.HOLD_TIME), { sunk: 0, on: 1 }, `${id} raised and lit in the hold`);
  }
  for (const value of PROJECT_VALUES) assert.ok(hold.includes(`>${xml(value)}</text>`), `hold value ${value}`);
  // Accent budget in the hold: 8 station lights (full), 4 verification cells (soft fill + accent
  // stroke), the UI progress bar, the video playhead, and 3 parked pips on the bus.
  const tints = (pct, role) =>
    count(
      hold,
      new RegExp(`fill:color-mix\\(in oklab, var\\(--iso-accent\\) ${pct}%, var\\(--iso-${role}\\)\\)`, "g"),
    );
  assert.equal(tints("100.0", "etch"), 8, "eight station lights");
  assert.equal(tints("45.0", "top"), 4, "four check cells");
  assert.equal(tints("70.0", "etch"), 1, "UI progress bar");
  assert.equal(tints("75.0", "etch"), 1, "video playhead");
  assert.equal(count(hold, /class="accent-fill"/g), 3, "three parked pips");
  for (const id of PROJECT_ORDER) assert.ok(hold.includes(`clip-path="url(#rise-${id})"`), `clip for ${id}`);
});

test("project: idle frame is the bare board — flush parts, zero accent, no pips", () => {
  const idle = D.svgForFrame(0);
  const body = idle.slice(idle.indexOf("</style>"));
  assert.equal(count(idle, /class="accent-fill"/g), 0, "no pips at idle");
  assert.equal(count(body, /var\(--iso-accent\)/g), 0, "idle emits no accent mix at all");
  for (const id of PROJECT_ORDER) {
    assert.deepEqual(D.partStateAt(id, 0), { sunk: 1, on: 0 }, `${id} flush at t=0`);
    assert.deepEqual(D.partStateAt(id, D.DURATION), { sunk: 1, on: 0 }, `${id} flush at t=DURATION`);
  }
});

test("project: parts rise in reading order, release lights on seating, and reset in reverse", () => {
  const timing = PROJECT_ORDER.map((id) => D.partTiming(id));
  for (let i = 1; i < timing.length; i += 1) {
    assert.ok(timing[i].riseStart > timing[i - 1].riseStart, `${PROJECT_ORDER[i]} rises after ${PROJECT_ORDER[i - 1]}`);
    assert.ok(timing[i].seat > timing[i - 1].seat, `${PROJECT_ORDER[i]} seats after ${PROJECT_ORDER[i - 1]}`);
    assert.ok(timing[i].sinkStart < timing[i - 1].sinkStart, `${PROJECT_ORDER[i]} sinks before ${PROJECT_ORDER[i - 1]}`);
    assert.ok(timing[i].clearStart < timing[i - 1].clearStart, `${PROJECT_ORDER[i]} clears before ${PROJECT_ORDER[i - 1]}`);
  }
  for (const id of PROJECT_ORDER) {
    const t = D.partTiming(id);
    assert.equal(D.partStateAt(id, t.riseStart).on, 0, `${id} light off when it starts to rise`);
    assert.equal(D.partStateAt(id, t.seat).on, 0, `${id} light starts on when it seats, not before`);
    assert.equal(D.partStateAt(id, t.seat + D.T.toneFade).on, 1, `${id} light fully on one fade after seating`);
    assert.equal(D.partStateAt(id, t.sinkStart + D.T.riseDur).sunk, 1, `${id} flush one rise after sinking starts`);
  }
  // Rising order: when a part seats, every later part is still mostly in its slot.
  for (let i = 0; i < PROJECT_ORDER.length; i += 1) {
    const seat = D.partTiming(PROJECT_ORDER[i]).seat;
    assert.equal(D.partStateAt(PROJECT_ORDER[i], seat).sunk, 0, `${PROJECT_ORDER[i]} raised at its seat`);
    for (let j = i + 1; j < PROJECT_ORDER.length; j += 1) {
      assert.ok(D.partStateAt(PROJECT_ORDER[j], seat).sunk > 0.5, `${PROJECT_ORDER[j]} still rising at ${PROJECT_ORDER[i]} seat`);
    }
  }
});

test("project: timeline phases cover idle, work, hold, reset and idle again", () => {
  const { rise0, holdStart, holdEnd, reset, resetEnd } = D.T;
  assert.equal(D.phaseAt(0), "idle");
  assert.equal(D.phaseAt(rise0 - 0.01), "idle");
  assert.equal(D.phaseAt(rise0), "work");
  assert.equal(D.phaseAt(holdStart - 0.01), "work");
  assert.equal(D.phaseAt(holdStart), "hold");
  assert.equal(D.phaseAt(D.HOLD_TIME), "hold");
  assert.equal(D.phaseAt(holdEnd - 0.01), "hold");
  assert.equal(D.phaseAt(reset), "reset");
  assert.equal(D.phaseAt(resetEnd - 0.01), "reset");
  assert.equal(D.phaseAt(resetEnd), "idle");
  assert.equal(D.phaseAt(D.DURATION), "idle");
  for (const id of PROJECT_ORDER) {
    assert.deepEqual(D.partStateAt(id, holdStart), { sunk: 0, on: 1 }, `${id} settled by hold start`);
    assert.deepEqual(D.partStateAt(id, resetEnd), { sunk: 1, on: 0 }, `${id} reset by reset end`);
  }
});

test("project: label anchors sit on their parts' top faces and every label fits the frame", () => {
  const boxes = D.partBoxes();
  const anchors = D.labelAnchors();
  const spans = D.labelSpans();
  for (let i = 0; i < PROJECT_ORDER.length; i += 1) {
    const id = PROJECT_ORDER[i];
    const box = boxes[id];
    const name = PROJECT_PARTS[id];
    const anchor = anchors.find((a) => a.name === name);
    assert.ok(anchor, `anchor for ${name}`);
    const [x, y, z] = anchor.at;
    assert.ok(x > box.x && x < box.x + box.w, `${name} anchor x inside the top face`);
    assert.ok(y > box.y && y < box.y + box.d, `${name} anchor y inside the top face`);
    assert.equal(z, box.z + box.h, `${name} anchor sits at the raised top height`);
    assert.ok(spans[i].left >= 12 && spans[i].right <= D.WIDTH - 12, `${name} label inside the frame`);
    assert.ok(spans[i].right > spans[i].left, `${name} label has width`);
    assert.ok(spans[i].tier === "A" || spans[i].tier === "B", `${name} uses the two reserved label rows`);
  }
  // Labels read left to right in seat order.
  const ordered = [...spans].sort((a, b) => a.ax - b.ax).map((s) => s.name);
  assert.deepEqual(ordered, PROJECT_ORDER.map((id) => PROJECT_PARTS[id]), "labels follow the pipeline left to right");
});

test("project: title and description name every part of the loop", () => {
  assert.match(D.SVG_TITLE, /dual-track-player/);
  for (const keyword of [
    "demo UI",
    "React bindings",
    "createPlayer",
    "PlayerMachine",
    "MediaGroup",
    "planFollowerSync",
    "audio master clock",
    "video follower",
    "testing bench",
    "FakeMediaAdapter",
    "boundary guard",
  ]) {
    assert.ok(D.SVG_DESC.includes(keyword), `SVG_DESC names ${keyword}`);
  }
});
