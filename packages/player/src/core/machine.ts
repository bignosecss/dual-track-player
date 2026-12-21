import type { GroupReadings, GroupSignal } from "../media/group"
import type {
  PlayerCue,
  PlayerError,
  PlayerEvent,
  PlayerItem,
  PlayerStatus,
  PlayerVariant,
} from "../types"
import { classifyMediaError, classifyPlayRejection, statusOf } from "./derive"

/**
 * 播放状态机（kernel.md §3/§4）。
 *
 * 只持有**意图与离散状态**（intent / pendingVariant / seeking / blocked / error …），
 * 媒体真相（位置、时长、缓冲、音量、就绪）一律现读 `MediaGroup.readings()`，
 * 因此不存在"两份真相"的机会。
 */
export interface MachineState {
  item: PlayerItem | null
  variantId: string | null
  pendingVariantId: string | null
  intent: "play" | "pause"
  hasPlayed: boolean
  ended: boolean
  seeking: boolean
  seekFrom: number
  seekTarget: number
  /** 拖动进度条进行中的实时预览（与 `seeking` 正交，见 `PlayerSnapshot.scrubbing`）。 */
  scrubbing: boolean
  /** 开始拖动时的主时钟位置（正式 seek 的 `from`）。 */
  scrubFrom: number
  /** 拖动前是否在播：`scrubEnd` 据此恢复意图。 */
  scrubWasPlaying: boolean
  buffering: boolean
  blocked: boolean
  error: PlayerError | null
  /** follower 的错误只进健康度，不影响 status（kernel.md §3）。 */
  followerError: PlayerError | null
  textTrackEnabled: boolean
  context: Record<string, string | number>
}

export interface PlayerMachineOptions {
  autoPlay: boolean
  textTrackEnabled: boolean
  context: Record<string, string | number>
}

/** 按 id 取某个条目里的变体（与 state 无关，供 `isSameLoad` 比较新旧条目）。 */
function variantOf(item: PlayerItem, id: string | null): PlayerVariant | null {
  if (!id) return null
  return item.variants.find((variant) => variant.id === id) ?? null
}

/**
 * 媒体身份 = 轨道集合（kind + src）。
 * `cues`/`label`/`timeline` **不参与**：它们不是媒体身份（位置映射经 `selectVariant` 生效），
 * 而 `src` 变化（重新签名的 URL）必须算成新媒体 —— 否则元素会一直用旧地址。
 */
function sameTracks(a: PlayerVariant | null, b: PlayerVariant | null): boolean {
  if (!a || !b) return a === b
  if (a.tracks.length !== b.tracks.length) return false
  const key = (variant: PlayerVariant) =>
    variant.tracks
      .map((track) => `${track.kind}:${track.src}`)
      .sort()
      .join("|")
  return key(a) === key(b)
}

export class PlayerMachine {
  private state: MachineState
  private readonly autoPlay: boolean
  /**
   * 最近一次"稳定"status。变体切换期间（pendingVariantId 非空）冻结返回它 ——
   * 新 master 还没起播时若实时派生，会瞬间闪成 paused（kernel.md §5/§7：切换期间 status 不变，
   * 等待由正交的 buffering 表达）。
   */
  private lastStableStatus: PlayerStatus = "idle"

  constructor(options: PlayerMachineOptions) {
    this.autoPlay = options.autoPlay
    this.state = {
      item: null,
      variantId: null,
      pendingVariantId: null,
      intent: options.autoPlay ? "play" : "pause",
      hasPlayed: false,
      ended: false,
      seeking: false,
      seekFrom: 0,
      seekTarget: 0,
      scrubbing: false,
      scrubFrom: 0,
      scrubWasPlaying: false,
      buffering: false,
      blocked: false,
      error: null,
      followerError: null,
      textTrackEnabled: options.textTrackEnabled,
      context: options.context,
    }
  }

  getState(): Readonly<MachineState> {
    return this.state
  }

  variantById(id: string | null): PlayerVariant | null {
    if (!id || !this.state.item) return null
    return this.state.item.variants.find((v) => v.id === id) ?? null
  }

  currentVariant(): PlayerVariant | null {
    return this.variantById(this.state.variantId)
  }

  /** 事件里用的变体标识：切换中优先报 pending（切换提交前的归因更准确）。 */
  private variantLabel(): string | null {
    return this.state.variantId ?? this.state.pendingVariantId
  }

