import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createFakeAdapter, flushMediaEvents } from "../testing/fake-adapter"
import type { PlayerEvent, PlayerEventRecord, PlayerItem } from "../types"
import { createPlayer } from "./player"

const item: PlayerItem = {
  id: "item-1",
  variants: [
    {
      id: "edited",
      label: "剪辑版",
      available: true,
      tracks: [{ src: "v.mp4", kind: "visual" }],
      cues: [
        { id: "c1", start: 0, end: 5, text: "hello" },
        { id: "c2", start: 5, end: 20, text: "world" },
      ],
    },
    {
      id: "complete",
      label: "完整版",
      available: false,
      tracks: [
        { src: "a.mp3", kind: "audio" },
        { src: "v.mp4", kind: "visual", loop: true },
      ],
    },
  ],
  defaultVariant: "edited",
}

/** 完整版可用的条目（用于双元素场景）。 */
const dualItem: PlayerItem = {
  ...item,
  variants: [item.variants[0], { ...item.variants[1], available: true }],
}

function setup(options: { heartbeatMs?: number } = {}) {
  const trace: string[] = []
  const visual = createFakeAdapter({ label: "visual", trace, duration: 30 })
  const audio = createFakeAdapter({ label: "audio", trace, duration: 60 })
  let clock = 0
  const records: PlayerEventRecord[] = []
  const player = createPlayer({
    adapters: { visual, audio },
    now: () => clock,
    heartbeatMs: options.heartbeatMs ?? 0,
  })
  player.subscribeEvents((record) => records.push(record))
  return {
    player,
    visual,
    audio,
    trace,
    records,
    events: (): PlayerEvent[] => records.map((record) => record.event),
    advance: (ms: number) => {
      clock += ms
    },
  }
}

describe("createPlayer：装载与起播", () => {
  it("完整版：轨属性按角色设定、master=audio、事件流是唯一行为出口", async () => {
    const { player, visual, audio, trace, events } = setup()
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })

    expect(audio.src).toBe("a.mp3")
    expect(visual.src).toBe("v.mp4")
    expect(audio.muted).toBe(false)
    expect(visual.muted).toBe(true)
    expect(visual.loop).toBe(true)

    const loading = player.getSnapshot()
    expect(loading.status).toBe("loading")
    expect(loading.group.master).toBe("audio")
    expect(loading.variants.map((variant) => variant.id)).toEqual([
      "edited",
      "complete",
    ])

    audio.emitReady()
    visual.emitReady()
    expect(trace).not.toContain("visual:play")
    await flushMediaEvents()

    expect(player.getSnapshot().status).toBe("playing")
    expect(trace.indexOf("audio:event:playing")).toBeLessThan(
      trace.indexOf("visual:play"),
    )
    expect(events()[0]).toEqual({
      type: "sourcechange",
      itemId: "item-1",
      variant: "complete",
      // 首次装载：秒表还没走过，基准 = 0
      playedMs: 0,
    })
    expect(events().filter((event) => event.type === "play")).toHaveLength(2)
  })

  it("不可用的变体退回第一个可用变体（与现状'无完整音频则退回剪辑版'一致）", async () => {
    const { player, audio } = setup()
    player.dispatch({ type: "load", item, variant: "complete" })
    expect(player.getSnapshot().variant).toBe("edited")
    expect(audio.src).toBeNull()
  })

  it("只为当前变体的轨赋 src：默认剪辑版不会预载完整版音频", () => {
    const { player, visual, audio } = setup()
    player.dispatch({ type: "load", item })
    expect(visual.src).toBe("v.mp4")
    expect(audio.src).toBeNull()
  })

  it("duration 未知时为 null（不用 0 表示未知）", async () => {
    const { player, visual } = setup()
    visual.setDuration(Number.NaN)
    player.dispatch({ type: "load", item })
    expect(player.getSnapshot().duration).toBeNull()

    visual.setDuration(30)
    visual.emitReady()
    expect(player.getSnapshot().duration).toBe(30)
  })
})

