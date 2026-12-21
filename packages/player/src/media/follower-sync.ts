import { mapFollowerPosition } from "../core/derive"

/**
 * 完整版（音频主时钟 + 静音循环视觉轨）的输运同步规则（纯函数）。
 *
 * 两条轨共用一份播放器：
 * - 剪辑版：video 既是画面又是主时钟；
 * - 完整版：完整音频是**主时钟**（唯一的声音来源），剪辑视频是静音、循环的**视觉从轨**（follower）。
 *
 * 主时钟是 play/pause/seek/位置/状态的唯一权威。follower 永不驱动状态：它只接收
 * 这里规划出的对齐命令。`MediaGroup` 把元素读成快照，调 `planFollowerSync(trigger, snapshot)`，
 * 再落位返回的命令。任何 trigger 都不得 seek 主时钟。
 *
 * 为什么 `follower-canplay` 是 no-op
 * ---------------------------------
 * `canplay` 在**每一次** seek 完成后都会触发。在它的回调里写 `currentTime` 会发起下一次
 * seek，而下一次 seek 又产生下一个 `canplay` —— 一个停不下来的寻址循环（seek loop）。
 * 此时 follower 的 `currentTime` 几乎不前进，而主时钟还在走：画面冻住，声音继续。
 * 因此对齐必须是事件驱动且有限的：
 *
 * - **起播 / seek / loadedmetadata**：显式同步点（强制对齐，同点 0.05s 内不写）；
 * - **playing 恢复**（主时钟或 follower 自己）：被动对表，只有偏差 ≥ 0.15s 才落位；
 * - **follower-canplay**：永不对齐（只允许重试 `play()`，见 `MediaGroup`）。
 *
 * settling 守卫
 * -------------
 * 输运层每写一次 follower seek 就置 `followerSettling`。慢的（未缓冲的）seek 要等主时钟
 * 已经往前走了一段之后才送来它的 `playing` 帧；若在这一帧上做被动对表，会立刻再发起一次
 * seek —— 被动对表把自己重新武装成周期性的对齐循环。所以「我们自己下的 seek」之后的
 * 第一帧 `playing` 跳过被动对表：
 *
 * - 已缓冲的 seek 以 `seeked` 结束、没有 `playing` 事件：没有观察到卡顿时，`seeked`
 *   立即释放守卫，守卫不会卡死；
 * - 若 seek 之后 follower 报过 `waiting`/`stalled`：守卫保持到它的下一个 `playing` 帧
 *   （那一帧跳过被动对表），之后才允许按 0.15s 阈值恢复对表。
 *
 * 守卫在 load / pause / ended / error 时复位。
 */

/** 被动对表的阈值（秒）：偏差 ≥ 它才写 `currentTime`。 */
export const FOLLOWER_REALIGN_SECONDS = 0.15

/**
 * 强制对齐的同点判定阈值（秒）：follower 已经在目标位置附近就不写 `currentTime`
 * —— 哪怕另一次 seek 还在路上（同一目标的重复写入只会把它取消重来）。
 */
export const FOLLOWER_SAME_POSITION_SECONDS = 0.05

/** `HTMLMediaElement.HAVE_FUTURE_DATA`：数据足够继续向前播放。 */
const HAVE_FUTURE_DATA = 3

export type FollowerSyncTrigger =
  /** 主时钟 `playing` —— （重新）起播或恢复视觉从轨。 */
  | "start"
  /** follower 自己的 `playing` —— 第一帧，或卡顿后的恢复帧。 */
  | "follower-playing"
  /** 主时钟的显式落位：seek、seeked、播完重播。 */
  | "seek"
  /** follower 的 `loadedmetadata` —— 它一旦可寻址，做一次对齐。 */
  | "follower-loadedmetadata"
  /** follower 的 `canplay` —— 故意永不对齐（见模块注释）。 */
  | "follower-canplay"

