import fc from "fast-check"

import { createPlayer } from "../../core/player"
import type {
  MediaEventType,
  MediaKind,
  PlayerEvent,
  PlayerItem,
  PlayerSnapshot,
} from "../../types"
import { createFakeAdapter, type FakeMediaAdapter } from "../fake-adapter"

/**
 * PBT 场景：一段随机的「命令 + 媒体事件」序列，以及驱动它的假元素时间线。
 *
 * 生成器只造**物理上可能**的媒体行为（时长有限、事件属于该轨），
 * 让不变量失败指向内核逻辑，而不是造出了浏览器不会给的状态。
 */
export interface Scenario {
  autoPlay: boolean
  volume: number
  muted: boolean
  playbackRate: number
  durations: { visual: number; audio: number }
  initialVariant: string
  actions: Action[]
}

type RejectPlay = "not-allowed" | "aborted" | "generic" | null

type MediaEventName = Extract<
  MediaEventType,
  | "play"
  | "playing"
  | "pause"
  | "waiting"
  | "timeupdate"
  | "progress"
  | "ended"
  | "volumechange"
  | "ratechange"
  | "emptied"
>

type CommandSpec =
  | { type: "play" }
  | { type: "pause" }
  | { type: "togglePlay" }
  | { type: "seek"; time: number }
  | { type: "seekBy"; delta: number }
  | { type: "scrubStart"; time: number }
  | { type: "scrubTo"; time: number }
  | { type: "scrubEnd"; time: number }
  | { type: "scrubCancel" }
  | { type: "selectVariant"; id: string }
  | { type: "setVolume"; value: number }
  | { type: "setMuted"; muted: boolean }
  | { type: "toggleMute" }
  | { type: "setPlaybackRate"; value: number }
  | { type: "setTextTrackEnabled"; enabled: boolean }
  | { type: "loadSame" }
  | { type: "loadRefreshed" }
  | { type: "loadOther" }
  | { type: "reload" }
  | { type: "flushHeartbeat" }
  | { type: "setTelemetryContext" }

type Action =
  | { type: "command"; command: CommandSpec }
  | { type: "ready"; role: MediaKind }
  | { type: "seeked"; role: MediaKind }
  /** 单独触发一次 `canplay`（不夹带 loadedmetadata，用来钉住「canplay 永不对齐」）。 */
  | { type: "canplay"; role: MediaKind }
  | { type: "media"; role: MediaKind; event: MediaEventName }
  | { type: "error"; role: MediaKind; code: 2 | 3 | 4 }
  | { type: "rejectPlay"; role: MediaKind; value: RejectPlay }

interface AdapterState {
  currentTime: number
  paused: boolean
  readyState: number
  seeking: boolean
  volume: number
  muted: boolean
  playbackRate: number
  duration: number
  src: string | null
}

export interface StepRecord {
  action: Action
  item: PlayerItem
  before: PlayerSnapshot
  after: PlayerSnapshot
  events: PlayerEvent[]
  adapters: Record<MediaKind, AdapterState>
}

export interface Trace {
  scenario: Scenario
  steps: StepRecord[]
}

// ── 固定素材 ────────────────────────────────────────────────

const BOTH_VARIANT = "both"
const VISUAL_ONLY_VARIANT = "visual-only"
const AUDIO_ONLY_VARIANT = "audio-only"
const UNAVAILABLE_VARIANT = "unavailable"

/** 主从的主场景：完整版（音频主时钟 + 循环视觉轨）。 */
const ITEM: PlayerItem = {
  id: "item",
  title: "主素材",
  defaultVariant: BOTH_VARIANT,
  variants: [
    {
      id: BOTH_VARIANT,
      available: true,
      timeline: { offset: 0 },
      tracks: [
        { kind: "visual", src: "visual-both.mp4", loop: true },
        { kind: "audio", src: "audio-both.mp3" },
      ],
    },
    {
      id: VISUAL_ONLY_VARIANT,
      available: true,
      timeline: { offset: 0 },
      tracks: [{ kind: "visual", src: "visual-only.mp4" }],
    },
    {
      id: AUDIO_ONLY_VARIANT,
      available: true,
      timeline: { offset: 10 },
      tracks: [{ kind: "audio", src: "audio-only.mp3" }],
    },
    {
      id: UNAVAILABLE_VARIANT,
      available: false,
      tracks: [{ kind: "visual", src: "visual-unavailable.mp4" }],
    },
  ],
}