describe("createPlayer：变体切换", () => {
  it("pending → 就绪后提交；reset 策略从 0 开始", async () => {
    const { player, visual, audio } = setup()
    player.dispatch({ type: "load", item: dualItem })
    visual.emitReady()
    await flushMediaEvents()
    visual.currentTime = 8

    player.dispatch({ type: "selectVariant", id: "complete" })
    const switching = player.getSnapshot()
    expect(switching.pendingVariant).toBe("complete")
    expect(switching.variant).toBe("edited")
    expect(switching.buffering).toBe(true)
    expect(switching.status).toBe("playing")

    const recordsBefore = player.getSnapshot()
    visual.emitReady()
    audio.emitReady()
    const after = player.getSnapshot()
    expect(after.variant).toBe("complete")
    expect(after.pendingVariant).toBeNull()
    expect(after.buffering).toBe(false)
    expect(audio.currentTime).toBe(0)
    expect(recordsBefore.itemId).toBe(after.itemId)
  })

  it("offsetMap 策略按 timeline.offset 换算位置", async () => {
    const offsetItem: PlayerItem = {
      ...dualItem,
      variants: [
        { ...dualItem.variants[0], timeline: { offset: 10 } },
        { ...dualItem.variants[1], timeline: { offset: 0 } },
      ],
    }
    const visual = createFakeAdapter({ duration: 30 })
    const audio = createFakeAdapter({ duration: 60 })
    const player = createPlayer({
      adapters: { visual, audio },
      variantPosition: { mode: "offsetMap" },
      now: () => 0,
    })
    player.dispatch({ type: "load", item: offsetItem })
    visual.emitReady()
    await flushMediaEvents()
    visual.currentTime = 5

    player.dispatch({ type: "selectVariant", id: "complete" })
    // 剪辑版 5s = 全局 15s = 完整版 15s
    audio.emitReady()
    expect(audio.currentTime).toBe(15)
  })
})

describe("createPlayer：自动播放被拒", () => {
  it("blocked 是一等状态；用户再次 play 后恢复", async () => {
    const visual = createFakeAdapter({ duration: 30 })
    const audio = createFakeAdapter({ duration: 60, rejectPlay: "not-allowed" })
    const records: PlayerEventRecord[] = []
    const player = createPlayer({
      adapters: { visual, audio },
      now: () => 0,
    })
    player.subscribeEvents((record) => records.push(record))

    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    expect(player.getSnapshot().blocked).toBe(true)
    expect(player.getSnapshot().error).toBeNull()
    expect(records.some((record) => record.event.type === "blocked")).toBe(true)

    audio.setRejectPlay(null)
    player.dispatch({ type: "play" })
    await flushMediaEvents()
    expect(player.getSnapshot().blocked).toBe(false)
    expect(player.getSnapshot().status).toBe("playing")
  })

  it("其他 play() 失败 → error（不是 blocked）", async () => {
    const visual = createFakeAdapter({ duration: 30 })
    const audio = createFakeAdapter({ duration: 60, rejectPlay: "generic" })
    const player = createPlayer({ adapters: { visual, audio }, now: () => 0 })

    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    expect(player.getSnapshot().blocked).toBe(false)
    expect(player.getSnapshot().error?.code).toBe("unknown")
    expect(player.getSnapshot().status).toBe("error")
  })
})

describe("createPlayer：R1 元素动态挂载/卸载", () => {
  it("load 先于 attach 时保持 loading，attach 后赋 src 并起播；detach 回到 loading", async () => {
    const records: PlayerEventRecord[] = []
    const player = createPlayer({ now: () => 0 })
    player.subscribeEvents((record) => records.push(record))
    player.dispatch({ type: "load", item })
    expect(player.getSnapshot().status).toBe("loading")

    const visual = createFakeAdapter({ duration: 30 })
    player.attach("visual", visual)
    expect(visual.src).toBe("v.mp4")

    visual.emitReady()
    await flushMediaEvents()
    expect(player.getSnapshot().status).toBe("playing")

    player.detach("visual")
    expect(player.getSnapshot().status).toBe("loading")
  })
})

