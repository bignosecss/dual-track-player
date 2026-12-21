// dual-track-player — living architecture drawing.
//
// One mounted isometric scene along the x axis: demo UI -> react bindings -> core (createPlayer /
// PlayerMachine) -> MediaGroup with the pure planFollowerSync rule -> the audio master clock and
// its muted looping video follower, with a testing bench that verifies the loop. Parts rise out of
// the board in reading order, a command / seek / return pulse runs along the bus in front, and the
// loop resets in reverse order. Geometry comes from isometric.mjs; colour from the bdesign tokens.
import { createIso, depthSort, fit } from "./isometric.mjs";
import { BDESIGN_TOKENS } from "./tokens.mjs";

export const WIDTH = 1440;
export const PADDING = 44;
export const LABEL_ROW = 96;
// Breathing room above the top label row so the labels do not sit on the frame
// edge; the board's bottom pad stays PADDING, balancing top and bottom margins.
const TOP_GAP = 24;
export const DURATION = 10;
export const FPS = 30;
export const HOLD_TIME = 5.7; // quiet stretch where every part is at its final state
export const BASENAME = "dual-track-player-architecture";

// Default palette = bdesign. The repo has no DESIGN.md of its own, so the default path applies.
export const TOKENS_SOURCE = "bdesign";
export const TOKENS = BDESIGN_TOKENS;

export const PAGE = {
  eyebrow: "dual-track-player · architecture",
  title: "双轨播放的活架构图",
  lede: "完整音频是唯一的主时钟，静音循环视频是它的从轨：UI 只 dispatch 命令、只读快照；core 是唯一写者；MediaGroup 读元素、问纯函数 planFollowerSync 该不该落位；测试台用 13 条 PBT 不变量与边界守卫守住整条回路。",
  caption: "demo UI → react bindings → core · createPlayer → MediaGroup ／ planFollowerSync → audio · master ＋ video · follower → testing & boundary",
  legend: "accent = 数据与状态：命令 / 事件 pips、就位灯、验收格",
  storageKey: "dual-track-player-architecture-theme",
};

export const SVG_TITLE = "dual-track-player — 活架构图";
export const SVG_DESC =
  "Isometric architecture diagram of dual-track-player: the demo UI dispatches commands through the React bindings to core (createPlayer / PlayerMachine), which drives MediaGroup and the pure planFollowerSync rule that keeps the muted looping video follower in step with the audio master clock, while the testing bench with FakeMediaAdapter, 13 PBT invariants and the boundary guard verifies the loop.";

/* ---------------------------------------------------------------------------------------------
 * Geometry. x runs to the lower right, y to the lower left, z up. Every station rises out of
 * the board (z = BASE_Z); the bus runs in the front corridor (y > every front face) where no
 * solid can occlude it.
 * ------------------------------------------------------------------------------------------- */
const BASE_Z = 5;
const BOARD = { x: -14, y: -14, z: 0, w: 512, d: 122, h: BASE_Z, r: 4 };

// Order = reading order (left to right on screen) = seat order. Reset runs in reverse.
const PARTS = [
  { id: "demo", label: "demo UI", box: { x: 0, y: 10, z: BASE_Z, w: 52, d: 48, h: 34, r: 3 } },
  { id: "react", label: "react bindings", box: { x: 68, y: 12, z: BASE_Z, w: 48, d: 44, h: 18, r: 2 } },
  { id: "core", label: "core · createPlayer", box: { x: 134, y: 6, z: BASE_Z, w: 62, d: 56, h: 54, r: 3 } },
  { id: "rules", label: "planFollowerSync", box: { x: 204, y: 64, z: BASE_Z, w: 48, d: 22, h: 11, r: 2 } },
  { id: "group", label: "MediaGroup", box: { x: 214, y: 6, z: BASE_Z, w: 50, d: 48, h: 30, r: 2 } },
  { id: "audio", label: "audio · master", box: { x: 290, y: 8, z: BASE_Z, w: 28, d: 32, h: 42, r: 2 } },
  { id: "video", label: "video · follower", box: { x: 342, y: 8, z: BASE_Z, w: 36, d: 32, h: 26, r: 2 } },
  { id: "bench", label: "testing & boundary", box: { x: 398, y: 10, z: BASE_Z, w: 90, d: 42, h: 13, r: 2 } },
];
export const PART_IDS = PARTS.map((part) => part.id);

