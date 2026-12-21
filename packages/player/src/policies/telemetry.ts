import type { Player, PlayerEventRecord } from "../types"

/**
 * 遥测策略骨架（kernel.md §8）。
 *
 * 只做两件事：**转发事件** + **累计会话统计**。传输（`POST /user/behavior`、
 * 分析 SDK）留在应用侧 —— 包不关心数据去哪，只保证"行为只有一个出口"。
 */
export interface PlayerSessionStats {
  /** 累计实际播放毫秒数（主时钟推进时间，不是单点位置）。 */
  playedMs: number
  /** 播放会话级计数：只认 master（完整版两端各发一次事件）。 */
  playCount: number
  /** 会话级计数：只认 master。 */
  pauseCount: number
  seekCount: number
  /** master（主时钟）的卡顿次数 —— "播放真的停了"。 */
  bufferCount: number
  /** follower 的卡顿次数 —— "画面跟不上、声音还在走"（kernel.md §5：遮罩只看 master）。 */
  followerBufferCount: number
  blockedCount: number
  errorCount: number
  variantChanges: number
  resyncCount: number
  /** 观测到的最大 drift（秒），同步质量监控指标。 */
  maxDrift: number
  lastPosition: number
  lastEventAt: number
}

export interface TelemetryPolicyOptions {
  onEvent?: (record: PlayerEventRecord) => void
  onStats?: (stats: Readonly<PlayerSessionStats>) => void
}

export interface TelemetryHandle {
  stats(): Readonly<PlayerSessionStats>
  reset(): void
  detach(): void
}

function emptyStats(): PlayerSessionStats {
  return {
    playedMs: 0,
    playCount: 0,
    pauseCount: 0,
    seekCount: 0,
    bufferCount: 0,
    followerBufferCount: 0,
    blockedCount: 0,
    errorCount: 0,
    variantChanges: 0,
    resyncCount: 0,
    maxDrift: 0,
    lastPosition: 0,
    lastEventAt: 0,
  }
}

export function attachTelemetryPolicy(
  player: Player,
  options: TelemetryPolicyOptions = {},
): TelemetryHandle {
  let stats = emptyStats()

  const unsubscribe = player.subscribeEvents((record) => {
    stats.lastEventAt = record.at
    switch (record.event.type) {
      case "play":
        // 完整版 master/follower 各发一次：统计的是"用户对播放器的操作"，
        // 不是元素级事件，所以只认 master（与 waiting/error 的归因同口径）。
        if (record.event.role === player.getSnapshot().group.master) {
          stats.playCount += 1
        }
        stats.lastPosition = record.event.position
        break
      case "pause":
        if (record.event.role === player.getSnapshot().group.master) {
          stats.pauseCount += 1
        }
        stats.lastPosition = record.event.position
        break
      case "seeked":
        stats.seekCount += 1
        stats.lastPosition = record.event.to
        break
      case "waiting": {
        // 主/从分开计：主时钟的卡顿才是"播放停了"，follower 的卡顿只影响画面。
        // 事件带的是轨的 kind（与 error.role 同口径），主从关系读装载后的快照。
        if (record.event.role === player.getSnapshot().group.master) {
          stats.bufferCount += 1
        } else {
          stats.followerBufferCount += 1
        }
        break
      }
      case "blocked":
        stats.blockedCount += 1
        break
      case "error":
        stats.errorCount += 1
        break
      case "variantchange":
        stats.variantChanges += 1
        break
      case "resync":
        stats.resyncCount += 1
        stats.maxDrift = Math.max(stats.maxDrift, Math.abs(record.event.drift))
        break
      case "heartbeat":
        // 累计观看时长以事件里的 playedMs 为准（由内核按主时钟累加）。
        stats.playedMs = Math.max(stats.playedMs, record.event.playedMs)
        stats.lastPosition = record.event.position
        break
      default:
        break
    }
    options.onStats?.(stats)
    options.onEvent?.(record)
  })

  return {
    stats: () => stats,
    reset: () => {
      stats = emptyStats()
    },
    detach: unsubscribe,
  }
}