/** 同一媒体的新元数据（cue / 标题）：触发 `load` 的"刷新不重装"分支。 */
const REFRESHED_ITEM: PlayerItem = {
  ...ITEM,
  title: "主素材（元数据已更新）",
  variants: ITEM.variants.map((variant) =>
    variant.id === BOTH_VARIANT
      ? {
          ...variant,
          cues: [{ id: "cue-1", start: 0, end: 5, text: "新到的歌词" }],
        }
      : variant,
  ),
}

/** 另一条作品：`load` 必须发 `sourcechange`。 */
const OTHER_ITEM: PlayerItem = {
  id: "other",
  title: "另一条",
  defaultVariant: "other-both",
  variants: [
    {
      id: "other-both",
      available: true,
      tracks: [
        { kind: "visual", src: "other-visual.mp4", loop: true },
        { kind: "audio", src: "other-audio.mp3" },
      ],
    },
    {
      id: "other-audio",
      available: true,
      tracks: [{ kind: "audio", src: "other-audio-only.mp3" }],
    },
  ],
}

const ALL_VARIANT_IDS = [
  BOTH_VARIANT,
  VISUAL_ONLY_VARIANT,
  AUDIO_ONLY_VARIANT,
  UNAVAILABLE_VARIANT,
  "other-both",
  "other-audio",
  "missing",
]

// ── 执行 ────────────────────────────────────────────────────

function adapterState(adapter: FakeMediaAdapter): AdapterState {
  return {
    currentTime: adapter.currentTime,
    paused: adapter.paused,
    readyState: adapter.readyState,
    seeking: adapter.seeking,
    volume: adapter.volume,
    muted: adapter.muted,
    playbackRate: adapter.playbackRate,
    duration: adapter.duration,
    src: adapter.src,
  }
}

function dispatchSpec(
  player: ReturnType<typeof createPlayer>,
  spec: CommandSpec,
  current: PlayerItem,
  before: PlayerSnapshot,
): PlayerItem {
  switch (spec.type) {
    case "loadSame": {
      player.dispatch({
        type: "load",
        item: current,
        variant: before.variant ?? current.defaultVariant,
      })
      return current
    }
    case "loadRefreshed": {
      const variant = REFRESHED_ITEM.variants.some(
        (candidate) => candidate.id === before.variant,
      )
        ? (before.variant as string)
        : REFRESHED_ITEM.defaultVariant
      player.dispatch({ type: "load", item: REFRESHED_ITEM, variant })
      return REFRESHED_ITEM
    }
    case "loadOther": {
      player.dispatch({
        type: "load",
        item: OTHER_ITEM,
        variant: OTHER_ITEM.defaultVariant,
      })
      return OTHER_ITEM
    }
    case "reload": {
      player.dispatch({ type: "reload" })
      return current
    }
    case "flushHeartbeat": {
      player.flushHeartbeat()
      return current
    }
    case "setTelemetryContext": {
      player.dispatch({ type: "setTelemetryContext", patch: { scene: "pbt" } })
      return current
    }
    default: {
      player.dispatch(spec)
      return current
    }
  }
}

/**
 * 跑一段场景，记录每一步的「动作 / 快照前后 / 事件 / 适配器读数」。
 *
 * 同步执行：假 adapter 的 `autoPlaying` 关闭、主场景不注入 `rejectPlay`，
 * 因此没有需要等待的微任务。`rejectPlay` 只由单独的确定性用例覆盖。
 */