const frame = fit([BOARD, ...PARTS.map((part) => part.box)], { width: WIDTH, pad: PADDING });
export const HEIGHT = frame.height + LABEL_ROW + TOP_GAP;
const k = createIso({ scale: frame.scale, origin: [frame.origin[0], frame.origin[1] + LABEL_ROW + TOP_GAP] });

/* ---------------------------------------------------------------------------------------------
 * Timing (seconds inside the 10 s loop): idle 0–0.5, work 0.5–5.4, hold 5.4–7.7,
 * reset 7.7–8.5 (reverse order: lights clear, then parts sink), idle hold 8.5–10.0 identical
 * to frame 0.
 * ------------------------------------------------------------------------------------------- */
export const T = {
  idleEnd: 0.5,
  rise0: 0.5,
  stagger: 0.3,
  riseDur: 0.4,
  toneFade: 0.3,
  holdStart: 5.4,
  holdEnd: 7.7,
  reset: 7.7,
  sinkDelay: 0.15,
  sinkStagger: 0.03,
  clearStagger: 0.03,
  resetEnd: 8.5,
  cmd: [2.2, 3.7],
  sync: [3.0, 4.1],
  back: [2.7, 5.3],
  checks: 4.2,
  checkStagger: 0.2,
};

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smooth = (x) => {
  const v = clamp01(x);
  return v * v * (3 - 2 * v);
};
const ramp = (t, t0, dur) => smooth((t - t0) / dur);
// On during [t0, t1): fades in over fadeIn, fades out over fadeOut from t1.
const win = (t, t0, t1, fadeIn, fadeOut) => ramp(t, t0, fadeIn) * (1 - ramp(t, t1, fadeOut));
const mix = (a, pct, b) => `color-mix(in oklab, ${a} ${pct.toFixed(1)}%, ${b})`;
const xml = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function phaseAt(t) {
  if (t < T.idleEnd) return "idle";
  if (t < T.holdStart) return "work";
  if (t < T.holdEnd) return "hold";
  if (t < T.resetEnd) return "reset";
  return "idle";
}

const ORDER = new Map(PARTS.map((part, index) => [part.id, index]));
export function partTiming(id) {
  const order = ORDER.get(id);
  if (order === undefined) throw new Error(`unknown part: ${id}`);
  const reverse = PARTS.length - 1 - order;
  const riseStart = T.rise0 + order * T.stagger;
  return {
    id,
    order,
    riseStart,
    seat: riseStart + T.riseDur,
    sinkStart: T.reset + T.sinkDelay + reverse * T.sinkStagger,
    clearStart: T.reset + reverse * T.clearStagger,
  };
}
export function partStateAt(id, t) {
  const timing = partTiming(id);
  return {
    sunk: clamp01(1 - ramp(t, timing.riseStart, T.riseDur) + ramp(t, timing.sinkStart, T.riseDur)),
    on: win(t, timing.seat, timing.clearStart, T.toneFade, T.toneFade),
  };
}

/* ---------------------------------------------------------------------------------------------
 * Painting helpers.
 * ------------------------------------------------------------------------------------------- */
const P = (cls, d, extra = "") => `<path class="${cls}" d="${d}"${extra}/>`;
const solid = (f, extra = "") =>
  P("left", f.left) + P("right", f.right) + P("edges", f.edges) + P("top", f.top) + extra;
const topQuad = (x, y, w, d, z) => k.quad(x, y, w, d, z);
const fillEtch = (q) => P("etch-fill", q);
const outlineEtch = (q) => P("etch", q);
const line = (x1, y1, z1, x2, y2, z2, cls = "etch") =>
  P(cls, k.seg(k.iso(x1, y1, z1), k.iso(x2, y2, z2)));
