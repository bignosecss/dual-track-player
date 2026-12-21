import { describe, expect, it } from "vitest"
import type { GroupReadings } from "../media/group"
import type { PlayerItem } from "../types"
import { PlayerMachine } from "./machine"

const item: PlayerItem = {
  id: "item-1",
  variants: [
    {
      id: "edited",
      available: true,
      tracks: [{ src: "v.mp4", kind: "visual" }],
      cues: [
        { id: "c1", start: 0, end: 5, text: "hello" },
        { id: "c2", start: 5, end: 20, text: "world" },
      ],
    },
    {
      id: "complete",
      available: true,
      tracks: [
        { src: "a.mp3", kind: "audio" },
        { src: "v.mp4", kind: "visual", loop: true },
      ],
    },
  ],
  defaultVariant: "edited",
}

function readings(overrides: Partial<GroupReadings> = {}): GroupReadings {
  return {
    masterKind: "visual",
    followerKind: null,
    masterReady: true,
    followerReady: true,
    masterPaused: false,
    masterPosition: 12,
    masterDuration: 30,
    buffered: [],
    seekable: [0, 30],
    displayAspectRatio: null,
    drift: 0,
    playedMs: 0,
    volume: 1,
    muted: false,
    followerError: null,
    followerBuffering: false,
    followerSettling: false,
    ...overrides,
  }
}

function createMachine(autoPlay = true): PlayerMachine {
  return new PlayerMachine({
    autoPlay,
    textTrackEnabled: true,
    context: {},
  })
}

describe("PlayerMachine：status 派生", () => {
  it("load 发 sourcechange（带装载瞬间读数）；loading → ready → playing", () => {
    const machine = createMachine()
    expect(machine.load(item, "edited", 4_200)).toEqual([
      {
        type: "sourcechange",
        itemId: "item-1",
        variant: "edited",
        playedMs: 4_200,
      },
    ])
    expect(
      machine.status(readings({ masterReady: false, masterPaused: true })),
    ).toBe("loading")
    expect(machine.status(readings({ masterPaused: true }))).toBe("ready")
    machine.reduce({ type: "playing", kind: "visual" }, readings())
    expect(machine.status(readings())).toBe("playing")
  })

  it("pause 信号 → paused；ended 信号 → ended 并把意图落到 pause", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    machine.reduce({ type: "playing", kind: "visual" }, readings())

    machine.reduce(
      { type: "pause", kind: "visual" },
      readings({ masterPaused: true }),
    )
    expect(machine.status(readings({ masterPaused: true }))).toBe("paused")

    machine.reduce(
      { type: "ended", kind: "visual" },
      readings({ masterPaused: true }),
    )
    expect(machine.status(readings({ masterPaused: true }))).toBe("ended")
    expect(machine.getState().intent).toBe("pause")
  })

  it("无变体时 idle（load 到不可用变体）", () => {
    const machine = createMachine()
    machine.load(item, null, 0)
    expect(machine.status(readings())).toBe("idle")
  })
})

describe("PlayerMachine：seek 期间冻结 status", () => {
  it("seek 引发的 pause 不发事件、不把播放态切成 paused", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    machine.reduce({ type: "playing", kind: "visual" }, readings())

    const seeking = machine.beginSeek(3, 10, true)
    expect(seeking).toEqual([
      { type: "seeking", from: 3, to: 10, variant: "edited" },
    ])
    expect(machine.getState().buffering).toBe(true)

    const events = machine.reduce(
      { type: "pause", kind: "visual" },
      readings({ masterPaused: true }),
    )
    expect(events).toEqual([])
    expect(machine.status(readings({ masterPaused: true }))).toBe("playing")
  })

  it("seeked 收尾：clear seeking 并带 from/to 发事件", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    machine.reduce({ type: "playing", kind: "visual" }, readings())
    machine.beginSeek(3, 10, true)

    const events = machine.reduce(
      { type: "seeked", kind: "visual" },
      readings({ masterPosition: 10 }),
    )
    expect(events).toEqual([
      { type: "seeked", from: 3, to: 10, variant: "edited" },
    ])
    expect(machine.getState().seeking).toBe(false)
  })
})