describe("createPlayer：命令与事件", () => {
  it("音量/静音：volumeLevel 翻译 + volumechange 事件", () => {
    const { player, events } = setup()
    player.dispatch({ type: "load", item })
    player.dispatch({ type: "setVolume", value: 0.5 })
    expect(player.getSnapshot().volumeLevel).toBe("medium")

    player.dispatch({ type: "toggleMute" })
    expect(player.getSnapshot().muted).toBe(true)
    expect(player.getSnapshot().volumeLevel).toBe("off")
    expect(
      events().filter((event) => event.type === "volumechange"),
    ).toHaveLength(2)
  })

  it("seekBy 基于 master 位置相对跳转，并发出 seeking/seeked", async () => {
    const { player, visual, events } = setup()
    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()

    visual.currentTime = 4
    player.dispatch({ type: "seekBy", delta: 5 })
    expect(visual.currentTime).toBe(9)
    expect(events()).toContainEqual({
      type: "seeking",
      from: 4,
      to: 9,
      variant: "edited",
    })

    visual.emitSeeked()
    // seek 收尾后协议会恢复播放，因此 seeked 之后还会跟一个 play 事件。
    expect(events()).toContainEqual({
      type: "seeked",
      from: 4,
      to: 9,
      variant: "edited",
    })
  })

  it("文本轨：activeCue 跟随 master 位置，开关发 texttrackchange", async () => {
    const { player, visual, events } = setup()
    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()

    visual.currentTime = 6
    visual.emit("timeupdate")
    expect(player.getSnapshot().activeCue?.text).toBe("world")
    expect(player.getSnapshot().textTracks).toEqual([{ id: "cues" }])

    player.dispatch({ type: "setTextTrackEnabled", enabled: false })
    expect(player.getSnapshot().textTrackEnabled).toBe(false)
    expect(events().some((event) => event.type === "texttrackchange")).toBe(
      true,
    )
  })

  it("telemetry 上下文只进事件信封，不影响播放", () => {
    const { player, records, events } = setup()
    player.dispatch({
      type: "setTelemetryContext",
      patch: { surface: "modal" },
    })
    player.dispatch({ type: "load", item })
    expect(records.at(-1)?.context).toEqual({ surface: "modal" })
    expect(events().at(-1)).toMatchObject({ type: "sourcechange" })
  })

  it("destroy 之后命令不再生效", () => {
    const { player } = setup()
    const before = player.getSnapshot()
    player.destroy()
    player.dispatch({ type: "load", item })
    expect(player.getSnapshot()).toBe(before)
  })
})

describe("createPlayer：heartbeat", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it("播放中按间隔打点，携带累计播放毫秒与主时钟位置", async () => {
    const { player, visual, audio, advance, events } = setup({
      heartbeatMs: 1000,
    })
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await vi.advanceTimersByTimeAsync(1)
    expect(player.getSnapshot().status).toBe("playing")

    audio.currentTime = 7
    advance(5000)
    await vi.advanceTimersByTimeAsync(1000)

    const beats = events().filter((event) => event.type === "heartbeat")
    expect(beats).toHaveLength(1)
    expect(beats[0]).toMatchObject({
      type: "heartbeat",
      position: 7,
      duration: 60,
      playedMs: 5000,
      variant: "complete",
    })
  })

  it("暂停时不打点（只统计真正推进的时间）", async () => {
    const { player, visual, audio, advance, events } = setup({
      heartbeatMs: 1000,
    })
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await vi.advanceTimersByTimeAsync(1)

    player.dispatch({ type: "pause" })
    advance(5000)
    await vi.advanceTimersByTimeAsync(3000)
    expect(events().filter((event) => event.type === "heartbeat")).toHaveLength(
      0,
    )
  })
})