const onLeft = (y, x0, x1, z0, z1) =>
  k.face([
    [x0, y, z1],
    [x1, y, z1],
    [x1, y, z0],
    [x0, y, z0],
  ]);
const onTop = (z, x0, y0, x1, y1) =>
  k.face([
    [x0, y0, z],
    [x1, y0, z],
    [x1, y1, z],
    [x0, y1, z],
  ]);
const lightOn = (y, x0, x1, z0, z1, on) =>
  P("light", onLeft(y, x0, x1, z0, z1), ` style="fill:${mix("var(--iso-accent)", on * 100, "var(--iso-etch)")}"`);

/* ---------------------------------------------------------------------------------------------
 * Board and parts: every station rises out of the board (rising() clip silhouette) and sinks
 * back flush on reset. Face details follow the same world coordinates as their box.
 * ------------------------------------------------------------------------------------------- */
function boardSvg() {
  const face = k.slab(BOARD);
  const screws = [
    [BOARD.x + 10, BOARD.y + 10],
    [BOARD.x + BOARD.w - 10, BOARD.y + 10],
  ]
    .map(([x, y]) => outlineEtch(k.ring("z", [x, y, BASE_Z], 1.6, 12)))
    .join("");
  const detail =
    outlineEtch(k.outline(BOARD.x + 5, BOARD.y + 5, BOARD.w - 10, BOARD.d - 10, BOARD.r, BASE_Z)) + screws;
  return solid(face, detail);
}

function demoDetails(b, on) {
  const f = b.y + b.d;
  let d = "";
  // Screen inset with a play glyph, two event lines and a tinted progress bar.
  d += outlineEtch(onLeft(f, 6, 42, 19, 34));
  d += outlineEtch(k.face([[10, f, 30.5], [10, f, 22.5], [16, f, 26.5]]));
  d += line(20, f, 29.5, 38, f, 29.5) + line(20, f, 26.5, 31, f, 26.5);
  d += line(10, f, 22, 40, f, 22);
  d += P(
    "light",
    onLeft(f, 10, 10 + 28 * on, 21.2, 22.8),
    ` style="fill:${mix("var(--iso-accent)", on * 70, "var(--iso-etch)")}"`,
  );
  // Three control keys below the screen.
  for (const x0 of [8, 20, 32]) d += outlineEtch(onLeft(f, x0, x0 + 8, 9, 15));
  d += lightOn(f, 45, 49.5, 29, 33.5, on);
  // Right face: four vent slots.
  for (const y of [16, 22, 28, 34]) d += line(b.x + b.w, y, 12, b.x + b.w, y, 24);
  return d;
}

function reactDetails(b, on) {
  const f = b.y + b.d;
  const zt = b.z + b.h;
  let d = "";
  // Top: four chips (Provider · hooks · MediaSlot · events).
  for (let i = 0; i < 4; i += 1) d += fillEtch(onTop(zt, 72 + i * 10.8, 16, 80 + i * 10.8, 28));
  // Left face: MediaSlot outline with one pin line, plus the light.
  d += outlineEtch(onLeft(f, 72, 98, 9, 19));
  d += line(77, f, 14, 93, f, 14);
  d += lightOn(f, 104, 108.5, 14, 18.5, on);
  return d;
}

