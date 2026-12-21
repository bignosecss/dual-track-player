import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  planFollowerSync,
  type FollowerSyncSnapshot,
  type FollowerSyncTrigger,
} from "./follower-sync";

/**
 * Property tests for the complete-rendition transport sync rules.
 *
 * The headline regression is the follower seek loop: aligning the follower in
 * response to its own `canplay` starts a seek that produces another `canplay`,
 * freezing the picture while the audio master keeps playing. These properties
 * pin that and the surrounding transport invariants over generated states.
 *
 * Expected values below are computed independently of the production helpers
 * (literal 0.15 s / 0.05 s thresholds and a local cyclic-distance formula), so
 * the properties check behaviour rather than restating the implementation.
 */

const finiteTime = fc.double({ min: 0, max: 10_000, noNaN: true, noDefaultInfinity: true });
const finiteDuration = fc.double({
  min: 0.1,
  max: 1_800,
  noNaN: true,
  noDefaultInfinity: true,
});

const arbSnapshot: fc.Arbitrary<FollowerSyncSnapshot> = fc.record({
  masterTime: finiteTime,
  masterPaused: fc.boolean(),
  followerTime: finiteTime,
  followerDuration: finiteDuration,
  followerPaused: fc.boolean(),
  followerSeeking: fc.boolean(),
  followerReadyState: fc.integer({ min: 0, max: 4 }),
  followerStarted: fc.boolean(),
  followerSettling: fc.boolean(),
});

function playingSnapshot(
  masterTime: number,
  followerTime: number,
  followerDuration: number,
  overrides: Partial<FollowerSyncSnapshot> = {},
): FollowerSyncSnapshot {
  return {
    masterTime,
    masterPaused: false,
    followerTime,
    followerDuration,
    followerPaused: false,
    followerSeeking: false,
    followerReadyState: 4,
    followerStarted: true,
    followerSettling: false,
    ...overrides,
  };
}

/** Independent loop-aware target: master modulo the looping visual clip. */
function loopTarget(masterTime: number, duration: number): number {
  if (!Number.isFinite(masterTime) || masterTime <= 0) return 0;
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  return masterTime % duration;
}

/** Independent shortest signed distance on a looping timeline. */
function cyclicDistance(current: number, target: number, duration: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(target)) return Number.NaN;
  let drift = current - target;
  if (Number.isFinite(duration) && duration > 0) {
    const half = duration / 2;
    drift = ((drift % duration) + duration) % duration;
    if (drift > half) drift -= duration;
  }
  return drift;
}

const PROPERTY_OPTIONS = { numRuns: 120, seed: 20261206 } as const;

function assertProperty(property: fc.IProperty<unknown>): void {
  fc.assert(property, PROPERTY_OPTIONS);
}

function driftOf(snapshot: FollowerSyncSnapshot): number {
  const target = loopTarget(snapshot.masterTime, snapshot.followerDuration);
  return Math.abs(cyclicDistance(snapshot.followerTime, target, snapshot.followerDuration));
}