export function runScenario(scenario: Scenario): Trace {
  const visual = createFakeAdapter({
    duration: scenario.durations.visual,
    readyTiming: "manual",
    autoPlaying: false,
    label: "visual",
  })
  const audio = createFakeAdapter({
    duration: scenario.durations.audio,
    readyTiming: "manual",
    autoPlaying: false,
    label: "audio",
  })
  const adapters: Record<MediaKind, FakeMediaAdapter> = { visual, audio }

  const player = createPlayer({
    adapters,
    autoPlay: scenario.autoPlay,
    volume: scenario.volume,
    muted: scenario.muted,
    playbackRate: scenario.playbackRate,
    heartbeatMs: 0,
  })

  let events: PlayerEvent[] = []
  player.subscribeEvents((record) => events.push(record.event))

  let current = ITEM
  player.dispatch({
    type: "load",
    item: current,
    variant: scenario.initialVariant,
  })

  const steps: StepRecord[] = []
  for (const action of scenario.actions) {
    const before = player.getSnapshot()
    events = []
    switch (action.type) {
      case "command":
        current = dispatchSpec(player, action.command, current, before)
        break
      case "ready":
        adapters[action.role].emitReady()
        break
      case "seeked":
        adapters[action.role].emitSeeked()
        break
      case "canplay":
        adapters[action.role].emit("canplay")
        break
      case "media": {
        const adapter = adapters[action.role]
        // pause 走真实元素行为（只有真在播才会发事件）；其余事件只做信号。
        if (action.event === "pause") adapter.pause()
        else adapter.emit(action.event)
        break
      }
      case "error":
        adapters[action.role].emitError({ code: action.code })
        break
      case "rejectPlay":
        adapters[action.role].setRejectPlay(action.value)
        break
    }
    steps.push({
      action,
      item: current,
      before,
      after: player.getSnapshot(),
      events,
      adapters: {
        visual: adapterState(visual),
        audio: adapterState(audio),
      },
    })
  }

  player.destroy()
  return { scenario, steps }
}

// ── 生成器 ──────────────────────────────────────────────────

const roleArb = fc.constantFrom<MediaKind>("visual", "audio")
const timeArb = fc.oneof(
  fc.double({ min: -50, max: 300, noNaN: true, noDefaultInfinity: true }),
  fc.constantFrom(0, -1, 1e6),
)
const volumeArb = fc.oneof(
  fc.double({ min: -1, max: 2, noNaN: true, noDefaultInfinity: true }),
  fc.constantFrom(0, 1, 0.5),
)
const rateArb = fc.oneof(
  fc.double({ min: 0, max: 10, noNaN: true, noDefaultInfinity: true }),
  fc.constantFrom(0.25, 1, 4),
)
const variantArb = fc.constantFrom(...ALL_VARIANT_IDS)

const commandArb: fc.Arbitrary<CommandSpec> = fc.oneof(
  fc.constant<CommandSpec>({ type: "play" }),
  fc.constant<CommandSpec>({ type: "pause" }),
  fc.constant<CommandSpec>({ type: "togglePlay" }),
  fc.record({ type: fc.constant("seek" as const), time: timeArb }),
  fc.record({ type: fc.constant("seekBy" as const), delta: timeArb }),
  fc.record({ type: fc.constant("scrubStart" as const), time: timeArb }),
  fc.record({ type: fc.constant("scrubTo" as const), time: timeArb }),
  fc.record({ type: fc.constant("scrubEnd" as const), time: timeArb }),
  fc.constant<CommandSpec>({ type: "scrubCancel" }),
  fc.record({ type: fc.constant("selectVariant" as const), id: variantArb }),
  fc.record({ type: fc.constant("setVolume" as const), value: volumeArb }),
  fc.record({ type: fc.constant("setMuted" as const), muted: fc.boolean() }),
  fc.constant<CommandSpec>({ type: "toggleMute" }),
  fc.record({ type: fc.constant("setPlaybackRate" as const), value: rateArb }),
  fc.record({
    type: fc.constant("setTextTrackEnabled" as const),
    enabled: fc.boolean(),
  }),
  fc.constant<CommandSpec>({ type: "loadSame" }),
  fc.constant<CommandSpec>({ type: "loadRefreshed" }),
  fc.constant<CommandSpec>({ type: "loadOther" }),
  fc.constant<CommandSpec>({ type: "reload" }),
  fc.constant<CommandSpec>({ type: "flushHeartbeat" }),
  fc.constant<CommandSpec>({ type: "setTelemetryContext" }),
)

const mediaEventArb = fc.constantFrom<MediaEventName>(
  "play",
  "playing",
  "pause",
  "waiting",
  "timeupdate",
  "progress",
  "ended",
  "volumechange",
  "ratechange",
  "emptied",
)

