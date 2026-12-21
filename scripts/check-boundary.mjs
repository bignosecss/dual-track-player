#!/usr/bin/env node
/**
 * Kernel boundary guard.
 *
 * `packages/player` must stay domain-free: no app-level imports, no runtime
 * dependencies, no backend field names or legacy business identifiers. Without
 * this gate the "framework-free kernel" quietly degrades into a second player
 * implementation coupled to one product.
 *
 * Usage: node scripts/check-boundary.mjs   (also run by `pnpm check`)
 *
 * Three rule groups:
 * 1. Imports in packages/player/src: no app aliases (`@/`), no legacy sibling
 *    packages, no react-query / i18n / firebase / zustand / next, and no
 *    relative path that escapes the package directory.
 * 2. package.json: no runtime `dependencies`; only `react` as an optional peer.
 * 3. Identifiers: backend field names and business type names never appear in
 *    code (comments are stripped first — naming the ban is not a violation).
 *    Legacy product names are banned from every file in the package, comments
 *    included.
 *
 * Exits non-zero and prints file:line + match on failure.
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import { dirname, extname, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const PKG_DIR = join(ROOT, "packages", "player")
const SRC_DIR = join(PKG_DIR, "src")
const SCANNED_EXTENSIONS = new Set([".ts", ".tsx", ".mjs", ".js"])
const SKIPPED_DIRS = new Set(["node_modules", "dist", ".vite"])

// The legacy names this guard bans are stored base64-encoded so the public
// tree never contains them as plain text; they are decoded at runtime.
const decodeLegacy = (encoded) => Buffer.from(encoded, "base64").toString("utf8")
const LEGACY_SCOPES = [decodeLegacy("dmliZXN5bng=")]

const FORBIDDEN_SPECIFIER_PREFIXES = [
  ["@/", "app path alias must not enter the kernel"],
  ...LEGACY_SCOPES.map((name) => [
    `@${name}/`,
    "legacy sibling package must not enter the kernel",
  ]),
]

const FORBIDDEN_SPECIFIER_PATTERNS = [
  [/^@tanstack\/react-query$/, "react-query belongs to the app data layer"],
  [/^react-i18next$|^i18next$/, "i18n belongs to the app (the kernel has no copy)"],
  [/^firebase(\/|$)/, "Firebase belongs to the app"],
  [/^zustand$/, "the kernel owns its own state flow"],
  [/^next(\/|$)/, "framework code belongs to the app"],
]

const FORBIDDEN_IDENTIFIERS = [
  "job_id",
  "video_url",
  "complete_audio_url",
  "complete_audio_duration",
  "lyrics_timestamps",
  "audio_type",
  "cover_url",
  "social_name",
  "user_id",
  "MVItem",
  "MVInfoData",
  "MVData",
]

const LEGACY_NAMES = ["dmliZXN5bng=", "YXVkaW94"].map(
  (encoded) => new RegExp(decodeLegacy(encoded), "i"),
)

const ALLOWED_PEERS = new Set(["react"])
const ALLOWED_DEV_DEPENDENCIES = new Set([
  "fast-check",
  "vitest",
  "typescript",
  "react",
  "@types/node",
  "@types/react",
  "@types/react-dom",
  "jsdom",
  "@testing-library/react",
  "@testing-library/jest-dom",
  "vite",
  "@vitejs/plugin-react",
])

const IMPORT_SPECIFIER_PATTERNS = [
  /\bimport\s+["']([^"']+)["']/g,
  /\bfrom\s+["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
]

const problems = []

function report(file, line, message) {
  problems.push(`${relative(ROOT, file)}:${line}  ${message}`)
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length
}

/** Collect files under dir whose extension is in `extensions`. */
function collectFiles(dir, extensions) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue
      out.push(...collectFiles(join(dir, entry.name), extensions))
    } else if (extensions.has(extname(entry.name))) {
      out.push(join(dir, entry.name))
    }
  }
  return out
}

/**
 * Replace comment contents with spaces (newlines kept) so line numbers stay
 * aligned. String literals are preserved: a banned name inside a string still
 * counts as a violation.
 */
