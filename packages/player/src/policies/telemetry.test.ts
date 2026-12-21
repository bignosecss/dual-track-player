import { describe, expect, it } from "vitest"
import { createPlayer } from "../core/player"
import { createFakeAdapter, flushMediaEvents } from "../testing/fake-adapter"
import type { PlayerItem } from "../types"
import { attachTelemetryPolicy } from "./telemetry"

const dualItem: PlayerItem = {
  id: "item-1",
  variants: [
    {
      id: "complete",
      available: true,
      tracks: [
        { src: "a.mp3", kind: "audio" },
        { src: "v.mp4", kind: "visual", loop: true },
      ],
    },
  ],
  defaultVariant: "complete",
}

/**
 * 卡顿按主/从分开计：`bufferCount` 是"播放真的停了"（主时钟），
 * follower 的卡顿只是"画面跟不上"。事件里只有轨的 kind，主从关系读装载后的快照。
 */
describe("attachTelemetryPolicy：卡顿归因", () => {
  it("master 的卡顿进 bufferCount，follower 的进 followerBufferCount", async () => {
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    const player = createPlayer({
      adapters: { visual, audio },
      heartbeatMs: 0,
    })
    const telemetry = attachTelemetryPolicy(player)

    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    visual.emitWaiting()
    expect(telemetry.stats().followerBufferCount).toBe(1)
    expect(telemetry.stats().bufferCount).toBe(0)

    audio.emitWaiting()
    expect(telemetry.stats().bufferCount).toBe(1)
    expect(telemetry.stats().followerBufferCount).toBe(1)

    telemetry.detach()
    player.destroy()
  })
})

/**
 * 完整版里 master/follower 各发一次 play/pause；统计的是"播放会话"，
 * 不是元素级事件，所以只认 master。
 */
describe("attachTelemetryPolicy：播放/暂停按会话计", () => {
  it("master 与 follower 都发事件时，playCount/pauseCount 各只加 1", async () => {
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    const player = createPlayer({
      adapters: { visual, audio },
      heartbeatMs: 0,
    })
    const telemetry = attachTelemetryPolicy(player)

    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    // 事件流里确实有两条 play（master + follower），统计只算一次。
    expect(telemetry.stats().playCount).toBe(1)

    player.dispatch({ type: "pause" })
    expect(telemetry.stats().pauseCount).toBe(1)

    telemetry.detach()
    player.destroy()
  })
})
