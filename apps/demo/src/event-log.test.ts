import { describe, expect, it } from "vitest"
import type {
  PlayerEvent,
  PlayerEventRecord,
  PlayerSnapshot,
} from "dual-track-player"
import {
  EVENT_STREAM_CAPACITY,
  appendEventRow,
  createEventRow,
  describePlayerEvent,
  resolveEventRole,
  type EventLogRow,
} from "./event-log"

function makeSnapshot(overrides: Partial<PlayerSnapshot> = {}): PlayerSnapshot {
  return {
    itemId: "demo",
    status: "playing",
    buffering: false,
    seeking: false,
    scrubbing: false,
    blocked: false,
    currentTime: 10,
    duration: 60,
    buffered: [],
    seekable: [0, 60],
    playbackRate: 1,
    volume: 1,
    muted: false,
    volumeLevel: "high",
    variant: "complete",
    pendingVariant: null,
    variants: [],
    aspectRatio: 16 / 9,
    textTracks: [],
    textTrackEnabled: true,
    activeCue: null,
    fullscreen: { active: false, available: false },
    pictureInPicture: { active: false, available: false },
    error: null,
    group: {
      master: "audio",
      follower: "visual",
      drift: 0,
      followerReady: true,
      followerError: null,
      followerBuffering: false,
      followerSettling: false,
    },
    ...overrides,
  }
}

function makeRecord(event: PlayerEvent): PlayerEventRecord {
  return { at: 1_234, context: {}, event }
}

describe("event log", () => {
  it("maps media roles to master/follower for the active election", () => {
    const complete = makeSnapshot()
    expect(
      resolveEventRole(
        { type: "playing", role: "audio", position: 0, variant: "complete" },
        complete,
      ),
    ).toBe("master")
    expect(
      resolveEventRole(
        { type: "waiting", role: "visual", position: 0, variant: "complete" },
        complete,
      ),
    ).toBe("follower")

    const edited = makeSnapshot({
      variant: "edited",
      group: {
        master: "visual",
        follower: null,
        drift: 0,
        followerReady: true,
        followerError: null,
        followerBuffering: false,
        followerSettling: false,
      },
    })
    expect(
      resolveEventRole(
        { type: "playing", role: "visual", position: 0, variant: "edited" },
        edited,
      ),
    ).toBe("master")
    expect(
      resolveEventRole(
        { type: "sourcechange", itemId: "demo", variant: "edited", playedMs: 0 },
        edited,
      ),
    ).toBe("")
  })

  it("keeps newest rows first and enforces a capacity", () => {
    const makeRow = (id: number): EventLogRow => ({
      id,
      at: id,
      type: "playing",
      role: "master",
      detail: `row-${id}`,
    })
    let rows: EventLogRow[] = []
    for (let id = 1; id <= 5; id += 1) {
      rows = appendEventRow(rows, makeRow(id), 3)
    }
    expect(rows.map((row) => row.id)).toEqual([5, 4, 3])
    expect(appendEventRow(rows, makeRow(6), 0)).toEqual([])
    expect(appendEventRow([], makeRow(1))).toHaveLength(1)
    expect(EVENT_STREAM_CAPACITY).toBe(80)
  })

  it("describes every player event type with its key fields", () => {
    const samples: Array<[PlayerEvent, string]> = [
      [
        { type: "sourcechange", itemId: "demo", variant: "complete", playedMs: 0 },
        "variant=complete",
      ],
      [
        { type: "playing", role: "audio", position: 1.25, variant: "complete" },
        "role=audio",
      ],
      [
        { type: "waiting", role: "visual", position: 2.5, variant: "complete" },
        "position=2.500s",
      ],
      [
        { type: "seeking", from: 0, to: 10, variant: "complete" },
        "0.000s → 10.000s",
      ],
      [
        { type: "seeked", from: 0, to: 10, variant: "complete" },
        "variant=complete",
      ],
      [
        { type: "variantchange", from: "complete", to: "edited", position: 0 },
        "complete → edited",
      ],
      [{ type: "ratechange", value: 1.5 }, "playbackRate=1.50"],
      [{ type: "volumechange", volume: 0.5, muted: true }, "muted=true"],
      [{ type: "texttrackchange", enabled: false }, "enabled=false"],
      [{ type: "blocked", position: 0, variant: "complete" }, "autoplay blocked"],
      [
        {
          type: "error",
          code: "decode",
          role: "visual",
          position: 0,
          variant: "complete",
          message: "bad frame",
        },
        "bad frame",
      ],
      [{ type: "ended", position: 60, variant: "complete" }, "position=60.000s"],
      [
        { type: "resync", drift: -0.12, corrected: 0.12, variant: "complete" },
        "drift=-0.120s",
      ],
      [
        {
          type: "heartbeat",
          position: 10,
          duration: 60,
          playedMs: 10000,
          variant: "complete",
        },
        "playedMs=10000",
      ],
    ]
    for (const [event, expected] of samples) {
      expect(describePlayerEvent(event)).toContain(expected)
    }
  })

  it("builds rows from event records", () => {
    const row = createEventRow(
      makeRecord({
        type: "waiting",
        role: "visual",
        position: 3.2,
        variant: "complete",
      }),
      makeSnapshot(),
      7,
    )
    expect(row).toMatchObject({
      id: 7,
      at: 1_234,
      type: "waiting",
      role: "follower",
    })
    expect(row.detail).toContain("position=3.200s")
  })
})