function coreDetails(b, on) {
  const f = b.y + b.d;
  const zt = b.z + b.h;
  let d = "";
  // State diagram: three nodes joined by arrows.
  for (const x0 of [142, 158, 174]) d += outlineEtch(onLeft(f, x0, x0 + 8, 40, 48));
  d += line(150, f, 44, 155, f, 44) + line(154, f, 46, 156.5, f, 44) + line(154, f, 42, 156.5, f, 44);
  d += line(166, f, 44, 171, f, 44) + line(170, f, 46, 172.5, f, 44) + line(170, f, 42, 172.5, f, 44);
  // Derived values: five bars.
  const bars = [
    [142, 6],
    [149, 10],
    [156, 8],
    [163, 13],
    [170, 5],
  ];
  for (const [x0, h] of bars) d += fillEtch(onLeft(f, x0, x0 + 5, 24, 24 + h));
  // Lower vent lines.
  d += line(142, f, 13, 176, f, 13) + line(142, f, 17, 176, f, 17) + line(142, f, 21, 176, f, 21);
  d += lightOn(f, 185, 189.5, 49, 53.5, on);
  // Top: 3 x 2 state chips at the back.
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 2; j += 1) d += fillEtch(onTop(zt, 164 + i * 10, 10 + j * 10, 172 + i * 10, 18 + j * 10));
  }
  // Right face: four upright vent slots.
  for (const y of [16, 24, 32, 40]) d += line(b.x + b.w, y, 12, b.x + b.w, y, 26);
  return d;
}

function groupDetails(b, on) {
  const f = b.y + b.d;
  const zt = b.z + b.h;
  let d = "";
  // Two transport port rings (master / follower) with hubs.
  for (const cx of [230, 248]) {
    d += outlineEtch(k.ring("y", [cx, f, 20], 5.4)) + outlineEtch(k.ring("y", [cx, f, 20], 1.8));
  }
  d += line(221, f, 30, 250, f, 30);
  d += lightOn(f, 255, 259.5, 28, 32.5, on);
  // Top: three pads.
  for (const x0 of [222, 232, 242]) d += fillEtch(onTop(zt, x0, 36, x0 + 7, 44));
  // Right face: three vent slots.
  for (const y of [14, 22, 30]) d += line(b.x + b.w, y, 10, b.x + b.w, y, 24);
  return d;
}

function rulesDetails(b, on) {
  const f = b.y + b.d;
  const zt = b.z + b.h;
  let d = "";
  // Top: the decision diamond and two threshold ticks (0.05 s / 0.15 s).
  d += outlineEtch(
    k.face([
      [230, 69, zt],
      [239, 74, zt],
      [230, 79, zt],
      [221, 74, zt],
    ]),
  );
  d += fillEtch(onTop(zt, 242, 69, 245, 72)) + fillEtch(onTop(zt, 242, 76, 245, 79));
  // Left face: two trigger ticks and the light.
  d += line(209, f, 10, 209, f, 14) + line(213, f, 10, 213, f, 14);
  d += lightOn(f, 244, 248.5, 10, 14.5, on);
  return d;
}

function audioDetails(b, on) {
  const f = b.y + b.d;
  const zt = b.z + b.h;
  let d = "";
  // Speaker cones: one main driver and one tweeter, each with a hub ring.
  d += outlineEtch(k.ring("y", [304, f, 22], 8.4)) + outlineEtch(k.ring("y", [304, f, 22], 2.6));
  d += outlineEtch(k.ring("y", [304, f, 38.5], 4)) + outlineEtch(k.ring("y", [304, f, 38.5], 1.3));
  d += lightOn(f, 311, 315.5, 41, 45.5, on);
  // Top: vent grooves.
  for (const x of [297, 304, 311]) d += line(x, 12, zt, x, 20, zt);
  d += line(b.x + b.w, 12, 12, b.x + b.w, 12, 36);
  return d;
}

function videoDetails(b, on, t, clearStart) {
  const f = b.y + b.d;
  const zt = b.z + b.h;
  let d = "";
  // Screen inset with a loop ring and a playhead cell.
  d += outlineEtch(onLeft(f, 348, 374, 11, 25));
  d += outlineEtch(k.ring("y", [360, f, 18], 4.2));
  const playhead = ramp(t, partTiming("video").seat, T.toneFade) * (1 - ramp(t, clearStart, T.toneFade));
  d += P(
    "light",
    onLeft(f, 360, 363, 14.5, 17.5),
    ` style="fill:${mix("var(--iso-accent)", playhead * 75, "var(--iso-etch)")}"`,
  );
  d += lightOn(f, 344, 348.5, 26, 30.5, on);
  // Top: vent grooves at the back-right.
  for (const y of [15, 19, 23]) d += line(357, y, zt, 372, y, zt);
  for (const y of [14, 20]) d += line(b.x + b.w, y, 10, b.x + b.w, y, 22);
  return d;
}

