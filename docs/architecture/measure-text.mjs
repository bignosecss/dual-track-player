#!/usr/bin/env node
// Measures label widths in real headless Chrome with the drawing's label CSS.
// Feed it a JSON array of { name, value } and paste the resulting `w` values into LABELS.
// Usage:
//   node docs/architecture/measure-text.mjs '[{"name":"gateway","value":"prompts · SSE · metrics"}]'
//   node docs/architecture/measure-text.mjs --file labels.json
import { readFileSync } from "node:fs";
import { launchChrome } from "./cdp.mjs";

const SLACK = 4;
const FONT = 'system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';

const args = process.argv.slice(2);
let raw = "";
if (args[0] === "--file") raw = readFileSync(args[1], "utf8");
else raw = args[0] || "[]";
const labels = JSON.parse(raw);
if (!Array.isArray(labels)) throw new Error("expected a JSON array of { name, value }");

const cdp = await launchChrome({ width: 800, height: 600 });
try {
  await cdp.evaluate(`(() => {
    document.body.innerHTML = \`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600">
      <style>
        text { font-family: ${FONT}; }
        .name { font-size: 11px; letter-spacing: 0.04em; }
        .value { font-size: 14px; font-weight: 600; }
      </style>
      <text id="name" class="name" x="0" y="40"></text>
      <text id="value" class="value" x="0" y="80"></text>
    </svg>\`;
    window.__measure = (cls, text) => {
      const el = document.getElementById(cls);
      el.textContent = text;
      return el.getBBox().width;
    };
  })()`);
  const out = [];
  for (const { name = "", value = "" } of labels) {
    const nameW = await cdp.evaluate(`window.__measure("name", ${JSON.stringify(name)})`);
    const valueW = await cdp.evaluate(`window.__measure("value", ${JSON.stringify(value)})`);
    out.push({ name, w: Math.ceil(Math.max(nameW, valueW)) + SLACK });
  }
  for (const row of out) console.log(JSON.stringify(row));
} finally {
  cdp.close();
}