describe("PlayerMachine：变体切换", () => {
  it("pending 期间保留 status，等新 master 就绪才提交 variant 并发 variantchange", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    machine.reduce({ type: "playing", kind: "visual" }, readings())

    machine.beginVariantSwitch("complete", readings())
    expect(machine.getState().pendingVariantId).toBe("complete")
    expect(machine.getState().variantId).toBe("edited")
    expect(machine.getState().buffering).toBe(true)
    // 新 master 未就绪也不回到 loading
    expect(machine.status(readings({ masterReady: false }))).toBe("playing")

    // follower 先就绪：不提交
    expect(
      machine.reduce(
        { type: "ready", kind: "visual" },
        readings({
          masterKind: "audio",
          followerKind: "visual",
          masterReady: false,
        }),
      ),
    ).toEqual([])
    expect(machine.getState().variantId).toBe("edited")

    // master 就绪：提交
    const events = machine.reduce(
      { type: "ready", kind: "audio" },
      readings({ masterKind: "audio", followerKind: "visual" }),
    )
    expect(events).toEqual([
      { type: "variantchange", from: "edited", to: "complete", position: 12 },
    ])
    expect(machine.getState().variantId).toBe("complete")
    expect(machine.getState().pendingVariantId).toBeNull()
    expect(machine.getState().buffering).toBe(false)
  })

  it("切换中新源报错：丢掉 pending（不提交），保留错误让应用决定回退", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    machine.beginVariantSwitch(
      "complete",
      readings({ masterKind: "audio", followerKind: "visual" }),
    )

    const events = machine.reduce(
      { type: "error", kind: "audio", error: { code: 4 } },
      readings({ masterKind: "audio", followerKind: "visual" }),
    )
    expect(machine.getState().pendingVariantId).toBeNull()
    expect(machine.getState().variantId).toBe("edited")
    expect(machine.getState().error?.code).toBe("source-not-supported")
    expect(events[0]).toMatchObject({ type: "error", role: "audio" })
  })
})

describe("PlayerMachine：错误与 blocked", () => {
  it("master 错误进 error；follower 错误只进健康度、不改 status", () => {
    const machine = createMachine()
    machine.load(item, "complete", 0)
    machine.reduce(
      { type: "playing", kind: "audio" },
      readings({ masterKind: "audio", followerKind: "visual" }),
    )

    const followerEvents = machine.reduce(
      { type: "error", kind: "visual", error: { code: 3, message: "decode" } },
      readings({ masterKind: "audio", followerKind: "visual" }),
    )
    expect(machine.getState().error).toBeNull()
    expect(machine.getState().followerError?.code).toBe("decode")
    expect(followerEvents[0]).toMatchObject({ type: "error", role: "visual" })
    expect(machine.status(readings({ masterKind: "audio" }))).toBe("playing")

    machine.reduce(
      { type: "error", kind: "audio", error: { code: 2 } },
      readings({ masterKind: "audio", followerKind: "visual" }),
    )
    expect(machine.getState().error?.code).toBe("network")
    expect(machine.status(readings({ masterKind: "audio" }))).toBe("error")
  })

  it("错误后切变体：pending 期间是 loading，不是无内容的 error", () => {
    const machine = createMachine()
    machine.load(item, "complete", 0)
    const complete = readings({ masterKind: "audio", followerKind: "visual" })

    machine.reduce(
      { type: "error", kind: "audio", error: { code: 2 } },
      complete,
    )
    expect(machine.status(complete)).toBe("error")

    machine.beginVariantSwitch("edited", complete)

    // 切换清空了 error；若 status 仍冻结在 error，UI 会拿到"有错误、无内容"的快照。
    expect(machine.getState().error).toBeNull()
    expect(machine.status(complete)).toBe("loading")
  })

  it("卡顿带 role（与 error 同口径）：follower 卡不置 buffering，master 卡才置", () => {
    const machine = createMachine()
    machine.load(item, "complete", 0)
    const complete = readings({ masterKind: "audio", followerKind: "visual" })

    const followerEvents = machine.reduce(
      { type: "waiting", kind: "visual" },
      complete,
    )
    expect(followerEvents[0]).toMatchObject({ type: "waiting", role: "visual" })
    expect(machine.getState().buffering).toBe(false)

    const masterEvents = machine.reduce(
      { type: "waiting", kind: "audio" },
      complete,
    )
    expect(masterEvents[0]).toMatchObject({ type: "waiting", role: "audio" })
    expect(machine.getState().buffering).toBe(true)
  })

  it("play-failed：NotAllowedError → blocked（一等状态，不是 error）", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    const error = new Error("denied")
    error.name = "NotAllowedError"

    const events = machine.reduce({ type: "play-failed", error }, readings())
    expect(events).toEqual([
      { type: "blocked", position: 12, variant: "edited" },
    ])
    expect(machine.getState().blocked).toBe(true)
    expect(machine.getState().intent).toBe("pause")
    expect(machine.getState().error).toBeNull()

    // 用户主动起播会清掉 blocked
    machine.setIntent("play")
    expect(machine.getState().blocked).toBe(false)
  })

  it("play-failed：其他错误 → error", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    const events = machine.reduce(
      { type: "play-failed", error: new Error("boom") },
      readings(),
    )
    expect(machine.getState().error?.code).toBe("unknown")
    expect(events[0]).toMatchObject({ type: "error", code: "unknown" })
  })

  it("play-failed：AbortError（起播凭据被 pause/seek/换源作废）→ 不置错误、不发事件", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    const aborted = new Error(
      "The play() request was interrupted by a call to pause()",
    )
    aborted.name = "AbortError"

    const events = machine.reduce(
      { type: "play-failed", error: aborted },
      readings(),
    )

    // 命令取代命令不是资源失败：状态一个字节都不该动（尤其不能进 error）。
    expect(events).toEqual([])
    expect(machine.getState().error).toBeNull()
    expect(machine.getState().blocked).toBe(false)
  })
})