describe("createPlayer：心跳结算（换条目 / 关播放面）", () => {
  const itemB: PlayerItem = {
    id: "item-2",
    variants: [
      {
        id: "edited",
        available: true,
        tracks: [{ src: "v2.mp4", kind: "visual" }],
      },
    ],
    defaultVariant: "edited",
  }

  it("换条目前自动补一拍：旧条目的尾巴被结算，sourcechange 带装载瞬间读数", async () => {
    const { player, visual, events, advance } = setup()
    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()
    expect(player.getSnapshot().status).toBe("playing")

    advance(3_000)
    player.dispatch({ type: "load", item: itemB })

    const beats = events().filter((event) => event.type === "heartbeat")
    expect(beats).toHaveLength(1)
    // 补拍仍带**旧**条目/变体：应用侧据此把最后一段记在旧条目头上
    expect(beats[0]).toMatchObject({
      type: "heartbeat",
      variant: "edited",
      playedMs: 3_000,
    })

    const sources = events().filter((event) => event.type === "sourcechange")
    expect(sources).toHaveLength(2)
    expect(sources[1]).toEqual({
      type: "sourcechange",
      itemId: "item-2",
      variant: "edited",
      playedMs: 3_000,
    })

    // 顺序不能反：补拍必须在 sourcechange 之前，否则尾段会被算到新条目头上
    const types = events().map((event) => event.type)
    expect(types.indexOf("heartbeat")).toBeLessThan(
      types.lastIndexOf("sourcechange"),
    )
  })

  it("reload（强制重载同一媒体）同样先补一拍", async () => {
    const { player, visual, events, advance } = setup()
    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()

    advance(1_500)
    player.dispatch({ type: "reload" })

    expect(events().filter((event) => event.type === "heartbeat")).toHaveLength(
      1,
    )
    expect(events().at(-1)).toMatchObject({
      type: "sourcechange",
      playedMs: 1_500,
    })
  })

  it("flushHeartbeat：暂停后仍补一拍（结算不看 playing 状态，且不计暂停时长）", async () => {
    const { player, visual, events, advance } = setup()
    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()

    advance(2_000)
    player.dispatch({ type: "pause" })
    advance(10_000)
    player.flushHeartbeat()

    const beats = events().filter((event) => event.type === "heartbeat")
    expect(beats).toHaveLength(1)
    expect(beats[0]).toMatchObject({ type: "heartbeat", playedMs: 2_000 })
  })

  it("重复补拍幂等：读数没变就不产生新增量（应用侧差值恒为 0）", async () => {
    const { player, visual, events, advance } = setup()
    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()

    advance(1_000)
    player.flushHeartbeat()
    player.flushHeartbeat()

    const beats = events().filter((event) => event.type === "heartbeat")
    expect(beats).toHaveLength(2)
    expect(beats[0]).toMatchObject({ playedMs: 1_000 })
    expect(beats[1]).toMatchObject({ playedMs: 1_000 })
  })

  it("未装载条目时 no-op；destroy 之后也无效", async () => {
    const { player, visual, events } = setup()
    player.flushHeartbeat()
    expect(events()).toHaveLength(0)

    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()
    player.destroy()
    const before = events().length
    player.flushHeartbeat()
    expect(events()).toHaveLength(before)
  })
})

