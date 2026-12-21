#!/usr/bin/env node
// Drives the generated index.html in real headless Chrome and checks the interactive contract:
// plays, Pause freezes, Auto / Light / Dark apply without jumping time, runtime
// prefers-reduced-motion switch lands on the hold frame, and Auto follows prefers-color-scheme.
// Usage: node docs/architecture/check-page.mjs
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import * as D from "./drawing.mjs";
import { launchChrome, waitFor } from "./cdp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE = join(HERE, "index.html");
const { HOLD_TIME, TOKENS, svgForFrame } = D;
const failures = [];
const pass = (name) => console.log(`ok   ${name}`);
const fail = (name, detail) => {
  failures.push(name);
  console.error(`FAIL ${name}: ${detail}`);
};
const check = (name, cond, detail) => (cond ? pass(name) : fail(name, detail));

const media = (colorScheme = "light", reducedMotion = "no-preference") => [
  { name: "prefers-color-scheme", value: colorScheme },
  { name: "prefers-reduced-motion", value: reducedMotion },
];

async function main() {
  if (!existsSync(PAGE)) throw new Error(`missing ${PAGE} — run build-page.mjs first`);
  const cdp = await launchChrome({ width: 1280, height: 1000 });
  try {
    const evaluate = cdp.evaluate;
    const stageHtml = () => evaluate('document.getElementById("stage").innerHTML');
    const normalized = (html) =>
      evaluate(`(() => {
        const d = document.createElement("div");
        d.innerHTML = ${JSON.stringify(html)};
        return d.innerHTML.trim();
      })()`);
    const click = (selector) =>
      evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); 1`);
    const waitChange = async (previous, timeoutMs = 4000) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        await sleep(80);
        if ((await stageHtml()) !== previous) return true;
      }
      return false;
    };
    const svgAttr = (name) =>
      evaluate(`document.querySelector("#stage svg")?.getAttribute(${JSON.stringify(name)})`);
    const rootTheme = () => evaluate("document.documentElement.dataset.theme ?? null");
    const playState = () =>
      evaluate(`(() => {
        const b = document.getElementById("play");
        return { hidden: b.hidden, text: b.textContent, paused: document.querySelector('[data-theme-choice="auto"]').getAttribute("aria-pressed") };
      })()`);

    await cdp.setEmulatedMedia(media());
    await cdp.send("Page.navigate", { url: pathToFileURL(PAGE).href });
    await waitFor(cdp, 'document.readyState === "complete" && !!document.querySelector("#stage svg")');

    // 1. Plays by default (wait for the first beat; the loop starts with an idle hold).
    const a = await stageHtml();
    check("page plays the loop on load", await waitChange(a), "stage did not change within 4 s");

    // 2. Pause freezes the shown frame; theme switches while paused do not jump time.
    await click("#play");
    await sleep(60);
    let state = await playState();
    check("Pause toggles label to Play", state.text === "Play" && state.hidden === false, JSON.stringify(state));
    const paused = await stageHtml();
    await sleep(300);
    check("Pause freezes the frame", paused === (await stageHtml()), "frame changed while paused");

    await click('[data-theme-choice="dark"]');
    check("Dark sets data-theme=dark", (await rootTheme()) === "dark" && (await svgAttr("data-theme")) === "dark", "theme attr missing");
    await click('[data-theme-choice="light"]');
    check("Light sets data-theme=light", (await rootTheme()) === "light" && (await svgAttr("data-theme")) === "light", "theme attr missing");
    await click('[data-theme-choice="auto"]');
    check("Auto removes data-theme", (await rootTheme()) === null && (await svgAttr("data-theme")) === null, "data-theme still set");
    const afterThemes = await stageHtml();
    check("Theme switch while paused keeps the frame", afterThemes.trim() === paused.trim(), "paused frame changed after theme round-trip");
    const pressed = await evaluate(`Array.from(document.querySelectorAll("[data-theme-choice]")).filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.themeChoice)`);
    check("aria-pressed tracks the chosen theme", pressed.length === 1 && pressed[0] === "auto", JSON.stringify(pressed));

    // 3. Resume plays again.
    await click("#play");
    await sleep(60);
    state = await playState();
    check("Play toggles label to Pause", state.text === "Pause", JSON.stringify(state));
    check("Play resumes animation", await waitChange(paused), "frame did not resume within 4 s");

    // 4. Auto follows prefers-color-scheme.
    await cdp.setEmulatedMedia(media("dark", "no-preference"));
    await sleep(120);
    let surface = await evaluate('getComputedStyle(document.querySelector("#stage svg")).getPropertyValue("--iso-surface").trim()');
    check("Auto follows dark color scheme", surface.toLowerCase() === TOKENS.dark.surface.toLowerCase(), `--iso-surface=${surface}`);
    await cdp.setEmulatedMedia(media("light", "no-preference"));
    await sleep(120);
    surface = await evaluate('getComputedStyle(document.querySelector("#stage svg")).getPropertyValue("--iso-surface").trim()');
    check("Auto follows light color scheme", surface.toLowerCase() === TOKENS.light.surface.toLowerCase(), `--iso-surface=${surface}`);

    // 5. Runtime prefers-reduced-motion: reduce jumps to and holds the hold frame.
    const hold = await normalized(svgForFrame(HOLD_TIME));
    await cdp.setEmulatedMedia(media("light", "reduce"));
    await waitFor(cdp, 'document.getElementById("play").hidden === true', { timeoutMs: 2000 }).catch(() => {});
    await sleep(150);
    state = await playState();
    check("Reduced motion hides Pause", state.hidden === true, JSON.stringify(state));
    const reduced = await stageHtml();
    await sleep(300);
    check("Reduced motion stays on the hold frame", reduced.trim() === (await stageHtml()).trim(), "frame changed under reduced motion");
    check("Reduced motion frame equals svgForFrame(HOLD_TIME)", reduced.trim() === hold, "stage does not match the hold frame");

    // 6. Turning reduced motion back off resumes.
    await cdp.setEmulatedMedia(media("light", "no-preference"));
    await waitFor(cdp, 'document.getElementById("play").hidden === false', { timeoutMs: 2000 }).catch(() => {});
    await sleep(150);
    check("Leaving reduced motion resumes animation", await waitChange(reduced), "still parked after leaving reduced motion");
    state = await playState();
    check("Pause control returns", state.hidden === false && state.text === "Pause", JSON.stringify(state));

    // 7. Loading directly under reduced motion starts at the hold frame.
    await cdp.setEmulatedMedia(media("light", "reduce"));
    await cdp.send("Page.navigate", { url: pathToFileURL(PAGE).href });
    await waitFor(cdp, 'document.readyState === "complete" && !!document.querySelector("#stage svg")');
    await sleep(150);
    state = await playState();
    const initialReduced = await stageHtml();
    check("Reduced motion on load hides Pause", state.hidden === true, JSON.stringify(state));
    check("Reduced motion on load shows the hold frame", initialReduced.trim() === hold, "initial frame differs from hold");
    await cdp.setEmulatedMedia(media());
  } finally {
    cdp.close();
  }
  if (failures.length) {
    console.error(`\n${failures.length} page check(s) failed: ${failures.join(", ")}`);
    process.exit(1);
  }
  console.log("\nindex.html interactive checks passed");
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
