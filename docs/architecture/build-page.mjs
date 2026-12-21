#!/usr/bin/env node
// Builds index.html: one self-contained page (inline module, no network) that plays the
// architecture loop, follows prefers-color-scheme, offers Auto / Light / Dark and Pause,
// and honours prefers-reduced-motion (including changes at runtime).
// Usage: node docs/architecture/build-page.mjs [--check]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as D from "./drawing.mjs";
import { mixOklab } from "./tokens.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const { SVG_DESC, SVG_TITLE, TOKENS } = D;
const BASENAME = D.BASENAME || "architecture";
const PAGE = D.PAGE || {};
const META = {
  eyebrow: PAGE.eyebrow || "architecture",
  title: PAGE.title || SVG_TITLE,
  lede: PAGE.lede || SVG_DESC,
  caption: PAGE.caption || SVG_DESC,
  legend: PAGE.legend || "accent marks lights, flow and data-driven state",
  storageKey: PAGE.storageKey || `${BASENAME}-theme`,
};
const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

// The inliner only strips local single-line named imports and leading `export `.
// Keep isometric.mjs, tokens.mjs and drawing.mjs free of default exports, re-exports,
// circular imports and colliding top-level names.
const strip = (src) =>
  src
    .replace(/^import\s+\{[^}]*\}\s+from\s+["'][^"']+["'];?\s*$/gm, "")
    .replace(/^export\s+/gm, "");

const sources = [join(HERE, "isometric.mjs"), join(HERE, "tokens.mjs"), join(HERE, "drawing.mjs")];
const drawingBundle = sources
  .filter((file) => existsSync(file))
  .map((file) => strip(readFileSync(file, "utf8")))
  .join("\n");

// Page chrome snapshot, derived from the drawing's TOKENS so it cannot drift.
const chrome = (t) => ({
  surfacePage: t.page,
  surfaceCard: t.surface,
  contentPrimary: t.ink,
  contentSecondary: mixOklab(t.ink, 78, t.page),
  contentTertiary: t.name,
  borderDefault: t.edge,
  accentText: t.accent,
});
const L = chrome(TOKENS.light);
const K = chrome(TOKENS.dark);
const cssVar = (name, key) =>
  `        --${name}: light-dark(${L[key]}, ${K[key]});`;
const ROOT_CSS = [
  "        color-scheme: light dark;",
  cssVar("surface-page", "surfacePage"),
  cssVar("surface-card", "surfaceCard"),
  cssVar("content-primary", "contentPrimary"),
  cssVar("content-secondary", "contentSecondary"),
  cssVar("content-tertiary", "contentTertiary"),
  cssVar("border-default", "borderDefault"),
  cssVar("accent-text", "accentText"),
].join("\n");

const page = `
const stage = document.getElementById("stage");
const root = document.documentElement;
const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
const themeButtons = Array.from(document.querySelectorAll("[data-theme-choice]"));
const playButton = document.getElementById("play");
const STORAGE_KEY = ${JSON.stringify(META.storageKey)};
let theme = "auto";
try {
  const saved = window.localStorage.getItem(STORAGE_KEY);
  if (saved === "light" || saved === "dark" || saved === "auto") theme = saved;
} catch (error) {
  theme = "auto";
}
// Cache the media query result. Polling reduce.matches from the rAF loop suppresses the
// MediaQueryList "change" event in Blink when the page also ships @media styles, so read it once
// here and again only in applyMotion() (the change handler and the first call); nothing in the
// tick loop may read it.
let reduceOn = reduce.matches;
let userPaused = false;
let t = 0;
let shownTime = 0;
let last = performance.now();
let lastFrame = -1;

function svgTheme() {
  return theme === "auto" ? undefined : theme;
}

function isPlaying() {
  return !reduceOn && !userPaused;
}

// Reduced motion always shows the final state; otherwise show the loop at time t.
function frameTime() {
  return reduceOn ? HOLD_TIME : t;
}

function draw(time) {
  const frame = Math.floor(time * FPS);
  if (frame === lastFrame) return;
  lastFrame = frame;
  shownTime = time;
  stage.innerHTML = svgForFrame(time, { theme: svgTheme() });
}

function syncPlay() {
  playButton.textContent = isPlaying() ? "Pause" : "Play";
}

function applyTheme() {
  if (theme === "auto") delete root.dataset.theme;
  else root.dataset.theme = theme;
  for (const button of themeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.themeChoice === theme));
  }
  lastFrame = -1;
  draw(frameTime());
}

function applyMotion() {
  reduceOn = reduce.matches;
  playButton.hidden = reduceOn;
  lastFrame = -1;
  last = performance.now();
  draw(frameTime());
  syncPlay();
}

playButton.addEventListener("click", () => {
  // t can run up to one frame ahead of the frame on screen; freeze at the frame shown.
  if (!userPaused) t = shownTime;
  userPaused = !userPaused;
  last = performance.now();
  syncPlay();
});

for (const button of themeButtons) {
  button.addEventListener("click", () => {
    theme = button.dataset.themeChoice;
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch (error) {
      /* storage can be unavailable on file://; the choice still applies */
    }
    applyTheme();
  });
}

reduce.addEventListener("change", applyMotion);

function tick(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (isPlaying()) {
    t = (t + dt) % DURATION;
    draw(t);
  }
  window.requestAnimationFrame(tick);
}

applyTheme();
applyMotion();
window.requestAnimationFrame(tick);
`;