describe("createPlayer：P2 需要的读路径能力", () => {
  it("subscribePosition 只报主时钟位置（follower 的 timeupdate 被忽略）", async () => {
    const { player, visual, audio } = setup()
    const seen: number[] = []
    const unsubscribe = player.subscribePosition((position) =>
      seen.push(position),
    )

    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    audio.currentTime = 3
    audio.emit("timeupdate")
    visual.currentTime = 1.5
    visual.emit("timeupdate") // follower：不应上报
    audio.currentTime = 4
    audio.emit("timeupdate")
    expect(seen).toEqual([3, 4])

    audio.currentTime = 9
    audio.emitSeeked()
    expect(seen.at(-1)).toBe(9)

    unsubscribe()
    audio.emit("timeupdate")
    expect(seen).toHaveLength(3)
  })

  it("follower 卡顿：快照 group.followerBuffering 置位、事件带 role、status 不受影响", async () => {
    const { player, visual, audio, events } = setup()
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    visual.emitWaiting()
    const stalled = player.getSnapshot()
    expect(stalled.group.followerBuffering).toBe(true)
    // master 的 buffering/status 完全不受影响
    expect(stalled.buffering).toBe(false)
    expect(stalled.status).toBe("playing")
    expect(events().at(-1)).toMatchObject({ type: "waiting", role: "visual" })

    visual.emit("playing")
    expect(player.getSnapshot().group.followerBuffering).toBe(false)
  })

  it("follower 的 settling 守卫进快照：输运层下的 seek 置位，follower seeked 释放", async () => {
    const { player, visual, audio } = setup()
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    expect(player.getSnapshot().group.followerSettling).toBe(false)

    audio.advance(10)
    visual.advance(3) // 期望视觉位置 10 % 30 = 10；偏差 7s
    visual.emit("playing") // 恢复帧 → 对表 seek → 置守卫
    expect(visual.currentTime).toBe(10)
    expect(player.getSnapshot().group.followerSettling).toBe(true)

    visual.emitSeeked() // 缓冲内完成 → 立即释放
    expect(player.getSnapshot().group.followerSettling).toBe(false)
  })

  it("aspectRatio 优先实际画面尺寸，其次变体声明，未知为 null", () => {
    const visual = createFakeAdapter({ duration: 30 })
    const player = createPlayer({ adapters: { visual }, now: () => 0 })
    player.dispatch({ type: "load", item })
    visual.emitReady()
    expect(player.getSnapshot().aspectRatio).toBeNull()

    visual.setDisplaySize(1920, 1080)
    visual.emit("timeupdate")
    expect(player.getSnapshot().aspectRatio).toBeCloseTo(16 / 9)

    const declared: PlayerItem = {
      ...item,
      variants: [{ ...item.variants[0], aspectRatio: 1 }],
    }
    const player2 = createPlayer({
      adapters: { visual: createFakeAdapter({ duration: 30 }) },
      now: () => 0,
    })
    player2.dispatch({ type: "load", item: declared })
    expect(player2.getSnapshot().aspectRatio).toBe(1)
  })

  it("音量拖到 0 后取消静音会恢复最近非零音量（历史缺陷回归）", () => {
    const { player, visual } = setup()
    player.dispatch({ type: "load", item })
    player.dispatch({ type: "setVolume", value: 0.4 })
    player.dispatch({ type: "setVolume", value: 0 })

    expect(player.getSnapshot().muted).toBe(true)
    expect(player.getSnapshot().volumeLevel).toBe("off")
    // 元素侧也要真的静音（内核是唯一写者）
    expect(visual.volume).toBe(0)
    expect(visual.muted).toBe(true)

    player.dispatch({ type: "toggleMute" })
    expect(player.getSnapshot().muted).toBe(false)
    expect(player.getSnapshot().volume).toBeCloseTo(0.4)
    expect(player.getSnapshot().volumeLevel).toBe("low")
    // 恢复的音量必须写回元素，否则"取消静音"只是内部状态
    expect(visual.volume).toBeCloseTo(0.4)
    expect(visual.muted).toBe(false)

    // 非零音量下的显式静音/取消静音不改动音量
    player.dispatch({ type: "setMuted", muted: true })
    player.dispatch({ type: "toggleMute" })
    expect(player.getSnapshot().muted).toBe(false)
    expect(player.getSnapshot().volume).toBeCloseTo(0.4)
  })
})

