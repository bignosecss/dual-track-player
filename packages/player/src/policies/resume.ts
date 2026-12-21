import type { Player } from "../types"

/**
 * 续播策略（kernel.md §9）：机制进包、存储留应用。
 *
 * 三个设计点：
 * - 不依赖 effect 声明顺序这类隐式时序 —— 位置在 `loadedmetadata` 时由
 *   `MediaGroup` 落位；
 * - 不读 loop 视频的 `currentTime`：快照的 `currentTime` 恒为 **master** 位置；
 * - 存储可注入：会话内用内存实现，跨会话/跨设备换成服务端实现即可，引擎不动。
 */
export interface ResumeStorage {
  get(key: string): number | null
  set(key: string, position: number): void
  delete(key: string): void
}

export function createMemoryResumeStorage(): ResumeStorage {
  const positions = new Map<string, number>()
  return {
    get: (key) => positions.get(key) ?? null,
    set: (key, position) => {
      positions.set(key, position)
    },
    delete: (key) => {
      positions.delete(key)
    },
  }
}

export interface ResumePolicyOptions {
  storage?: ResumeStorage
  /** 小于该秒数不记（刚打开还没真正观看）。默认 1。 */
  minPosition?: number
  /** 进度 ≥ 该比例视为看完，清除游标而非"续播到结尾"。默认 0.95。 */
  completeRatio?: number
  /**
   * 参与开关（每次调用实时读取）：返回 false 时既不捕获也不恢复。
   * 应用用它表达"某些展示面不参与续播"（如嵌入页 / 后台预览）。
   */
  isEnabled?: () => boolean
}

export interface ResumeHandle {
  /** 立即捕获当前位置（应用在卸载/最小化前可主动调用）。 */
  capture(): void
  detach(): void
}

export function attachResumePolicy(
  player: Player,
  options: ResumePolicyOptions = {},
): ResumeHandle {
  const storage = options.storage ?? createMemoryResumeStorage()
  const minPosition = options.minPosition ?? 1
  const completeRatio = options.completeRatio ?? 0.95
  const isEnabled = options.isEnabled ?? (() => true)

  // 游标按 (条目, 变体) 隔离：两个版本时间线不同，跨版本不续播（kernel.md §7）。
  const keyOf = (itemId: string, variant: string) => `${itemId}::${variant}`

  let detached = false

  function capture(): void {
    if (detached || !isEnabled()) return
    const snapshot = player.getSnapshot()
    if (!snapshot.itemId || !snapshot.variant) return
    // 用精确时钟：快照位置可能滞后一个 timeupdate 周期，而 capture() 要求
    // "此刻停在哪"（kernel.md §9 的 A 档语义）。
    const { position, duration } = player.getClock()
    if (!Number.isFinite(position) || position < minPosition) return

    const key = keyOf(snapshot.itemId, snapshot.variant)
    if (
      duration !== null &&
      duration > 0 &&
      position >= duration * completeRatio
    ) {
      storage.delete(key)
      return
    }
    storage.set(key, position)
  }

  const unsubscribe = player.subscribeEvents((record) => {
    if (!isEnabled()) return
    switch (record.event.type) {
      case "sourcechange": {
        const stored = storage.get(
          keyOf(record.event.itemId, record.event.variant),
        )
        if (stored !== null && stored >= minPosition) {
          // metadata 未到时 MediaGroup 会把这次落位挂起，见到 metadata 再落。
          player.dispatch({ type: "seek", time: stored })
        }
        return
      }
      case "pause":
      case "seeked":
      case "heartbeat":
        capture()
        return
      case "ended": {
        const snapshot = player.getSnapshot()
        if (snapshot.itemId && snapshot.variant) {
          storage.delete(keyOf(snapshot.itemId, snapshot.variant))
        }
        return
      }
      default:
        return
    }
  })

  return {
    capture,
    detach() {
      detached = true
      unsubscribe()
    },
  }
}