describe("PlayerMachine：读数型状态与文本轨", () => {
  it("activeCue 按 master 位置命中", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    expect(machine.activeCue(readings({ masterPosition: 2 }))?.text).toBe(
      "hello",
    )
    expect(machine.activeCue(readings({ masterPosition: 7 }))?.text).toBe(
      "world",
    )
    expect(machine.activeCue(readings({ masterPosition: 25 }))).toBeNull()
  })

  it("setTextTrackEnabled 发 texttrackchange", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    expect(machine.setTextTrackEnabled(false)).toEqual([
      { type: "texttrackchange", enabled: false },
    ])
    expect(machine.getState().textTrackEnabled).toBe(false)
  })

  it("heartbeat 携带 master 位置、时长与累计播放毫秒", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    expect(
      machine.heartbeat(
        readings({ masterPosition: 8, masterDuration: 30, playedMs: 4200 }),
      ),
    ).toEqual([
      {
        type: "heartbeat",
        position: 8,
        duration: 30,
        playedMs: 4200,
        variant: "edited",
      },
    ])
  })

  it("未 load 时 heartbeat 不发事件", () => {
    expect(createMachine().heartbeat(readings())).toEqual([])
  })
})

describe("PlayerMachine：load 幂等判定（isSameLoad）", () => {
  it("同一（条目 + 变体 + 轨道）视为已装载 —— 结构相等即可，不要求同一对象", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    expect(machine.isSameLoad(structuredClone(item), "edited")).toBe(true)
  })

  it("同一条目换了 src（重新签名的 URL）不算同一媒体", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    const reSigned: PlayerItem = {
      ...item,
      variants: item.variants.map((variant) =>
        variant.id === "edited"
          ? {
              ...variant,
              tracks: [{ src: "v.mp4?sig=new", kind: "visual" as const }],
            }
          : variant,
      ),
    }
    expect(machine.isSameLoad(reSigned, "edited")).toBe(false)
  })

  it("换了变体 / 换了条目不算同一媒体", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    expect(machine.isSameLoad(item, "complete")).toBe(false)
    expect(machine.isSameLoad({ ...item, id: "item-2" }, "edited")).toBe(false)
  })

  it("出错后不算同一媒体（重复 load 视作重试意图）", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    machine.reduce(
      { type: "error", kind: "visual", error: { code: 3, message: "decode" } },
      readings(),
    )
    expect(machine.isSameLoad(item, "edited")).toBe(false)
  })

  it("尚未装载时不算同一媒体", () => {
    expect(createMachine().isSameLoad(item, "edited")).toBe(false)
  })
})

describe("PlayerMachine：live scrub 状态", () => {
  it("scrub 期间吞掉 pause/waiting；endScrub 恢复意图并只发一次 seeking", () => {
    const machine = createMachine()
    machine.load(item, "edited", 0)
    machine.reduce({ type: "playing", kind: "visual" }, readings())

    expect(machine.beginScrub(4, true)).toEqual([])
    expect(machine.getState().scrubbing).toBe(true)
    expect(machine.getState().intent).toBe("pause")

    expect(
      machine.reduce(
        { type: "pause", kind: "visual" },
        readings({ masterPaused: true }),
      ),
    ).toEqual([])
    expect(
      machine.reduce(
        { type: "waiting", kind: "visual" },
        readings({ masterPaused: true }),
      ),
    ).toEqual([])
    expect(machine.getState().buffering).toBe(false)

    expect(machine.endScrub(12)).toEqual([
      { type: "seeking", from: 4, to: 12, variant: "edited" },
    ])
    expect(machine.getState().scrubbing).toBe(false)
    expect(machine.getState().intent).toBe("play")
    expect(machine.getState().seeking).toBe(true)
  })
})
