#!/usr/bin/env node
/**
 * Repo-wide sanitization guard.
 *
 * The kernel boundary guard (`check-boundary.mjs`) only scans `packages/player`.
 * This gate scans every non-ignored text file in the repository (tracked and
 * untracked, so local work before staging is covered too) for legacy product
 * names, so a name reintroduced in the demo, docs, CI or Agent Notes fails
 * `pnpm check` and CI. The banned names are stored base64-encoded so the public
 * tree never contains them as plain text; they are decoded at runtime.
 *
 * Usage: node scripts/check-sanitize.mjs   (also run by `pnpm check` and CI)
 */
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, extname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const decode = (encoded) => Buffer.from(encoded, "base64").toString("utf8")
const BANNED_WORDS = [
  "dmliZXN5bng=",
  "YXVkaW94",
  "ZGF0YWNvbW8=",
  "eGluZ2Jhbw==",
].map(decode)
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".mp4",
  ".m4a",
  ".webm",
  ".mp3",
  ".wav",
  ".ogg",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".pdf",
  ".zip",
  ".gz",
])

function listFiles(extraArgs) {
  return execFileSync("git", ["ls-files", "-z", ...extraArgs], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean)
}

const files = [
  ...new Set([...listFiles([]), ...listFiles(["--others", "--exclude-standard"])]),
]

const problems = []
let scanned = 0
for (const file of files) {
  if (BINARY_EXTENSIONS.has(extname(file).toLowerCase())) continue
  let text
  try {
    text = readFileSync(join(ROOT, file), "utf8")
  } catch {
    // Tracked file missing from the working tree (for example a sparse checkout).
    continue
  }
  scanned += 1
  const lower = text.toLowerCase()
  for (const word of BANNED_WORDS) {
    if (lower.includes(word)) problems.push(`${file}: banned legacy product name`)
  }
}

if (problems.length > 0) {
  console.error(`✗ sanitization check failed (${problems.length}):`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log(`✓ sanitization check passed (${scanned} non-ignored text files scanned)`)
