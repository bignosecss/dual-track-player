# code-review

An independent read of a change before merge. The reviewer has not seen the author's reasoning, so it must stand on the code, the PR description, and the Agent Note.

## The author provides

- A PR description naming the behavior change, its scope, and anything deliberately out of scope.
- The Agent Note (for non-trivial changes) with the decision and its verify step.
- Which pre-push checks were run.

## What to evaluate

**Architecture boundary (hard rules)**

- `packages/player/src` imports nothing from an app or a sibling package: no `@/`, no relative path that escapes the package, no react-query / i18n / firebase / zustand / next.
- `packages/player/package.json` has no runtime dependencies; `react` is an optional peer only.
- No backend field names or business identifiers enter the kernel — `pnpm check:boundary` passes.
- The UI never touches media elements to mutate them: elements are written only by `MediaGroup`, and commands are the only write path from UI.
- Follower events never write `status`, `currentTime`, `blocked`, or top-level `error` — they only feed health (`drift`, `followerBuffering`, `followerError`) and alignment.
- `planFollowerSync` stays pure; no trigger may seek the master; `follower-canplay` returns no command.

**State/command contract**

- Every command has an applying branch; snapshot fields are derived from master readings plus machine state (no second source of truth); `status` is computed by `statusOf` only; notifications happen after state changes.

**Independently usable**

- The three export surfaces (`dual-track-player`, `/react`, `/testing`) stay separable: the core has zero runtime deps, `/react` is optional, `/testing` works in a plain node environment.

**Types & safety**

- `strict` passes; any `any` has an explaining comment.
- No swallowed errors without naming what they catch.

**Tests & docs**

- New behavior has a test (unit for the core, property test when a rule is a decision over a state space, render test for a component).
- A new or changed invariant is registered in `src/testing/invariants/registry.ts` and `INVARIANTS.md` is regenerated with `invariants:write`.
- A non-trivial change carries an Agent Note and, where relevant, a doc update — with one home per fact.

## Verdict

Return: `approve`, `request changes` (with the concrete reason and the specific file/line), or `block` (for an architecture-boundary violation). Be specific; do not give style nits that are not rules.
