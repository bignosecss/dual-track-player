# AGENTS.md

`dual-track-player` is a headless player kernel for **two-track playback**: the complete audio is the master clock and a muted, looping video is its follower. Read [docs/design/kernel.md](docs/design/kernel.md) before changing behavior in `packages/player`.

## Repository layout

```
packages/player       headless kernel: core / react / testing export surfaces, zero runtime deps
apps/demo             Vite + React demo built on the kernel (sanitized, synthetic media, debug panel, e2e)
docs/                 design docs (`design/`), the article (`articles/`), the living architecture diagram (`architecture/`), docs standard
.agents/notes/        decision records (implemented / proposed / archived / rejected)
.agents/skills/       reusable agent workflows (pre-push checks, code review)
scripts/              repository guards (kernel boundary + repo-wide sanitization)
```

## Commands

```sh
pnpm install
pnpm dev:demo            # run the demo app under /dual-track-player/
pnpm build:demo          # production build of apps/demo -> apps/demo/dist
pnpm test:e2e            # build + Playwright e2e in real Chrome
pnpm media:demo          # regenerate synthetic media (macOS + Swift + ffmpeg; see apps/demo/README.md)
pnpm test                # vitest across all packages
pnpm typecheck           # tsc --noEmit across all packages
pnpm lint                # oxlint across the repo
pnpm check:boundary      # the kernel stays free of app-level imports and business identifiers
pnpm check:sanitize      # repo-wide guard: legacy product names never appear in plaintext
pnpm check               # lint + boundary + sanitize + typecheck + test
node --test docs/architecture/drawing.test.mjs   # architecture diagram tests (node + ffmpeg; also run in CI; check-page/render also need Chrome — see docs/architecture/README.md)
```

Run checks before pushing via [.agents/skills/pre-push-checks](.agents/skills/pre-push-checks/SKILL.md); report only the commands you ran.

## Conventions

- The kernel package is `dual-track-player`; ESM everywhere (`"type": "module"`). The kernel has **zero runtime dependencies** (`react` is an optional peer).
- **TypeScript strict everywhere.** `packages/player` compiles with `strict`, `noUnusedLocals`, `noUnusedParameters` and `erasableSyntaxOnly`; `apps/demo` extends `tsconfig.base.json` (`strict`, `noImplicitAny`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, with the last two off because it compiles the frozen kernel source). No `any` without an explaining comment.
- **The master is the single source of truth for time and status.** Media element events flow into the core; only the core writes state; UI only reads a snapshot and dispatches commands. Follower events never write `status`, `currentTime`, or `blocked` — they only feed health (`drift`, `followerBuffering`, `followerError`) and alignment.
- **Transport rules stay pure.** Follower alignment decisions live in `packages/player/src/media/follower-sync.ts` (`planFollowerSync`); the group only reads elements into a snapshot and applies the returned command. No trigger may ever seek the master.
- **`follower-canplay` never aligns.** Writing `currentTime` from a `canplay` handler starts a seek that fires the next `canplay` — an endless seek loop. Only explicit sync points, playback-recovery frames, and guarded forced alignment may seek the follower.
- **The kernel stays domain-free.** No app imports, no backend field names, no UI/copy — `pnpm check:boundary` enforces it.
- **Legacy product names never appear in plaintext.** Both guards store them base64-encoded (decoded at runtime); `pnpm check:sanitize` scans every non-ignored text file (tracked or untracked).
- **One home per fact.** A decision lives once — in a doc or an Agent Note; elsewhere link, don't restate. Non-trivial changes carry an **Agent Note** in the same change ([.agents/notes/README.md](.agents/notes/README.md)).
- Files end with exactly one trailing newline.

## Agent Notes

A non-trivial change (new behavior, API shape, closed decision) requires an Agent Note in `.agents/notes/` committed in the same change. Put the `why` and what was given up there. Archived notes are frozen history — never edit.

## Editing these instructions

Keep each rule self-contained and link the doc that owns the detail. Condense when the meaning survives.
