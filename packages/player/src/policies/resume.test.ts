import { describe, expect, it } from "vitest"
import { createPlayer } from "../core/player"
import { createFakeAdapter, flushMediaEvents } from "../testing/fake-adapter"
import type { Player, PlayerItem } from "../types"
import { attachResumePolicy, createMemoryResumeStorage } from "./resume"

const itemA: PlayerItem = {
  id: "A",
  variants: [
    {
      id: "edited",
      available: true,
      tracks: [{ src: "a-edited.mp4", kind: "visual" }],
    },
    {
      id: "complete",
      available: true,
      tracks: [
        { src: "a-full.mp3", kind: "audio" },
        { src: "a-edited.mp4", kind: "visual", loop: true },
      ],
    },
  ],
  defaultVariant: "edited",
}

const itemB: PlayerItem = {
  id: "B",
  variants: [
    {
      id: "edited",
      available: true,
      tracks: [{ src: "b-edited.mp4", kind: "visual" }],
    },
  ],
  defaultVariant: "edited",
}

function setup() {
  const visual = createFakeAdapter({ duration: 30 })
  const audio = createFakeAdapter({ duration: 60 })
  const player: Player = createPlayer({
    adapters: { visual, audio },
    now: () => 0,
  })
  const storage = createMemoryResumeStorage()
  const handle = attachResumePolicy(player, { storage })
  return { player, visual, audio, storage, handle }
}

async function startPlaying(visual: { emitReady: () => void }): Promise<void> {
  visual.emitReady()
  await flushMediaEvents()
}

describe("resume 策略", () => {
  it("暂停时捕获位置；同一视频同一版本再次装载就续播", async () => {
    const { player, visual, storage } = setup()
    player.dispatch({ type: "load", item: itemA })
    await startPlaying(visual)

    visual.currentTime = 8
    player.dispatch({ type: "pause" })
    expect(storage.get("A::edited")).toBe(8)

    player.dispatch({ type: "load", item: itemA })
    expect(visual.currentTime).toBe(8)
  })

  it("切到别的视频再切回来：位置在 metadata 就绪后才落位", async () => {
    const { player, visual } = setup()
    player.dispatch({ type: "load", item: itemA })
    await startPlaying(visual)
    visual.currentTime = 8
    player.dispatch({ type: "pause" })

    player.dispatch({ type: "load", item: itemB })
    expect(visual.src).toBe("b-edited.mp4")
    await startPlaying(visual)
    expect(visual.currentTime).toBe(0)

    player.dispatch({ type: "load", item: itemA })
    visual.emitReady()
    expect(visual.currentTime).toBe(8)
  })

  it("游标按 (条目, 版本) 隔离：另一版本不续播", async () => {
    const { player, audio, storage } = setup()
    storage.set("A::edited", 8)

    player.dispatch({ type: "load", item: itemA, variant: "complete" })
    audio.emitReady()
    expect(audio.currentTime).toBe(0)
  })

  it("进度 ≥95% 视为看完：清除游标而不是续播到结尾", async () => {
    const { player, visual, storage } = setup()
    player.dispatch({ type: "load", item: itemA })
    await startPlaying(visual)

    visual.currentTime = 29.5 // duration 30 → ≥ 95%
    player.dispatch({ type: "pause" })
    expect(storage.get("A::edited")).toBeNull()
  })

  it("不足 minPosition（1s）不记：刚打开还没真正观看", async () => {
    const { player, visual, storage } = setup()
    player.dispatch({ type: "load", item: itemA })
    await startPlaying(visual)

    visual.currentTime = 0.4
    player.dispatch({ type: "pause" })
    expect(storage.get("A::edited")).toBeNull()
  })

  it("capture() 可被应用主动调用（卸载/最小化前）", async () => {
    const { player, visual, storage, handle } = setup()
    player.dispatch({ type: "load", item: itemA })
    await startPlaying(visual)

    visual.currentTime = 12
    handle.capture()
    expect(storage.get("A::edited")).toBe(12)

    handle.detach()
    visual.currentTime = 20
    handle.capture()
    expect(storage.get("A::edited")).toBe(12)
  })

  it("heartbeat 也会捕获进度（长会话/直接关页的兜底）", async () => {
    const visual = createFakeAdapter({ duration: 30 })
    const player = createPlayer({
      adapters: { visual },
      now: () => 0,
      heartbeatMs: 10,
    })
    const storage = createMemoryResumeStorage()
    attachResumePolicy(player, { storage })

    player.dispatch({ type: "load", item: itemA })
    await startPlaying(visual)
    visual.currentTime = 6

    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(storage.get("A::edited")).toBe(6)
  })
})

describe("resume 策略：参与开关", () => {
  it("isEnabled=false 时既不捕获也不恢复", async () => {
    const visual = createFakeAdapter({ duration: 30 })
    const player = createPlayer({ adapters: { visual }, now: () => 0 })
    const storage = createMemoryResumeStorage()
    let enabled = false
    const handle = attachResumePolicy(player, {
      storage,
      isEnabled: () => enabled,
    })

    player.dispatch({ type: "load", item: itemA })
    await startPlaying(visual)
    visual.currentTime = 8
    player.dispatch({ type: "pause" })
    handle.capture()
    expect(storage.get("A::edited")).toBeNull()

    // 打开开关后正常捕获与恢复
    enabled = true
    handle.capture()
    expect(storage.get("A::edited")).toBe(8)

    visual.currentTime = 0
    // `load` 已幂等（同一条目/变体/轨道 = 已装载，不再发 sourcechange）：
    // "重新打开同一作品"这类**强制重载**意图走 `reload`，游标恢复仍在 sourcechange 上触发。
    player.dispatch({ type: "reload" })
    expect(visual.currentTime).toBe(8)
  })
})