  status(readings: GroupReadings): PlayerStatus {
    if (this.state.pendingVariantId !== null) return this.lastStableStatus
    const next = this.computeStatus(readings)
    this.lastStableStatus = next
    return next
  }

  private computeStatus(readings: GroupReadings): PlayerStatus {
    return statusOf({
      hasItem: this.state.item !== null,
      hasVariant: this.state.variantId !== null,
      hasError: this.state.error !== null,
      masterReady: readings.masterReady,
      hasPendingVariant: this.state.pendingVariantId !== null,
      ended: this.state.ended,
      intent: this.state.intent,
      // seek 期间元素会被主动 pause（kernel.md §5 协议）：status 以意图为准，
      // 否则进度条拖动会让播放/暂停按钮闪一下"暂停"。
      masterPaused: readings.masterPaused && !this.state.seeking,
      hasPlayed: this.state.hasPlayed,
    })
  }

  /** 当前版本（含切换中未提交前的旧版本）的 cue 列表。 */
  cues(): PlayerCue[] | undefined {
    return this.currentVariant()?.cues
  }

  activeCue(readings: GroupReadings): PlayerCue | null {
    const cues = this.cues()
    if (!cues || cues.length === 0) return null
    const position = readings.masterPosition
    return (
      cues.find((cue) => position >= cue.start && position < cue.end) ?? null
    )
  }

  // ── 命令侧（由 player 调用；返回要发布的事件） ──────────────

  /**
   * `load` 的幂等判定（kernel.md §3）：同一「条目 + 变体 + 媒体轨」视为**已装载**。
   *
   * 为什么需要：展示面切换会重挂载播放器组件并再发一次 `load`。照旧重置状态并发
   * `sourcechange`，续播策略会立刻回一个 seek —— 慢设备上就是切面瞬间的 waiting/重缓冲
   * （e2e `player-single-instance` 的失败根因）。强制重载走 `reload` 命令，不经过这里。
   *
   * 不算同一媒体的情况：换了条目、换了变体、同条目换了 src（重新签名 URL）、
   * 当前处于 error（重复 `load` 视作重试意图）。
   */
  isSameLoad(item: PlayerItem, variantId: string | null): boolean {
    const previous = this.state.item
    if (!previous || this.state.error) return false
    if (previous.id !== item.id || this.state.variantId !== variantId) {
      return false
    }
    return sameTracks(
      variantOf(previous, variantId),
      variantOf(item, variantId),
    )
  }

  /**
   * 同一媒体的**元数据刷新**（`load` 幂等命中时调用）：只换条目对象，
   * 不碰播放状态、不发 `sourcechange`、不重新装载媒体。
   *
   * 为什么需要：媒体身份按 `kind + src` 判定，而 `cues`/`label`/`aspectRatio` 等
   * 不属于媒体身份。若直接 no-op，异步补到的歌词或封面会被旧对象挡住。
   */
  refreshItem(item: PlayerItem): void {
    this.state.item = item
  }

  /**
   * 装载新条目：重置状态 + 发 `sourcechange`（带上**装载瞬间的累计播放毫秒**）。
   *
   * `playedMs` 由调用方（`applyLoad`）在这次装载前读到并传入，语义是"这个新条目
   * 的时长基准"：应用侧用它把"当前读数 − 基准"算成该条目的时长，因此装载到
   * 第一拍之间的播放时间不会再被丢掉（详见 `types.ts` 的 `sourcechange` 注释）。
   */
  load(
    item: PlayerItem,
    variantId: string | null,
    playedMs: number,
  ): PlayerEvent[] {
    this.state.item = item
    this.state.variantId = variantId
    this.state.pendingVariantId = null
    this.state.error = null
    this.state.followerError = null
    this.state.hasPlayed = false
    this.state.ended = false
    this.state.blocked = false
    this.state.buffering = false
    this.state.seeking = false
    this.state.seekFrom = 0
    this.state.seekTarget = 0
    this.state.scrubbing = false
    this.state.scrubFrom = 0
    this.state.scrubWasPlaying = false
    this.state.intent = this.autoPlay ? "play" : "pause"
    return variantId
      ? [
          {
            type: "sourcechange",
            itemId: item.id,
            variant: variantId,
            playedMs,
          },
        ]
      : []
  }