const actionArb: fc.Arbitrary<Action> = fc.oneof(
  fc.record({ type: fc.constant("command" as const), command: commandArb }),
  fc.record({ type: fc.constant("ready" as const), role: roleArb }),
  fc.record({ type: fc.constant("seeked" as const), role: roleArb }),
  fc.record({ type: fc.constant("canplay" as const), role: roleArb }),
  fc.record({
    type: fc.constant("media" as const),
    role: roleArb,
    event: mediaEventArb,
  }),
  fc.record({
    type: fc.constant("error" as const),
    role: roleArb,
    code: fc.constantFrom<2 | 3 | 4>(2, 3, 4),
  }),
)

export const scenarioArb: fc.Arbitrary<Scenario> = fc.record({
  autoPlay: fc.boolean(),
  volume: volumeArb,
  muted: fc.boolean(),
  playbackRate: rateArb,
  durations: fc.record({
    visual: fc.double({
      min: 1,
      max: 120,
      noNaN: true,
      noDefaultInfinity: true,
    }),
    audio: fc.double({
      min: 1,
      max: 120,
      noNaN: true,
      noDefaultInfinity: true,
    }),
  }),
  initialVariant: fc.constantFrom(
    BOTH_VARIANT,
    VISUAL_ONLY_VARIANT,
    AUDIO_ONLY_VARIANT,
  ),
  actions: fc.array(actionArb, { minLength: 8, maxLength: 40 }),
})

// ── 确定性覆盖场景（保证每个不变量至少被触发一次） ────────────

function fixed(actions: Action[]): Scenario {
  return {
    autoPlay: true,
    volume: 0.8,
    muted: false,
    playbackRate: 1,
    durations: { visual: 12, audio: 40 },
    initialVariant: BOTH_VARIANT,
    actions,
  }
}

export const FIXED_SCENARIOS: Scenario[] = [
  fixed([
    { type: "ready", role: "audio" },
    { type: "ready", role: "visual" },
    { type: "command", command: { type: "play" } },
    { type: "media", role: "audio", event: "playing" },
    { type: "media", role: "visual", event: "playing" },
    { type: "command", command: { type: "seek", time: 5 } },
    { type: "seeked", role: "audio" },
    { type: "canplay", role: "visual" },
    { type: "media", role: "visual", event: "playing" },
    { type: "command", command: { type: "pause" } },
  ]),
  fixed([
    { type: "ready", role: "audio" },
    { type: "ready", role: "visual" },
    { type: "command", command: { type: "scrubStart", time: 2 } },
    { type: "command", command: { type: "scrubTo", time: 6 } },
    { type: "command", command: { type: "scrubTo", time: 9 } },
    { type: "command", command: { type: "scrubEnd", time: 9 } },
    { type: "seeked", role: "audio" },
    { type: "error", role: "visual", code: 3 },
  ]),
  fixed([
    { type: "ready", role: "audio" },
    { type: "ready", role: "visual" },
    {
      type: "command",
      command: { type: "selectVariant", id: VISUAL_ONLY_VARIANT },
    },
    { type: "ready", role: "visual" },
    {
      type: "command",
      command: { type: "selectVariant", id: AUDIO_ONLY_VARIANT },
    },
    { type: "ready", role: "audio" },
    { type: "error", role: "visual", code: 3 },
  ]),
  fixed([
    {
      type: "command",
      command: { type: "selectVariant", id: VISUAL_ONLY_VARIANT },
    },
    {
      type: "command",
      command: { type: "selectVariant", id: AUDIO_ONLY_VARIANT },
    },
    { type: "ready", role: "audio" },
    { type: "ready", role: "visual" },
  ]),
  fixed([
    { type: "command", command: { type: "seek", time: 10 } },
    { type: "ready", role: "audio" },
    { type: "ready", role: "visual" },
    { type: "command", command: { type: "loadSame" } },
    { type: "command", command: { type: "loadRefreshed" } },
    { type: "command", command: { type: "reload" } },
    { type: "command", command: { type: "flushHeartbeat" } },
    { type: "media", role: "audio", event: "ended" },
    { type: "error", role: "audio", code: 3 },
  ]),
]