function benchDetails(b, on, t, clearStart) {
  const f = b.y + b.d;
  const zt = b.z + b.h;
  let d = "";
  // Face: four check boxes with short ledger lines, plus the light.
  for (let i = 0; i < 4; i += 1) {
    const x0 = 404 + i * 13;
    d += outlineEtch(onLeft(f, x0, x0 + 6, 9, 15));
    d += line(x0 + 8.5, f, 12, x0 + 11.5, f, 12);
  }
  d += lightOn(f, 480, 484.5, 9.5, 14.5, on);
  // Top: four verification cells. Each is an outlined slot that tints and takes an accent
  // stroke one by one as the loop closes.
  for (let i = 0; i < 4; i += 1) {
    const cellOn = ramp(t, T.checks + i * T.checkStagger, T.toneFade) * (1 - ramp(t, clearStart, T.toneFade));
    const x0 = 404 + i * 13;
    const fill = mix("var(--iso-accent)", cellOn * 45, "var(--iso-top)");
    const stroke = mix("var(--iso-accent)", cellOn * 100, "var(--iso-etch)");
    d += P("light", onTop(zt, x0, 26, x0 + 8.5, 32.5), ` style="fill:${fill};stroke:${stroke}"`);
  }
  return d;
}

const DETAILS = {
  demo: demoDetails,
  react: reactDetails,
  core: coreDetails,
  rules: rulesDetails,
  group: groupDetails,
  audio: audioDetails,
  video: videoDetails,
  bench: benchDetails,
};

const RISERS = new Map(PARTS.map((part) => [part.id, k.rising(part.box)]));
const DEFS = `<defs>${PARTS.map(
  (part) => `<clipPath id="rise-${part.id}"><path d="${RISERS.get(part.id).silhouette}"/></clipPath>`,
).join("")}</defs>`;

function partItem(part, order, t) {
  const overall = PARTS.length - 1 - order;
  const clearStart = T.reset + overall * T.clearStagger;
  const state = partStateAt(part.id, t);
  const rising = RISERS.get(part.id);
  const flush = state.sunk >= 0.999;
  const body = flush ? P("top", rising.top) : solid(rising, DETAILS[part.id](part.box, state.on, t, clearStart));
  const offset = (rising.drop * state.sunk).toFixed(2);
  const svg = `<g clip-path="url(#rise-${part.id})"><g transform="translate(0 ${offset})">${body}</g></g>${P(
    "edges",
    rising.base,
  )}`;
  return { box: part.box, svg };
}

/* ---------------------------------------------------------------------------------------------
 * The bus in the front corridor: command / seek / return pulse. Traces and pips live in front of
 * every solid (y > all front faces), so nothing occludes them.
 * ------------------------------------------------------------------------------------------- */
const TRACE_Z = BASE_Z + 0.7;
const PIP_Z = BASE_Z + 1.0;
const INNER_Y = 93;
const OUTER_Y = 100;
const BUS = [
  [26, 58],
  [26, INNER_Y],
  [486, INNER_Y],
  [486, OUTER_Y],
  [14, OUTER_Y],
  [14, 58],
];
const TAPS = [
  [92, 56],
  [165, 62],
  [260, 54],
  [228, 86],
  [304, 40],
  [360, 40],
  [443, 52],
];
const ROUTES = {
  cmd: [[26, 58], [26, INNER_Y], [260, INNER_Y]],
  sync: [[228, 86], [228, INNER_Y], [360, INNER_Y], [360, 46]],
  back: [[486, INNER_Y], [486, OUTER_Y], [14, OUTER_Y], [14, 68]],
};

const tracePath = (points, z) =>
  P(
    "cable",
    k.pathOf(
      points.map(([x, y]) => k.iso(x, y, z)),
      false,
    ),
  );