describe("createPlayer：全屏目标身份校验（重叠挂载同族问题）", () => {
  it("带 previous 的清空只在身份匹配时生效（旧树不得清掉新树的目标）", async () => {
    let requested: Element | null = null
    let active = false
    const listeners = new Set<(value: boolean) => void>()
    const player = createPlayer({
      now: () => 0,
      fullscreen: {
        available: true,
        request: async (element) => {
          requested = element
          active = true
          for (const listener of listeners) listener(true)
        },
        exit: async () => {
          active = false
          for (const listener of listeners) listener(false)
        },
        isActive: () => active,
        onChange: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
    })

    const oldTree = {} as unknown as Element
    const newTree = {} as unknown as Element
    const other = {} as unknown as Element

    player.setFullscreenElement(oldTree)
    player.setFullscreenElement(newTree)
    // 退出动画中的旧树清空 → 身份不匹配 → 不生效
    player.setFullscreenElement(null, oldTree)
    player.dispatch({ type: "enterFullscreen" })
    await Promise.resolve()
    expect(requested).toBe(newTree)
    expect(player.getSnapshot().fullscreen.active).toBe(true)

    // 身份匹配时真正清空 → 没有目标即不再请求
    player.setFullscreenElement(null, newTree)
    requested = null
    player.dispatch({ type: "enterFullscreen" })
    await Promise.resolve()
    expect(requested).toBeNull()

    void other
  })
})

describe("createPlayer：load 幂等（切展示面不打断播放）", () => {
  it("二次 load 同一条目/变体：不发 sourcechange、不 seek、进度与状态不被重置", async () => {
    const { player, visual, events } = setup()
    player.dispatch({ type: "load", item, variant: "edited" })
    visual.emitReady()
    await flushMediaEvents()
    visual.currentTime = 8
    visual.emit("timeupdate")

    const before = player.getSnapshot()
    expect(before.status).toBe("playing")
    expect(before.currentTime).toBe(8)

    // 展示面切换：组件重挂载 → 再发一次同样的 load
    player.dispatch({
      type: "load",
      item: structuredClone(item),
      variant: "edited",
    })

    const after = player.getSnapshot()
    expect(
      events().filter((event) => event.type === "sourcechange"),
    ).toHaveLength(1)
    expect(events().some((event) => event.type === "seeking")).toBe(false)
    expect(after.status).toBe(before.status)
    expect(after.itemId).toBe(before.itemId)
    expect(after.currentTime).toBe(8)
    expect(visual.currentTime).toBe(8)
    expect(visual.src).toBe("v.mp4")
  })

  it("同一条目换了 src（重新签名 URL）：仍重新装载", () => {
    const { player, visual, events } = setup()
    player.dispatch({ type: "load", item, variant: "edited" })
    const reSigned: PlayerItem = {
      ...item,
      variants: [
        {
          ...item.variants[0],
          tracks: [{ src: "v2.mp4", kind: "visual" as const }],
        },
        item.variants[1],
      ],
    }
    player.dispatch({ type: "load", item: reSigned, variant: "edited" })

    expect(
      events().filter((event) => event.type === "sourcechange"),
    ).toHaveLength(2)
    expect(visual.src).toBe("v2.mp4")
  })

  it("命中幂等时刷新元数据：新 cues/label 立刻可见，媒体不重装", async () => {
    const { player, visual, events } = setup()
    player.dispatch({ type: "load", item, variant: "edited" })
    visual.emitReady()
    await flushMediaEvents()
    visual.currentTime = 6
    visual.emit("timeupdate")
    expect(player.getSnapshot().activeCue?.id).toBe("c2")

    const enriched: PlayerItem = {
      ...item,
      variants: [
        {
          ...item.variants[0],
          label: "剪辑版 v2",
          cues: [{ id: "c3", start: 0, end: 30, text: "new" }],
        },
        item.variants[1],
      ],
    }
    player.dispatch({ type: "load", item: enriched, variant: "edited" })

    expect(
      events().filter((event) => event.type === "sourcechange"),
    ).toHaveLength(1)
    expect(player.getSnapshot().activeCue?.id).toBe("c3")
    expect(player.getSnapshot().variants[0].label).toBe("剪辑版 v2")
    expect(player.getSnapshot().currentTime).toBe(6)
    expect(visual.src).toBe("v.mp4")
  })

  it("reload 仍是强制重载（去重只作用于 load）", () => {
    const { player, events } = setup()
    player.dispatch({ type: "load", item, variant: "edited" })
    player.dispatch({ type: "reload" })
    expect(
      events().filter((event) => event.type === "sourcechange"),
    ).toHaveLength(2)
  })
})

describe("createPlayer：装载即按意图起播（历史 bug：重开同一作品停在暂停）", () => {
  /**
   * 重复装载同一「条目 + 变体 + 轨道」（`reload`：关掉播放面再打开同一作品）时元素
   * 既不会换 `src`、也不会再来 `canplay` —— 全靠媒体事件驱动起播的路径一次都不触发，
   * 于是意图是"播"、元素却是停的（用户看到的就是"点开之后是暂停的，没自动播放"）。
   */
  it("reload 同一条目：没有新 canplay 也要真的播起来", async () => {
    const { player, visual } = setup()
    player.dispatch({ type: "load", item, variant: "edited" })
    visual.emitReady()
    await flushMediaEvents()
    expect(player.getSnapshot().status).toBe("playing")

    // 关掉播放面：应用侧"无人接管 ⇒ 停播"派的就是 pause
    player.dispatch({ type: "pause" })
    expect(visual.paused).toBe(true)

    player.dispatch({ type: "reload" })
    await flushMediaEvents()

    expect(visual.paused).toBe(false)
    expect(player.getSnapshot().status).toBe("playing")
  })

  it("续播落点正好等于当前位置：同点 seek 也算完成，不把 transport 停住", async () => {
    const { player, visual } = setup()
    player.dispatch({ type: "load", item, variant: "edited" })
    visual.emitReady()
    await flushMediaEvents()
    player.dispatch({ type: "seek", time: 8 })
    visual.emitSeeked()
    await flushMediaEvents()
    expect(player.getSnapshot().status).toBe("playing")

    // 续播策略在 `sourcechange` 后回的那个 seek，落点就是元素当前位置
    player.dispatch({ type: "seek", time: 8 })

    expect(visual.paused).toBe(false)
    expect(player.getSnapshot().seeking).toBe(false) // 不会永远停在"正在 seek"
    expect(player.getSnapshot().status).toBe("playing")
  })
})

describe("createPlayer：主时钟播完 = 作品结束（transport 一起停）", () => {
  /**
   * 完整版 = 音频主时钟 + 静音 loop 视觉轨。`ended` 只把**意图**落到 pause，
   * 元素是 MediaGroup 在驱动：不主动停，loop 视觉轨会一直转下去 ——
   * 用户看到的就是"控件/时间说播完了，画面还在动"。
   */
  it("音频 ended → 视觉轨也停（loop 轨不再自转）", async () => {
    const { player, visual, audio, events } = setup()
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    expect(player.getSnapshot().status).toBe("playing")
    expect(visual.paused).toBe(false)

    audio.emit("ended")

    expect(player.getSnapshot().status).toBe("ended")
    expect(audio.paused).toBe(true)
    expect(visual.paused).toBe(true)
    expect(events().some((event) => event.type === "ended")).toBe(true)
  })

  it("follower 的 ended 不代表作品结束（不误判、不停 master）", async () => {
    const { player, visual, audio } = setup()
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    visual.emit("ended")

    expect(player.getSnapshot().status).toBe("playing")
    expect(audio.paused).toBe(false)
  })

  /**
   * 应用侧的单曲循环 = `seek(0)` + `play`（loop-one 的 `replayTrigger`）：
   * 内核把 transport 停了之后，这条路径必须还能重新播起来（否则"循环播一集"变成播一次就死）。
   */
  it("播完之后重播：seek(0) + play 能重新起播两轨", async () => {
    const { player, visual, audio } = setup()
    player.dispatch({ type: "load", item: dualItem, variant: "complete" })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    audio.currentTime = audio.duration
    audio.emit("ended")
    expect(player.getSnapshot().status).toBe("ended")

    player.dispatch({ type: "seek", time: 0 })
    audio.emitSeeked()
    player.dispatch({ type: "play" })
    await flushMediaEvents()

    expect(audio.currentTime).toBe(0)
    expect(audio.paused).toBe(false)
    expect(visual.paused).toBe(false)
    expect(player.getSnapshot().status).toBe("playing")
  })
})

describe("createPlayer：起播凭据被打断 = 命令取代命令，不是资源失败", () => {
  /**
   * 用户现象（剪辑版最容易撞到：画面既是画面又是主时钟）：卡在缓冲里连点空格、
   * 或按 ←/→ 跳进，弹出"视频加载失败"，可画面明明还能被空格控制、控件也没变。
   *
   * 根因：起播凭据还没兑现（数据没到）时被**我们自己**的 pause 作废 —— 空格、seek 的
   * 第一拍、换源都走这一步；浏览器交回 `AbortError`，它被误归成"资源失败"。
   */
  it("连点空格 + 方向键 seek 之后：不是 error，且 seek 收尾后仍按意图恢复播放", async () => {
    const { player, visual } = setup()
    // 数据没到：起播凭据一直挂着 → 这期间任何"停一下"都会把它作废。
    visual.setRejectPlay("aborted")
    player.dispatch({ type: "load", item, variant: "edited" })
    visual.emitReady()
    await flushMediaEvents()

    player.dispatch({ type: "togglePlay" }) // 空格：暂停
    player.dispatch({ type: "togglePlay" }) // 空格：再播（凭据又被打断）
    player.dispatch({ type: "seekBy", delta: 5 }) // ←/→
    await flushMediaEvents()

    expect(player.getSnapshot().error).toBeNull()
    expect(player.getSnapshot().status).not.toBe("error")

    // 数据跟上：seek 收尾时按意图恢复播放（意图没被那次作废撤掉）。
    visual.setRejectPlay(null)
    visual.emitSeeked()
    await flushMediaEvents()

    expect(visual.paused).toBe(false)
    expect(player.getSnapshot().status).toBe("playing")
  })
})

describe("createPlayer：live scrubbing（拖动预览）", () => {
  async function playing() {
    const ctx = setup()
    ctx.player.dispatch({ type: "load", item })
    ctx.visual.emitReady()
    await flushMediaEvents()
    // 模拟"已经播到 4s"：currentTime 赋值会留下 seeking，必须收尾，
    // 否则紧接着的 scrubTo 会被合并槽当成"上一笔 seek 未完成"。
    ctx.visual.currentTime = 4
    ctx.visual.emitSeeked()
    ctx.visual.emit("timeupdate")
    return ctx
  }

  it("scrubStart 暂停不发 pause；scrubTo 轻量落位；scrubEnd 只发一次 seeking/seeked 并恢复", async () => {
    const { player, visual, events } = await playing()
    const before = events().length

    player.dispatch({ type: "scrubStart", time: 4 })
    expect(player.getSnapshot().scrubbing).toBe(true)
    expect(player.getSnapshot().status).toBe("paused")
    expect(visual.paused).toBe(true)

    player.dispatch({ type: "scrubTo", time: 9 })
    expect(visual.currentTime).toBe(9)
    expect(visual.calls).toContain("fastSeek=9")

    const during = events().slice(before)
    expect(during.some((event) => event.type === "pause")).toBe(false)
    expect(during.some((event) => event.type === "seeking")).toBe(false)
    expect(during.some((event) => event.type === "waiting")).toBe(false)

    player.dispatch({ type: "scrubEnd", time: 12 })
    expect(player.getSnapshot().scrubbing).toBe(false)
    expect(visual.currentTime).toBe(12)
    expect(events()).toContainEqual({
      type: "seeking",
      from: 4,
      to: 12,
      variant: "edited",
    })

    visual.emitSeeked()
    await flushMediaEvents()
    expect(events()).toContainEqual({
      type: "seeked",
      from: 4,
      to: 12,
      variant: "edited",
    })
    expect(visual.paused).toBe(false)
    expect(player.getSnapshot().status).toBe("playing")
  })

  it("拖动前是暂停：scrubEnd 后仍保持暂停", async () => {
    const { player, visual } = await playing()
    player.dispatch({ type: "pause" })
    player.dispatch({ type: "scrubStart", time: 4 })
    player.dispatch({ type: "scrubTo", time: 8 })
    player.dispatch({ type: "scrubEnd", time: 8 })
    visual.emitSeeked()
    await flushMediaEvents()

    expect(visual.paused).toBe(true)
    expect(player.getSnapshot().status).toBe("paused")
  })

  it("按下但没改值（点中滑块）：scrubCancel 不发 seek 事件并恢复播放", async () => {
    const { player, visual, events } = await playing()
    const before = events().length

    player.dispatch({ type: "scrubStart", time: 4 })
    player.dispatch({ type: "scrubCancel" })
    await flushMediaEvents()

    const during = events().slice(before)
    expect(during.some((event) => event.type === "seeking")).toBe(false)
    expect(during.some((event) => event.type === "seeked")).toBe(false)
    expect(player.getSnapshot().scrubbing).toBe(false)
    expect(visual.paused).toBe(false)
  })
})

describe("createPlayer：buffered 进度（progress 信号）", () => {
  it("progress 把 buffered 推进快照；暂停时也更新；相同区间不重复通知", async () => {
    const { player, visual } = setup()
    player.dispatch({ type: "load", item })
    visual.emitReady()
    await flushMediaEvents()
    player.dispatch({ type: "pause" })

    let notified = 0
    const unsubscribe = player.subscribe(() => {
      notified += 1
    })

    visual.setBuffered([[0, 5]])
    visual.emit("progress")
    expect(player.getSnapshot().buffered).toEqual([[0, 5]])
    expect(notified).toBeGreaterThan(0)

    const afterFirst = notified
    visual.emit("progress")
    expect(notified).toBe(afterFirst)
    unsubscribe()
  })
})