function stripComments(source) {
  const out = source.split("")
  let state = "code"
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]
    if (state === "code") {
      if (ch === "/" && next === "/") {
        state = "line"
        out[i] = " "
        out[i + 1] = " "
        i += 1
      } else if (ch === "/" && next === "*") {
        state = "block"
        out[i] = " "
        out[i + 1] = " "
        i += 1
      } else if (ch === '"' || ch === "'" || ch === "`") {
        state = ch
      }
    } else if (state === "line") {
      if (ch === "\n") state = "code"
      else out[i] = " "
    } else if (state === "block") {
      if (ch === "*" && next === "/") {
        out[i] = " "
        out[i + 1] = " "
        i += 1
        state = "code"
      } else if (ch !== "\n") {
        out[i] = " "
      }
    } else if (ch === "\\") {
      i += 1
    } else if (ch === state) {
      state = "code"
    }
  }
  return out.join("")
}

// ── Rule 1 + 3: source scan ───────────────────────────────────

for (const file of collectFiles(SRC_DIR, SCANNED_EXTENSIONS)) {
  const source = readFileSync(file, "utf8")
  const code = stripComments(source)

  for (const pattern of IMPORT_SPECIFIER_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(code)) !== null) {
      const specifier = match[1]
      const line = lineOf(code, match.index)
      for (const [prefix, reason] of FORBIDDEN_SPECIFIER_PREFIXES) {
        if (specifier.startsWith(prefix)) report(file, line, `import "${specifier}" — ${reason}`)
      }
      for (const [pattern, reason] of FORBIDDEN_SPECIFIER_PATTERNS) {
        if (pattern.test(specifier)) report(file, line, `import "${specifier}" — ${reason}`)
      }
      if (specifier.startsWith(".")) {
        const target = resolve(dirname(file), specifier)
        const rel = relative(PKG_DIR, target)
        if (rel.startsWith("..") || rel.split(sep)[0] === "..") {
          report(file, line, `import "${specifier}" escapes the package directory`)
        }
      }
    }
  }

  for (const identifier of FORBIDDEN_IDENTIFIERS) {
    const token = new RegExp(`\\b${identifier}\\b`, "g")
    let match
    while ((match = token.exec(code)) !== null) {
      report(file, lineOf(code, match.index), `banned business identifier "${identifier}"`)
    }
  }
}

// ── Rule 2: package.json ──────────────────────────────────────

const pkg = JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8"))
if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
  problems.push(`packages/player/package.json  runtime dependencies are not allowed: ${Object.keys(pkg.dependencies).join(", ")}`)
}
for (const name of Object.keys(pkg.peerDependencies ?? {})) {
  if (!ALLOWED_PEERS.has(name)) {
    problems.push(`packages/player/package.json  unexpected peerDependency "${name}"`)
  }
}
for (const name of Object.keys(pkg.devDependencies ?? {})) {
  if (!ALLOWED_DEV_DEPENDENCIES.has(name)) {
    problems.push(`packages/player/package.json  unexpected devDependency "${name}" (add it to ALLOWED_DEV_DEPENDENCIES with a reason)`)
  }
}

for (const dep of ["dependencies", "peerDependencies", "devDependencies"]) {
  for (const name of Object.keys(pkg[dep] ?? {})) {
    for (const legacy of LEGACY_NAMES) {
      if (legacy.test(name)) problems.push(`packages/player/package.json  legacy dependency name "${name}"`)
    }
  }
}

// ── Rule 3 (comments included): legacy product names ─────────

for (const file of collectFiles(PKG_DIR, new Set([".ts", ".tsx", ".mjs", ".js", ".md", ".json"]))) {
  if (statSync(file).isDirectory()) continue
  const source = readFileSync(file, "utf8")
  for (const legacy of LEGACY_NAMES) {
    let match
    const pattern = new RegExp(legacy.source, "gi")
    while ((match = pattern.exec(source)) !== null) {
      report(file, lineOf(source, match.index), `legacy product name "${match[0]}"`)
    }
  }
}

if (problems.length > 0) {
  console.error(`✗ kernel boundary check failed (${problems.length}):`)
  for (const problem of problems) console.error(`  ${problem}`)
  process.exit(1)
}
console.log("✓ kernel boundary check passed")