describe("complete-rendition follower sync (properties)", () => {
  it("never emits a command for follower canplay (the seek/canplay loop guard)", () => {
    assertProperty(
      fc.property(arbSnapshot, (snapshot) => {
        expect(planFollowerSync("follower-canplay", snapshot)).toEqual({ action: "none" });
      }),
    );
  });

  it("passive follower-playing aligns only when guards pass and drift reaches 150 ms", () => {
    assertProperty(
      fc.property(arbSnapshot, (snapshot) => {
        const command = planFollowerSync("follower-playing", snapshot);
        const eligible =
          snapshot.followerStarted &&
          !snapshot.followerSettling &&
          !snapshot.masterPaused &&
          !snapshot.followerPaused &&
          !snapshot.followerSeeking &&
          snapshot.followerReadyState >= 3;
        if (!eligible) {
          expect(command).toEqual({ action: "none" });
          return;
        }
        const target = loopTarget(snapshot.masterTime, snapshot.followerDuration);
        const drift = driftOf(snapshot);
        if (drift >= 0.15) {
          expect(command.action).toBe("seek");
          if (command.action === "seek") expect(command.time).toBeCloseTo(target, 9);
        } else {
          expect(command).toEqual({ action: "none" });
        }
      }),
    );
  });

  it("suppresses passive realignment while a commanded seek is settling", () => {
    assertProperty(
      fc.property(arbSnapshot, (snapshot) => {
        const settling: FollowerSyncSnapshot = { ...snapshot, followerSettling: true };
        expect(planFollowerSync("follower-playing", settling)).toEqual({ action: "none" });
        if (snapshot.followerStarted && !snapshot.followerPaused) {
          // Running master recovery (`start` passive branch) must not re-arm.
          expect(planFollowerSync("start", settling)).toEqual({ action: "none" });
        }
      }),
    );
  });

  it("a slow seek skips only its first recovery frame; a later stall recovery can realign", () => {
    assertProperty(
      fc.property(
        finiteDuration,
        finiteTime,
        fc.double({ min: 0.2, max: 5, noNaN: true, noDefaultInfinity: true }),
        (duration, start, latency) => {
          const initial = playingSnapshot(start, (start + duration * 0.37) % duration, duration);
          const forced = planFollowerSync("seek", initial);
          const landed = forced.action === "seek" ? forced.time : initial.followerTime;
          const masterNow = start + latency;

          // The commanded seek finished after `latency`: the master moved on
          // while the follower landed on the old target. The first frame after
          // the seek is consumed by `settling` and must not seek again.
          const settling = playingSnapshot(masterNow, landed, duration, {
            followerSettling: true,
          });
          expect(planFollowerSync("follower-playing", settling)).toEqual({ action: "none" });

          // Once settled, a genuine stall recovery is free to realign.
          const settled = { ...settling, followerSettling: false };
          const target = loopTarget(masterNow, duration);
          const drift = Math.abs(cyclicDistance(landed, target, duration));
          const command = planFollowerSync("follower-playing", settled);
          if (drift >= 0.15) {
            expect(command.action).toBe("seek");
            if (command.action === "seek") expect(command.time).toBeCloseTo(target, 9);
          } else {
            expect(command).toEqual({ action: "none" });
          }
        },
      ),
    );
  });

  it("is invariant across whole loop periods and skips aligned forced seeks even while seeking", () => {
    assertProperty(
      fc.property(
        finiteDuration,
        fc.double({ min: 0, max: 300, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 0, max: 20 }),
        fc.double({ min: 0, max: 0.02, noNaN: true, noDefaultInfinity: true }),
        (duration, baseTime, laps, acrossWrap) => {
          const masterTime = baseTime + laps * duration;
          const target = loopTarget(masterTime, duration);
          // The follower sits just on the far side of the loop wrap.
          const followerTime = (target - acrossWrap + duration) % duration;
          const snapshot = playingSnapshot(masterTime, followerTime, duration);

          expect(planFollowerSync("follower-playing", snapshot)).toEqual({ action: "none" });
          expect(planFollowerSync("seek", snapshot)).toEqual({ action: "none" });
          expect(planFollowerSync("seek", { ...snapshot, followerSeeking: true })).toEqual({
            action: "none",
          });

          // Whole loop periods map to the same cyclic position (allow for
          // floating-point modulo around the wrap boundary).
          const shifted = loopTarget(masterTime + 3 * duration, duration);
          expect(Math.abs(cyclicDistance(shifted, target, duration))).toBeLessThan(1e-6);
        },
      ),
    );
  });

  it("forced alignment skips aligned followers and emits in-range loop targets otherwise", () => {
    assertProperty(
      fc.property(
        arbSnapshot,
        fc.constantFrom<FollowerSyncTrigger>("seek", "follower-loadedmetadata"),
        (snapshot, trigger) => {
          const command = planFollowerSync(trigger, snapshot);
          const target = loopTarget(snapshot.masterTime, snapshot.followerDuration);
          const aligned = driftOf(snapshot) < 0.05;
          if (aligned) {
            expect(command).toEqual({ action: "none" });
            return;
          }
          expect(command.action).toBe("seek");
          if (command.action === "seek") {
            expect(command.time).toBeGreaterThanOrEqual(0);
            expect(command.time).toBeLessThan(snapshot.followerDuration);
            expect(command.time).toBeCloseTo(target, 9);
          }
        },
      ),
    );
  });

  it("start force-aligns a fresh or paused follower and passively checks a running one", () => {
    assertProperty(
      fc.property(arbSnapshot, (snapshot) => {
        const command = planFollowerSync("start", snapshot);
        const target = loopTarget(snapshot.masterTime, snapshot.followerDuration);
        const starting = !snapshot.followerStarted || snapshot.followerPaused;
        if (starting) {
          if (driftOf(snapshot) < 0.05) {
            expect(command).toEqual({ action: "none" });
          } else {
            expect(command.action).toBe("seek");
            if (command.action === "seek") expect(command.time).toBeCloseTo(target, 9);
          }
          return;
        }
        const eligible =
          !snapshot.followerSettling &&
          !snapshot.masterPaused &&
          !snapshot.followerPaused &&
          !snapshot.followerSeeking &&
          snapshot.followerReadyState >= 3;
        if (!eligible) {
          expect(command).toEqual({ action: "none" });
          return;
        }
        if (driftOf(snapshot) >= 0.15) {
          expect(command.action).toBe("seek");
          if (command.action === "seek") expect(command.time).toBeCloseTo(target, 9);
        } else {
          expect(command).toEqual({ action: "none" });
        }
      }),
    );
  });

  it("matched playback advancement inside the tolerance never emits corrective seeks", () => {
    const step = fc.double({ min: 0, max: 0.5, noNaN: true, noDefaultInfinity: true });
    assertProperty(
      fc.property(
        finiteDuration,
        fc.double({ min: 0, max: 300, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 0.1, noNaN: true, noDefaultInfinity: true }),
        fc.array(step, { maxLength: 60 }),
        (duration, start, lag, steps) => {
          let master = start;
          let follower = (loopTarget(start, duration) - lag + duration) % duration;
          for (const delta of steps) {
            master += delta;
            follower = (follower + delta) % duration;
            const drift = Math.abs(
              cyclicDistance(follower, loopTarget(master, duration), duration),
            );
            expect(drift).toBeLessThan(0.15);
            expect(
              planFollowerSync("follower-playing", playingSnapshot(master, follower, duration)),
            ).toEqual({ action: "none" });
          }
        },
      ),
    );
  });

  it("interleaving canplay bursts with master progress cannot drive the follower seek loop", () => {
    assertProperty(
      fc.property(
        finiteDuration,
        finiteTime,
        fc.array(fc.double({ min: 0, max: 0.25, noNaN: true, noDefaultInfinity: true }), {
          minLength: 1,
          maxLength: 30,
        }),
        (duration, startMaster, deltas) => {
          let master = startMaster;
          let follower = loopTarget(startMaster, duration);
          for (const delta of deltas) {
            master += delta;
            follower = (follower + delta) % duration;
            for (let burst = 0; burst < 5; burst += 1) {
              expect(
                planFollowerSync("follower-canplay", playingSnapshot(master, follower, duration)),
              ).toEqual({ action: "none" });
            }
          }
        },
      ),
    );
  });

  it("handles non-finite, infinite and non-positive inputs without emitting NaN targets", () => {
    const oddNumbers = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -1,
      0.0001,
    ];
    assertProperty(
      fc.property(
        fc.constantFrom(...oddNumbers),
        fc.constantFrom(...oddNumbers),
        fc.constantFrom(...oddNumbers),
        fc.constantFrom<FollowerSyncTrigger>(
          "start",
          "follower-playing",
          "seek",
          "follower-loadedmetadata",
          "follower-canplay",
        ),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (
          masterTime,
          followerTime,
          followerDuration,
          trigger,
          followerStarted,
          followerPaused,
          followerSettling,
        ) => {
          const snapshot: FollowerSyncSnapshot = {
            masterTime,
            masterPaused: false,
            followerTime,
            followerDuration,
            followerPaused,
            followerSeeking: false,
            followerReadyState: 4,
            followerStarted,
            followerSettling,
          };
          const command = planFollowerSync(trigger, snapshot);
          const invalidDuration = !Number.isFinite(followerDuration) || followerDuration <= 0;
          if (invalidDuration) {
            expect(command).toEqual({ action: "none" });
          } else if (command.action === "seek") {
            expect(Number.isFinite(command.time)).toBe(true);
            expect(command.time).toBeGreaterThanOrEqual(0);
          }
        },
      ),
    );
  });
});