const bundle = `${drawingBundle}\n${page}`;

const html = `<!doctype html>
<!-- Generated by build-page.mjs — edit drawing.mjs or build-page.mjs, then rebuild. -->
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23101415'/%3E%3Cpath d='M32 12l18 10-18 10-18-10z' fill='%238c4382'/%3E%3Cpath d='M14 22v18l18 10V32z' fill='%236c3465'/%3E%3Cpath d='M50 22v18L32 50V32z' fill='%23b05aa3'/%3E%3C/svg%3E" />
    <title>${esc(META.title)}</title>
    <style>
      /* Snapshot of the drawing's role tokens (light / dark). */
      :root {
${ROOT_CSS}
      }
      :root[data-theme="light"] {
        color-scheme: light;
      }
      :root[data-theme="dark"] {
        color-scheme: dark;
      }
      * {
        box-sizing: border-box;
      }
      html,
      body {
        margin: 0;
        padding: 0;
        background: var(--surface-page);
        color: var(--content-primary);
        font-family: system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif;
        -webkit-font-smoothing: antialiased;
      }
      .wrap {
        max-width: 1280px;
        margin: 0 auto;
        padding: 36px 24px 56px;
      }
      header {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 20px;
      }
      .eyebrow {
        margin: 0 0 6px;
        font-size: 12px;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: var(--content-tertiary);
      }
      h1 {
        margin: 0;
        font-size: clamp(28px, 3.4vw, 40px);
        font-weight: 700;
        letter-spacing: -0.02em;
        line-height: 1.1;
      }
      .lede {
        margin: 8px 0 0;
        max-width: 62ch;
        font-size: 15px;
        line-height: 1.5;
        color: var(--content-secondary);
      }
      .controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 10px;
      }
      .seg {
        display: inline-flex;
        border: 1px solid var(--border-default);
        border-radius: 10px;
        padding: 2px;
        gap: 2px;
      }
      button {
        font: inherit;
        font-size: 13px;
        color: var(--content-secondary);
        background: transparent;
        border: 1px solid transparent;
        border-radius: 8px;
        padding: 6px 12px;
        min-height: 30px;
        cursor: pointer;
      }
      button:hover {
        color: var(--content-primary);
      }
      button:focus-visible {
        outline: 2px solid var(--accent-text);
        outline-offset: 2px;
      }
      .seg button[aria-pressed="true"] {
        background: var(--surface-page);
        border-color: var(--border-default);
        color: var(--content-primary);
        font-weight: 600;
      }
      #play {
        border: 1px solid var(--border-default);
        border-radius: 10px;
        padding: 6px 14px;
        min-height: 36px;
        color: var(--content-primary);
      }
      figure {
        margin: 0;
        border: 1px solid var(--border-default);
        border-radius: 16px;
        background: var(--surface-card);
        overflow: hidden;
      }
      #stage {
        padding: 10px 10px 0;
      }
      #stage svg {
        display: block;
        width: 100%;
        height: auto;
      }
      figcaption {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 18px;
        padding: 14px 20px 16px;
        border-top: 1px solid var(--border-default);
        font-size: 13px;
        line-height: 1.45;
        color: var(--content-secondary);
      }
      .legend {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        color: var(--content-tertiary);
      }
      .swatch {
        width: 10px;
        height: 10px;
        border-radius: 2px;
        background: var(--accent-text);
        flex: none;
      }
      @media (max-width: 900px) {
        figure {
          overflow-x: auto;
        }
        #stage {
          min-width: 900px;
        }
      }
      @media (max-width: 640px) {
        .wrap {
          padding: 24px 14px 40px;
        }
      }
    </style>
  </head>
  <body>
    <div class="wrap">
      <header>
        <div>
          <p class="eyebrow">${esc(META.eyebrow)}</p>
          <h1>${esc(META.title)}</h1>
          <p class="lede">${esc(META.lede)}</p>
        </div>
        <div class="controls">
          <div class="seg" role="group" aria-label="Colour theme">
            <button type="button" data-theme-choice="auto" aria-pressed="true">Auto</button>
            <button type="button" data-theme-choice="light" aria-pressed="false">Light</button>
            <button type="button" data-theme-choice="dark" aria-pressed="false">Dark</button>
          </div>
          <button type="button" id="play" hidden>Pause</button>
        </div>
      </header>
      <main>
        <figure>
          <div id="stage"></div>
          <figcaption>
            <span>${esc(META.caption)}</span>
            <span class="legend"><span class="swatch"></span>${esc(META.legend)}</span>
          </figcaption>
        </figure>
      </main>
    </div>
    <script type="module">
/*__BUNDLE__*/
    </script>
  </body>
</html>
`;

const out = html.replace("/*__BUNDLE__*/", () => bundle);
const target = join(HERE, "index.html");
if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    current = "";
  }
  if (current === out) {
    console.log("index.html is up to date");
    process.exit(0);
  }
  console.error("index.html is stale — run node docs/architecture/build-page.mjs");
  process.exit(1);
}
writeFileSync(target, out);
console.log(`wrote ${target} (${out.length} chars)`);