  setIntent(intent: "play" | "pause"): void {
    this.state.intent = intent
    if (intent === "play") {
      // 用户主动起播：清掉"被拒/已播完"的残留，让 status 能回到 playing。
      this.state.blocked = false
      this.state.ended = false
    }
  }

  /** 开始切换变体：保留 status，用 buffering 表达等待（kernel.md §5/§7）。 */
  beginVariantSwitch(id: string, readings: GroupReadings): void {
    // 显式冻结"切换前"的 status，避免依赖调用方此前是否读过 status。
    const stable = this.computeStatus(readings)
    // 错误态不冻结：下面会清空 error，继续报 error 就是"有失败态、没有失败内容"，
    // UI 只能渲染一个空遮罩。重试另一个变体本身就是"正在加载"。
    this.lastStableStatus = stable === "error" ? "loading" : stable
    this.state.pendingVariantId = id
    this.state.buffering = true
    this.state.error = null
    this.state.ended = false
    // 切版本会换 master；拖动预览必须作废，不能把旧时间轴的意图带过去。
    this.state.scrubbing = false
  }

  /**
   * 开始拖动预览：记录"拖动前是否在播"和起点，把意图落到 pause。
   *
   * **不产生事件**：拖动不是一次真正的 pause/seek，事件流（telemetry）只应在
   * `scrubEnd` 时看到一次 seeking/seeked。拖动期间元素被 pause 发出的 `pause`
   * 信号由 `reduce` 按 `scrubbing` 吞掉。
   */
  beginScrub(from: number, wasPlaying: boolean): PlayerEvent[] {
    this.state.scrubbing = true
    this.state.scrubFrom = from
    this.state.scrubWasPlaying = wasPlaying
    this.state.intent = "pause"
    this.state.seeking = false
    this.state.seekFrom = 0
    this.state.seekTarget = 0
    this.state.buffering = false
    this.state.ended = false
    return []
  }

  /**
   * 结束拖动：恢复拖动前的播放意图，并走一次正式 seek 协议（只发一对 seeking/seeked）。
   */
  endScrub(to: number): PlayerEvent[] {
    const from = this.state.scrubFrom
    const wasPlaying = this.state.scrubWasPlaying
    this.state.scrubbing = false
    this.state.intent = wasPlaying ? "play" : "pause"
    if (wasPlaying) {
      this.state.blocked = false
      this.state.ended = false
    }
    return this.beginSeek(from, to, wasPlaying)
  }

  /**
   * 取消拖动（按下但没改值 / 系统取消）：**不产生 seek 事件**，只恢复拖动前的意图。
   * 调用方负责在 `wasPlaying` 时把 transport 重新拉起来。
   */
  cancelScrub(): boolean {
    const wasPlaying = this.state.scrubWasPlaying
    this.state.scrubbing = false
    this.state.intent = wasPlaying ? "play" : "pause"
    this.state.buffering = false
    this.state.seeking = false
    if (wasPlaying) {
      this.state.blocked = false
      this.state.ended = false
    }
    return wasPlaying
  }

  beginSeek(from: number, to: number, wasPlaying: boolean): PlayerEvent[] {
    this.state.seeking = true
    this.state.seekFrom = from
    this.state.seekTarget = to
    this.state.ended = false
    if (wasPlaying) this.state.buffering = true
    const variant = this.variantLabel()
    return variant ? [{ type: "seeking", from, to, variant }] : []
  }

  setTextTrackEnabled(enabled: boolean): PlayerEvent[] {
    this.state.textTrackEnabled = enabled
    return [{ type: "texttrackchange", enabled }]
  }

  setContext(patch: Record<string, string | number>): void {
    this.state.context = { ...this.state.context, ...patch }
  }

  heartbeat(readings: GroupReadings): PlayerEvent[] {
    const variant = this.variantLabel()
    if (!variant) return []
    return [
      {
        type: "heartbeat",
        position: readings.masterPosition,
        duration: readings.masterDuration,
        playedMs: readings.playedMs,
        variant,
      },
    ]
  }

  // ── 媒体信号 → 状态迁移 + 事件（kernel.md §3：只有这里能改状态） ──

