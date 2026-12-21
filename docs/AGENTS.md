# AGENTS.md — The documentation standard

Classify every in-scope document as a **tutorial** or a **reference**. Tutorials follow an ordered path to an outcome and introduce only what each step needs; references define a lookup scope and current behavior without a teaching sequence. Separate substantial tutorial and reference content; label a section when either part is small.

## One home per fact

Each fact has one home; elsewhere, link there.

| Tier | Job |
|---|---|
| Root `AGENTS.md` | Standing orders an agent needs every session, one to three lines each, linking its home |
| `docs/design/kernel.md` | The kernel's design: layering, the source of truth, the transport protocol, the follower sync rules, the edge cases that shaped it |
| `docs/architecture.md` | The ordered map of this repository — layers, packages, where each rule lives |
| `.agents/notes/` | Active decision records: the why and what was given up; `implemented/` notes describe shipped reality in present tense |
| `packages/player/README.md` | The kernel contract: boundary, export surfaces, commands, invariants, limitations |
| `packages/player/INVARIANTS.md` | The generated, single list of assertable properties (do not edit by hand) |
| `apps/demo/README.md` | The demo contract: synthetic media, fault injection, metrics/testids, e2e cases |
| `docs/articles/dual-track-playback.md` | The deep-dive article: the transport-sync reframing, the incident, the property tests, the limits |
| `docs/architecture/README.md` | The living architecture diagram: part → module map, beats, tokens, regenerate commands |

## Writing rules

- **Document current state, not change history.** Avoid "previously/now/no longer", PRs, and commits in durable prose; put change stories in commits, PRs, or Agent Notes.
- **Every non-trivial change includes an Agent Note** in the same change ([scope](../.agents/notes/README.md)).
- **One physical line per paragraph** (soft-wrap). Code blocks, tables, and lists keep their formatting.
- Link to an owning doc rather than restating its detail.
