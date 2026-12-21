import { describe, expect, it } from "vitest"
import { resolveBufferingDisplay } from "./display"

function snapshot(
  status: "playing" | "paused" | "ready",
  buffering: boolean,
  pendingVariant: string | null = null,
) {
  return { status, buffering, pendingVariant }
}

describe("resolveBufferingDisplay", () => {
  it("shows the kernel bit while playing", () => {
    expect(resolveBufferingDisplay(snapshot("playing", true))).toEqual({
      value: true,
      masked: false,
      hint: "master 卡顿",
    })
    expect(resolveBufferingDisplay(snapshot("playing", false))).toEqual({
      value: false,
      masked: false,
      hint: "master 卡顿",
    })
  })

  it("masks a stale kernel bit while paused without a pending switch", () => {
    expect(resolveBufferingDisplay(snapshot("paused", true))).toEqual({
      value: false,
      masked: true,
      hint: "暂停时按显示语义掩码",
    })
  })

  it("does not mark a paused transport without a kernel bit as masked", () => {
    expect(resolveBufferingDisplay(snapshot("paused", false))).toEqual({
      value: false,
      masked: false,
      hint: "master 卡顿",
    })
  })

  it("keeps the kernel bit visible while a variant switch is pending from paused", () => {
    expect(resolveBufferingDisplay(snapshot("paused", true, "edited"))).toEqual({
      value: true,
      masked: false,
      hint: "切换新版本中",
    })
    expect(resolveBufferingDisplay(snapshot("paused", false, "edited"))).toEqual({
      value: false,
      masked: false,
      hint: "切换新版本中",
    })
  })

  it("never masks while ready, with or without a pending switch", () => {
    expect(resolveBufferingDisplay(snapshot("ready", true))).toEqual({
      value: true,
      masked: false,
      hint: "master 卡顿",
    })
    expect(resolveBufferingDisplay(snapshot("ready", true, "complete"))).toEqual({
      value: true,
      masked: false,
      hint: "切换新版本中",
    })
  })
})