  reduce(signal: GroupSignal, readings: GroupReadings): PlayerEvent[] {
    const events: PlayerEvent[] = []
    const variant = this.variantLabel()
    const position = readings.masterPosition

    switch (signal.type) {
      case "ready": {
        // 变体切换的**提交点**：新 master 就绪后才改 `variant`，避免 UI 撒谎。
        if (this.state.pendingVariantId && readings.masterReady) {
          const from = this.state.variantId
          this.state.variantId = this.state.pendingVariantId
          this.state.pendingVariantId = null
          events.push({
            type: "variantchange",
            from,
            to: this.state.variantId,
            position,
          })
        }
        if (this.state.pendingVariantId === null) this.state.buffering = false
        return events
      }

      case "emptied": {
        if (signal.kind === readings.masterKind) this.state.buffering = true
        return events
      }

      case "loadedmetadata":
      case "durationchange":
      case "timeupdate":
      case "seeking":
      case "progress":
        // 只影响读数（快照读的是 readings），不产生语义事件。
        return events

      case "play": {
        if (signal.kind === readings.masterKind) this.state.blocked = false
        if (variant) {
          events.push({
            type: "play",
            role: signal.kind,
            position,
            variant,
          })
        }
        return events
      }

      case "playing": {
        if (signal.kind === readings.masterKind) {
          this.state.hasPlayed = true
          this.state.buffering = false
          this.state.blocked = false
        }
        if (variant) {
          events.push({
            type: "playing",
            role: signal.kind,
            position,
            variant,
          })
        }
        return events
      }

      case "pause": {
        // seek / scrub 期间元素会被主动 pause：冻结 status，收尾交给 seeked（kernel.md §5）。
        if (this.state.seeking || this.state.scrubbing) return events
        if (variant) {
          events.push({
            type: "pause",
            role: signal.kind,
            position,
            variant,
          })
        }
        return events
      }

      case "waiting": {
        // 拖动预览会主动落位到未缓冲区域；这时的 waiting 不是"播放卡住"，
        // 不置 buffering、也不发事件（否则拖动全程遮罩闪烁、bufferCount 虚高）。
        if (this.state.scrubbing) return events
        if (signal.kind === readings.masterKind) this.state.buffering = true
        if (variant) {
          events.push({
            type: "waiting",
            role: signal.kind,
            position,
            variant,
          })
        }
        return events
      }

      case "seeked": {
        if (signal.kind === readings.masterKind && this.state.seeking) {
          const from = this.state.seekFrom
          this.state.seeking = false
          if (variant) {
            events.push({
              type: "seeked",
              from,
              to: this.state.seekTarget,
              variant,
            })
          }
        }
        return events
      }

      case "ended": {
        if (signal.kind !== readings.masterKind) return events
        this.state.ended = true
        this.state.intent = "pause"
        if (variant) events.push({ type: "ended", position, variant })
        return events
      }

      case "volumechange":
      case "ratechange":
        // 命令侧已发事件；元素信号只用于触发快照重算。
        return events

      case "error": {
        const code = classifyMediaError(signal.error)
        const error: PlayerError = {
          code,
          message: signal.error?.message,
          position,
          variant: variant ?? "",
        }
        if (signal.kind === readings.masterKind) {
          this.state.error = error
          this.state.buffering = false
          this.state.scrubbing = false
          // 切换新变体时源坏了：丢掉 pending（variant 不提交）。应用可再
          // dispatch selectVariant 回退到原版本 —— 自动回退策略见 P4。
          this.state.pendingVariantId = null
        } else {
          this.state.followerError = error
        }
        events.push({
          type: "error",
          code,
          role: signal.kind,
          position,
          variant: variant ?? "",
          message: signal.error?.message,
        })
        return events
      }

      case "play-failed": {
        const rejection = classifyPlayRejection(signal.error)
        if (rejection === "autoplay-blocked") {
          // 自动播放被拒：一等状态 blocked（kernel.md §4），不是错误。
          this.state.blocked = true
          this.state.intent = "pause"
          if (variant) events.push({ type: "blocked", position, variant })
          return events
        }
        // 起播凭据被后续命令作废（`AbortError`：pause / seek / 换源）：**命令取代命令**，
        // 不是资源失败 —— 不改状态、不发事件。用户连点空格或按 ←/→ 时那条
        // "资源加载失败"就是从这里误报出去的（画面其实还能播）。
        if (rejection === "superseded") return events
        this.state.error = {
          code: "unknown",
          position,
          variant: variant ?? "",
        }
        events.push({
          type: "error",
          code: "unknown",
          role: readings.masterKind ?? "visual",
          position,
          variant: variant ?? "",
        })
        return events
      }

      default:
        return events
    }
  }
}
