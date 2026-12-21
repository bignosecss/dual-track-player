import type {
  MediaErrorLike,
  PlayerErrorCode,
  PlayerStatus,
  PlayerVariant,
  VariantPositionPolicy,
  VolumeLevel,
} from "../types"

/** 音量档位翻译（kernel.md §4）：UI 图标只消费这一个字符串。 */
export function volumeLevelOf(volume: number, muted: boolean): VolumeLevel {
  if (muted || volume <= 0) return "off"
  if (volume >= 0.75) return "high"
  if (volume >= 0.5) return "medium"
  return "low"
}

/** 媒体元素 error 归一（HTMLMediaElement.error.code 语义）。 */
export function classifyMediaError(
  error: MediaErrorLike | null,
): PlayerErrorCode {
  switch (error?.code) {
    case 2:
      return "network"
    case 3:
      return "decode"
    case 4:
      return "source-not-supported"
    default:
      return "unknown"
  }
}

/**
 * `play()` 被拒绝时的归类。
 *
 * - `autoplay-blocked`：`NotAllowedError` = 自动播放策略拦截
 *   （kernel.md §4 的 `blocked` 一等状态来源）；
 * - `superseded`：`AbortError` = 起播凭据**还没兑现就被我们自己打断**（pause / seek /
 *   换源）。这是"命令取代命令"，**不是资源失败**：元素与资源都好好的，最后一次命令说了算
 *   —— 归成 error 会让用户看到"资源加载失败"，可画面明明还能播；
 * - `failed`：其余拒绝才是真正的起播失败（归一成 `unknown`）。
 */
export type PlayRejection = "autoplay-blocked" | "superseded" | "failed"

function nameOf(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("name" in error)) {
    return null
  }
  const name = (error as { name?: unknown }).name
  return typeof name === "string" ? name : null
}

export function classifyPlayRejection(error: unknown): PlayRejection {
  const name = nameOf(error)
  if (name === "NotAllowedError") return "autoplay-blocked"
  if (name === "AbortError") return "superseded"
  return "failed"
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/**
 * 变体切换时的位置映射（kernel.md §7）。
 *
 * 语义：`variant.timeline.offset` = 该变体时间轴相对"作品全局时间轴"的起点（秒）。
 * 于是：全局时间 = 位置 + offset(from)；切到 to 后 位置 = 全局时间 - offset(to)。
 * - `reset`：从 0 开始（默认，与现状一致）；
 * - `identity`：位置数字不变；
 * - `offsetMap`：按 timeline.offset 换算；任一变体缺 offset 时退化为 `reset`
 *   （宁可从头播，也不要把用户丢到错误的时间点）。
 */
export function resolveVariantPosition(options: {
  policy: VariantPositionPolicy
  from: PlayerVariant | null
  to: PlayerVariant
  position: number
}): number {
  const { policy, from, to, position } = options
  if (!Number.isFinite(position) || position <= 0) return 0

  switch (policy.mode) {
    case "identity":
      return position
    case "offsetMap": {
      if (!from) return 0
      const fromOffset = from.timeline?.offset
      const toOffset = to.timeline?.offset
      if (fromOffset === undefined || toOffset === undefined) return 0
      const global = position + fromOffset
      return Math.max(0, global - toOffset)
    }
    case "reset":
    default:
      return 0
  }
}

/**
 * follower 视觉轨的期望位置：循环轨按 master 位置取模（与现状
 * `video.currentTime = time % videoDuration` 一致）。
 */
export function mapFollowerPosition(
  masterPosition: number,
  followerDuration: number,
  loop: boolean,
): number {
  if (!Number.isFinite(masterPosition) || masterPosition <= 0) return 0
  if (!loop) return masterPosition
  if (!Number.isFinite(followerDuration) || followerDuration <= 0) return 0
  return masterPosition % followerDuration
}

/** 取模后的最小偏差（两轨都循环/对齐时用于 drift 监控）。 */
export function normalizeDrift(drift: number, period: number): number {
  if (!Number.isFinite(drift)) return 0
  if (!Number.isFinite(period) || period <= 0) return drift
  const half = period / 2
  let d = drift % period
  if (d > half) d -= period
  if (d < -half) d += period
  return d
}

export interface StatusInput {
  hasItem: boolean
  hasVariant: boolean
  hasError: boolean
  masterReady: boolean
  hasPendingVariant: boolean
  ended: boolean
  intent: "play" | "pause"
  masterPaused: boolean
  hasPlayed: boolean
}

/**
 * `status` 的唯一派生规则（kernel.md §4）。
 *
 * 两个刻意的设计：
 * 1. **变体切换期间不回到 `loading`** —— `pendingVariant` 存在时保留原 status，
 *    用正交的 `buffering` 表达"正在缓冲新版本"（kernel.md §5/§7）；
 * 2. `ready` = 已加载但从未播过，让 UI 能区分"待起播"与"用户暂停"。
 */
export function statusOf(input: StatusInput): PlayerStatus {
  if (input.hasError) return "error"
  if (!input.hasItem || !input.hasVariant) return "idle"
  if (!input.masterReady && !input.hasPendingVariant) return "loading"
  if (input.ended) return "ended"
  if (input.intent === "play" && !input.masterPaused) return "playing"
  if (!input.hasPlayed) return "ready"
  return "paused"
}
