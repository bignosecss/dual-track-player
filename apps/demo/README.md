# demo (placeholder)

The sanitized demo app lives here. It is built on `dual-track-player` with synthetic media only — no third-party footage or audio:

- **complete variant** — a synthesized audio track as the master clock plus a short looping visual track (a frame/timecode readout so drift is visible to the naked eye);
- **edited variant** — one video track as master, to show master election switching;
- **debug panel** — live snapshot, `drift`, `followerSettling`, event stream, plus buttons to stall the master or the follower on demand.

Status: not built yet (milestone M3). The kernel in `packages/player` is the current deliverable.