export interface FollowerSyncSnapshot {
  masterTime: number
  masterPaused: boolean
  followerTime: number
  followerDuration: number
  followerPaused: boolean
  followerSeeking: boolean
  /** follower 的 `HTMLMediaElement.readyState`。 */
  followerReadyState: number
  /** follower 是否已为当前这次主时钟播放启动过。 */
  followerStarted: boolean
  /**
   * 输运层下的 seek 还没送来它的下一帧 `playing`：在此期间抑制被动对表。
   */
  followerSettling: boolean
}

export type FollowerSyncCommand =
  | { action: "none" }
  | { action: "seek"; time: number }

const NO_COMMAND: FollowerSyncCommand = { action: "none" }

function positiveDuration(value: number): number | undefined {
  return Number.isFinite(value) && value > 0 ? value : undefined
}

/**
 * 两条位置在循环时间轴上的有符号最短距离（秒）；任一位置非有限时返回 null。
 * 循环轨在回绕点会从末尾跳回 0，直接相减会把 0.04s 的偏差报成接近一整段时长。
 */
function followerDriftSeconds(
  currentTime: number,
  targetTime: number,
  followerDuration: number,
): number | null {
  if (!Number.isFinite(currentTime) || !Number.isFinite(targetTime)) {
    return null
  }
  let drift = currentTime - targetTime
  if (Number.isFinite(followerDuration) && followerDuration > 0) {
    const half = followerDuration / 2
    drift = ((drift % followerDuration) + followerDuration) % followerDuration
    if (drift > half) drift -= followerDuration
  }
  return drift
}

function alignCommand(
  snapshot: FollowerSyncSnapshot,
  threshold: number,
): FollowerSyncCommand {
  const duration = positiveDuration(snapshot.followerDuration)
  // 循环 follower 需要有限且为正的时长：没有它，目标会退回 0，对齐会把画面钉在
  // 0 直到 metadata 到达。`follower-loadedmetadata` 会重新做一次强制对齐。
  if (duration === undefined) return NO_COMMAND
  const target = mapFollowerPosition(snapshot.masterTime, duration, true)
  const drift = followerDriftSeconds(snapshot.followerTime, target, duration)
  if (drift === null || Math.abs(drift) >= threshold) {
    return { action: "seek", time: target }
  }
  return NO_COMMAND
}

/** 只有两条轨都在正常向前播放时才做被动对齐。 */
function canAlignPassively(snapshot: FollowerSyncSnapshot): boolean {
  return (
    !snapshot.masterPaused &&
    !snapshot.followerPaused &&
    !snapshot.followerSeeking &&
    snapshot.followerReadyState >= HAVE_FUTURE_DATA
  )
}

/**
 * 决定一次输运事件是否应该移动视觉从轨。
 *
 * 纯函数：调用方把元素状态读成快照，再把返回的 `seek` 命令落到 follower 上。
 * 任何 trigger 都不会 seek 主时钟。
 */
export function planFollowerSync(
  trigger: FollowerSyncTrigger,
  snapshot: FollowerSyncSnapshot,
): FollowerSyncCommand {
  switch (trigger) {
    case "follower-canplay":
      return NO_COMMAND
    case "follower-playing":
      if (!snapshot.followerStarted || snapshot.followerSettling) {
        return NO_COMMAND
      }
      if (!canAlignPassively(snapshot)) return NO_COMMAND
      return alignCommand(snapshot, FOLLOWER_REALIGN_SECONDS)
    case "start": {
      const starting = !snapshot.followerStarted || snapshot.followerPaused
      if (starting) return alignCommand(snapshot, FOLLOWER_SAME_POSITION_SECONDS)
      if (snapshot.followerSettling) return NO_COMMAND
      if (!canAlignPassively(snapshot)) return NO_COMMAND
      return alignCommand(snapshot, FOLLOWER_REALIGN_SECONDS)
    }
    case "seek":
    case "follower-loadedmetadata":
      return alignCommand(snapshot, FOLLOWER_SAME_POSITION_SECONDS)
  }
}
