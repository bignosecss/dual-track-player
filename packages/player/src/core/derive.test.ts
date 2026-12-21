import { describe, expect, it } from "vitest"
import type { PlayerVariant, VolumeLevel } from "../types"
import {
  clamp,
  classifyMediaError,
  classifyPlayRejection,
  mapFollowerPosition,
  normalizeDrift,
  resolveVariantPosition,
  statusOf,
  volumeLevelOf,
} from "./derive"

const edited: PlayerVariant = {
  id: "edited",
  available: true,
  tracks: [],
  timeline: { offset: 5 },
}
const complete: PlayerVariant = {
  id: "complete",
  available: true,
  tracks: [],
  timeline: { offset: 0 },
}

describe("volumeLevelOf：volume+muted → UI 档位（翻译表）", () => {
  const cases: Array<{
    volume: number
    muted: boolean
    expected: VolumeLevel
  }> = [
    { volume: 1, muted: false, expected: "high" },
    { volume: 0.75, muted: false, expected: "high" },
    { volume: 0.6, muted: false, expected: "medium" },
    { volume: 0.5, muted: false, expected: "medium" },
    { volume: 0.3, muted: false, expected: "low" },
    { volume: 0, muted: false, expected: "off" },
    { volume: 1, muted: true, expected: "off" },
  ]
  for (const { volume, muted, expected } of cases) {
    it(`volume=${volume} muted=${muted} → ${expected}`, () => {
      expect(volumeLevelOf(volume, muted)).toBe(expected)
    })
  }
})

describe("媒体错误归类", () => {
  it("HTMLMediaElement.error.code → code", () => {
    expect(classifyMediaError({ code: 2 })).toBe("network")
    expect(classifyMediaError({ code: 3 })).toBe("decode")
    expect(classifyMediaError({ code: 4 })).toBe("source-not-supported")
    expect(classifyMediaError({ code: 1 })).toBe("unknown")
    expect(classifyMediaError(null)).toBe("unknown")
  })

  it("play() 被拒：NotAllowedError → autoplay-blocked，AbortError → superseded（被自己打断），其余 → failed", () => {
    const blocked = new Error("nope")
    blocked.name = "NotAllowedError"
    const aborted = new Error(
      "The play() request was interrupted by a call to pause()",
    )
    aborted.name = "AbortError"
    expect(classifyPlayRejection(blocked)).toBe("autoplay-blocked")
    expect(classifyPlayRejection(aborted)).toBe("superseded")
    expect(classifyPlayRejection(new Error("boom"))).toBe("failed")
    expect(classifyPlayRejection(null)).toBe("failed")
  })
})

describe("resolveVariantPosition：变体切换的位置映射策略", () => {
  it("reset（默认）：一律从 0 开始，与现状一致", () => {
    expect(
      resolveVariantPosition({
        policy: { mode: "reset" },
        from: edited,
        to: complete,
        position: 20,
      }),
    ).toBe(0)
  })

  it("identity：位置数字不变", () => {
    expect(
      resolveVariantPosition({
        policy: { mode: "identity" },
        from: edited,
        to: complete,
        position: 20,
      }),
    ).toBe(20)
  })

  it("offsetMap：按作品全局时间轴换算（edited 的 20s = 全局 25s = complete 的 25s）", () => {
    expect(
      resolveVariantPosition({
        policy: { mode: "offsetMap" },
        from: edited,
        to: complete,
        position: 20,
      }),
    ).toBe(25)
  })

  it("offsetMap：任一变体缺 offset 时退化为 reset（宁可从头播，也不落到错误位置）", () => {
    const noOffset: PlayerVariant = {
      id: "x",
      available: true,
      tracks: [],
    }
    expect(
      resolveVariantPosition({
        policy: { mode: "offsetMap" },
        from: edited,
        to: noOffset,
        position: 20,
      }),
    ).toBe(0)
    expect(
      resolveVariantPosition({
        policy: { mode: "offsetMap" },
        from: null,
        to: complete,
        position: 20,
      }),
    ).toBe(0)
  })

  it("位置无效/为 0 时一律 0", () => {
    expect(
      resolveVariantPosition({
        policy: { mode: "identity" },
        from: edited,
        to: complete,
        position: Number.NaN,
      }),
    ).toBe(0)
    expect(
      resolveVariantPosition({
        policy: { mode: "offsetMap" },
        from: edited,
        to: complete,
        position: 0,
      }),
    ).toBe(0)
  })
})

describe("mapFollowerPosition / normalizeDrift", () => {
  it("循环 follower 按 master 位置取模（与现状 time % videoDuration 一致）", () => {
    expect(mapFollowerPosition(10, 4, true)).toBe(2)
    expect(mapFollowerPosition(2, 4, true)).toBe(2)
    expect(mapFollowerPosition(0, 4, true)).toBe(0)
  })

  it("非循环 follower 直接用 master 位置", () => {
    expect(mapFollowerPosition(10, 4, false)).toBe(10)
  })

  it("时长未知时退回 0，不抛错", () => {
    expect(mapFollowerPosition(10, Number.NaN, true)).toBe(0)
  })

  it("drift 归一化到 ±period/2", () => {
    expect(normalizeDrift(3.5, 4)).toBeCloseTo(-0.5)
    expect(normalizeDrift(0.5, 4)).toBeCloseTo(0.5)
    expect(normalizeDrift(Number.NaN, 4)).toBe(0)
  })
})

describe("statusOf：status 的唯一派生规则", () => {
  const base = {
    hasItem: true,
    hasVariant: true,
    hasError: false,
    masterReady: true,
    hasPendingVariant: false,
    ended: false,
    intent: "play" as const,
    masterPaused: false,
    hasPlayed: true,
  }

  it("无条目/无变体 → idle", () => {
    expect(statusOf({ ...base, hasItem: false })).toBe("idle")
    expect(statusOf({ ...base, hasVariant: false })).toBe("idle")
  })

  it("错误优先于一切", () => {
    expect(statusOf({ ...base, hasError: true })).toBe("error")
  })

  it("未就绪 → loading；但变体切换中（hasPendingVariant）不回到 loading", () => {
    expect(statusOf({ ...base, masterReady: false })).toBe("loading")
    expect(
      statusOf({ ...base, masterReady: false, hasPendingVariant: true }),
    ).toBe("playing")
  })

  it("ended 优先于 playing", () => {
    expect(statusOf({ ...base, ended: true })).toBe("ended")
  })

  it("意图为 play 且未被暂停 → playing；否则未播过是 ready，播过是 paused", () => {
    expect(statusOf(base)).toBe("playing")
    expect(statusOf({ ...base, masterPaused: true })).toBe("paused")
    expect(statusOf({ ...base, masterPaused: true, hasPlayed: false })).toBe(
      "ready",
    )
    expect(statusOf({ ...base, intent: "pause", hasPlayed: false })).toBe(
      "ready",
    )
  })
})

describe("clamp", () => {
  it("夹取并容错非有限值", () => {
    expect(clamp(5, 0, 1)).toBe(1)
    expect(clamp(-5, 0, 1)).toBe(0)
    expect(clamp(Number.NaN, 0, 1)).toBe(0)
  })
})