function busSvg() {
  const taps = TAPS.map(([x, yFrom]) =>
    tracePath(
      [
        [x, yFrom],
        [x, INNER_Y],
      ],
      TRACE_Z,
    ),
  ).join("");
  return tracePath(BUS, TRACE_Z) + taps;
}

function pathTable(points) {
  const segments = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    const length = Math.hypot(x1 - x0, y1 - y0);
    segments.push({ x0, y0, x1, y1, length, start: total });
    total += length;
  }
  return { segments, total };
}
function alongPath(table, u) {
  const target = clamp01(u) * table.total;
  const last = table.segments[table.segments.length - 1];
  for (const seg of table.segments) {
    if (target <= seg.start + seg.length || seg === last) {
      const progress = seg.length === 0 ? 0 : clamp01((target - seg.start) / seg.length);
      return [seg.x0 + (seg.x1 - seg.x0) * progress, seg.y0 + (seg.y1 - seg.y0) * progress];
    }
  }
  return [last.x1, last.y1];
}
const PIP_TABLES = {
  cmd: pathTable(ROUTES.cmd),
  sync: pathTable(ROUTES.sync),
  back: pathTable(ROUTES.back),
};
const pipAt = ([x, y]) => P("accent-fill", topQuad(x - 1.6, y - 1.6, 3.2, 3.2, PIP_Z));
function pipsAt(t) {
  if (t >= T.reset) return "";
  let out = "";
  for (const key of ["cmd", "sync", "back"]) {
    const [t0, t1] = T[key];
    if (t < t0) continue;
    const u = t < t1 ? smooth((t - t0) / (t1 - t0)) : 1;
    out += pipAt(alongPath(PIP_TABLES[key], u));
  }
  return out;
}

/* ---------------------------------------------------------------------------------------------
 * Labels: straight vertical leaders to two rows above. Widths measured in real Chrome with
 * measure-text.mjs; tier A sits nearest the parts, tier B above it.
 * ------------------------------------------------------------------------------------------- */
const LABEL_END_X = WIDTH * 0.8;
const LABELS = [
  { at: [8, 57, 39], name: "demo UI", value: "controls · debug · events", tier: "B", w: 171 },
  { at: [71, 54, 23], name: "react bindings", value: "Provider · hooks · MediaSlot", tier: "A", w: 193 },
  { at: [148, 34, 59], name: "core · createPlayer", value: "PlayerMachine · derive · snapshot", tier: "B", w: 189 },
  { at: [212, 82.6, 16], name: "planFollowerSync", value: "pure · 0.05s / 0.15s · settling", tier: "A", w: 195 },
  { at: [240, 12, 35], name: "MediaGroup", value: "transport · readings · apply", tier: "B", w: 187 },
  { at: [294, 35, 47], name: "audio · master", value: "complete audio · clock", tier: "A", w: 156 },
  { at: [353, 13.5, 31], name: "video · follower", value: "muted · loop · visual", tier: "B", w: 140 },
  { at: [438, 43.5, 18], name: "testing & boundary", value: "FakeMediaAdapter · 13 PBT", tier: "A", w: 189 },
];
const ROWS = {
  A: { name: 60 + TOP_GAP, value: 80 + TOP_GAP, leader: 84 + TOP_GAP },
  B: { name: 20 + TOP_GAP, value: 38 + TOP_GAP, leader: 42 + TOP_GAP },
};

function labelSvg() {
  return LABELS.map(({ at, name, value, tier }) => {
    const [ax, ay] = k.iso(...at);
    const row = ROWS[tier] || ROWS.A;
    const end = ax > LABEL_END_X;
    const tx = ax + (end ? -8 : 8);
    const anchor = end ? "end" : "start";
    const fx = (n) => n.toFixed(1);
    return [
      P("leader", `M${fx(ax)} ${fx(ay)}L${fx(ax)} ${row.leader}`),
      `<circle class="anchor" cx="${fx(ax)}" cy="${fx(ay)}" r="3.2"/>`,
      `<text class="name" x="${fx(tx)}" y="${row.name}" text-anchor="${anchor}">${xml(name)}</text>`,
      `<text class="value" x="${fx(tx)}" y="${row.value}" text-anchor="${anchor}">${xml(value)}</text>`,
    ].join("\n");
  }).join("\n");
}

/** Rendered label boxes (anchor x, text span), used by the overlap and leader gates. */
export function labelSpans() {
  return LABELS.map(({ at, name, tier, w }) => {
    const [ax] = k.iso(...at);
    const end = ax > LABEL_END_X;
    const [left, right] = end ? [ax - 8 - w, ax - 8] : [ax + 8, ax + 8 + w];
    return { tier, name, ax, left, right };
  });
}

/** World anchor of every label (a point on its part's top face at raised height). */
export function labelAnchors() {
  return LABELS.map(({ at, name, tier }) => ({ name, tier, at }));
}

/** Part boxes (raised world coordinates) for the project invariant tests. */
export function partBoxes() {
  return Object.fromEntries(PARTS.map((part) => [part.id, { ...part.box }]));
}

/* ---------------------------------------------------------------------------------------------
 * One frame. svgForFrame is a pure function of t (seconds) and optional theme.
 * ------------------------------------------------------------------------------------------- */
const vars = (t) =>
  `--iso-page:${t.page};--iso-surface:${t.surface};--iso-ink:${t.ink};--iso-accent:${t.accent};` +
  `--iso-top:${t.top};--iso-left:${t.left};--iso-right:${t.right};--iso-edge:${t.edge};` +
  `--iso-etch:${t.etch};--iso-name:${t.name};--iso-file:${t.file};`;

export function svgForFrame(t, { theme } = {}) {
  const items = PARTS.map((part, order) => partItem(part, order, t));
  const sorted = depthSort(items, (item) => item.box);
  const themeAttr = theme === "dark" || theme === "light" ? ` data-theme="${theme}"` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" class="iso"${themeAttr} role="img" aria-labelledby="arch-title arch-desc" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${WIDTH}" height="${HEIGHT}">
<title id="arch-title">${xml(SVG_TITLE)}</title>
<desc id="arch-desc">${xml(SVG_DESC)}</desc>
<style>
  .iso { ${vars(TOKENS.light)} color-scheme: light dark; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: miter; font-family: system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; }
  @media (prefers-color-scheme: dark) { .iso:not([data-theme="light"]) { ${vars(TOKENS.dark)} } }
  .iso[data-theme="dark"] { ${vars(TOKENS.dark)} }
  .iso .top { fill: var(--iso-top); stroke: var(--iso-edge); }
  .iso .left { fill: var(--iso-left); }
  .iso .right { fill: var(--iso-right); }
  .iso .edges, .iso .cable, .iso .leader { fill: none; stroke: var(--iso-edge); }
  .iso .cable-dash { stroke-dasharray: 3 3; }
  .iso .etch { fill: none; stroke: var(--iso-etch); }
  .iso .etch-fill { fill: var(--iso-etch); stroke: none; }
  .iso .accent-fill { fill: var(--iso-accent); stroke: none; }
  .iso .accent-soft { fill: color-mix(in oklab, var(--iso-accent) 55%, var(--iso-top)); stroke: var(--iso-accent); }
  .iso .anchor { fill: var(--iso-surface); stroke: var(--iso-edge); }
  .iso .name { fill: var(--iso-name); font-size: 11px; letter-spacing: 0.04em; }
  .iso .value { fill: var(--iso-ink); font-size: 14px; font-weight: 600; }
  .iso .file { fill: var(--iso-file); }
</style>
${DEFS}
<g class="board">
${boardSvg()}
</g>
<g class="connectors">
${busSvg()}
${pipsAt(t)}
</g>
<g class="solids">
${sorted.map((i) => i.svg).join("\n")}
</g>
<g class="labels">
${labelSvg()}
</g>
</svg>
`;
}
