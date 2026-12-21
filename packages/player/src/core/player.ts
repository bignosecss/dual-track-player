import {
  MediaGroup,
  type GroupReadings,
  type GroupSignal,
} from "../media/group"
import type {
  MediaAdapter,
  MediaConfig,
  MediaKind,
  Player,
  PlayerCommand,
  PlayerEvent,
  PlayerEventRecord,
  PlayerItem,
  PlayerOptions,
  PlayerSnapshot,
  PlayerVariant,
  VariantPositionPolicy,
} from "../types"
import { clamp, resolveVariantPosition, volumeLevelOf } from "./derive"
import { PlayerMachine } from "./machine"

const DEFAULT_HEARTBEAT_MS = 10_000
const MIN_RATE = 0.25
const MAX_RATE = 4

/** 需要一个"可变体的可用变体"：不可用/不存在时退回第一个可用变体。 */
function resolveVariant(
  item: PlayerItem,
  wantedId: string | null,
): PlayerVariant | null {
  if (wantedId) {
    const found = item.variants.find((v) => v.id === wantedId)
    if (found?.available) return found
  }
  return item.variants.find((v) => v.available) ?? null
}

/**
 * 播放器内核（kernel.md §3）。
 *
 * - 媒体元素 → `MediaGroup` → 信号 → `PlayerMachine` → 快照 → UI（单向环）；
 * - UI **只**通过 `dispatch(command)` 写、`getSnapshot()`/`subscribe()` 读；
 * - 事件流（`subscribeEvents`）是行为数据与监控的唯一来源。
 */
export function createPlayer(options: PlayerOptions = {}): Player {
  const now = options.now ?? (() => Date.now())
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS
  const positionPolicy: VariantPositionPolicy = options.variantPosition ?? {
    mode: "reset",
  }

  const media: Readonly<Required<MediaConfig>> = {
    muteFollower: options.media?.muteFollower ?? true,
    inactivePreload: options.media?.inactivePreload ?? "none",
    playsInline: options.media?.playsInline ?? false,
    disablePictureInPicture: options.media?.disablePictureInPicture ?? false,
    crossOrigin: options.media?.crossOrigin ?? null,
  }

  const machine = new PlayerMachine({
    autoPlay: options.autoPlay ?? true,
    textTrackEnabled: options.textTrackEnabled ?? true,
    context: { ...options.telemetryContext },
  })

  const changeListeners = new Set<() => void>()
  const positionListeners = new Set<(position: number) => void>()
  const eventListeners = new Set<(record: PlayerEventRecord) => void>()

  let destroyed = false
  let fullscreenElement: Element | null = null
  let fullscreenActive = options.fullscreen?.isActive() ?? false
  let pictureInPictureActive = options.pictureInPicture?.isActive() ?? false
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let unsubscribeFullscreen: (() => void) | null = null
  let unsubscribePictureInPicture: (() => void) | null = null
  let snapshot: PlayerSnapshot

  const group = new MediaGroup({
    now,
    media,
    emit: (signal) => handleSignal(signal),
  })

  // ── 快照与通知 ─────────────────────────────────────────────

  function buildSnapshot(): PlayerSnapshot {
    const state = machine.getState()
    const readings: GroupReadings = group.readings()
    const cues = machine.cues()
    return {
      itemId: state.item?.id ?? null,
      status: machine.status(readings),
      buffering: state.buffering,
      seeking: state.seeking,
      scrubbing: state.scrubbing,
      blocked: state.blocked,
      currentTime: readings.masterPosition,
      duration: readings.masterDuration,
      buffered: readings.buffered,
      seekable: readings.seekable,
      playbackRate: group.rate,
      volume: readings.volume,
      muted: readings.muted,
      volumeLevel: volumeLevelOf(readings.volume, readings.muted),
      variant: state.variantId,
      pendingVariant: state.pendingVariantId,
      aspectRatio:
        readings.displayAspectRatio ??
        machine.currentVariant()?.aspectRatio ??
        null,
      variants: (state.item?.variants ?? []).map((variant) => ({
        id: variant.id,
        label: variant.label,
        available: variant.available,
      })),
      // 包不碰元素 textTrack API：整份 cue 列表作为一条"文本轨"暴露（kernel.md §2）。
      textTracks: cues && cues.length > 0 ? [{ id: "cues" }] : [],
      textTrackEnabled: state.textTrackEnabled,
      activeCue: machine.activeCue(readings),
      fullscreen: {
        active: fullscreenActive,
        available: options.fullscreen?.available ?? false,
      },
      pictureInPicture: {
        active: pictureInPictureActive,
        available: options.pictureInPicture?.available ?? false,
      },
      error: state.error,
      group: {
        master: readings.masterKind,
        follower: readings.followerKind,
        drift: readings.drift,
        followerReady: readings.followerReady,
        followerBuffering: readings.followerBuffering,
        followerSettling: readings.followerSettling,
        followerError: state.followerError,
      },
    }
  }

  function notify(): void {
    snapshot = buildSnapshot()
    for (const listener of changeListeners) listener()
  }

  function publish(event: PlayerEvent): void {
    if (eventListeners.size === 0) return
    const record: PlayerEventRecord = {
      at: now(),
      context: { ...machine.getState().context },
      event,
    }
    for (const listener of eventListeners) listener(record)
  }

  function publishAll(events: PlayerEvent[]): void {
    for (const event of events) publish(event)
  }

  function emitPosition(position: number): void {
    for (const listener of positionListeners) listener(position)
  }

  /** 媒体信号 → 状态机 → 事件 + 通知（kernel.md §3：唯一写路径）。 */
  function handleSignal(signal: GroupSignal): void {
    // 位置是高频值：单独走 subscribePosition，不进快照（避免全量重渲染）。
    if (signal.type !== "play-failed" && signal.kind === group.masterKind) {
      if (signal.type === "timeupdate") emitPosition(signal.position)
      if (signal.type === "seeked")
        emitPosition(group.readings().masterPosition)
    }
    const events = machine.reduce(signal, group.readings())
    // 主时钟播完 = 这条作品结束：transport 必须跟状态一起停。
    //
    // 为什么不能只靠状态机：`ended` 只把意图落到 `pause`，而**元素**是 MediaGroup 在
    // 驱动。完整版的视觉轨是 loop 轨（`loop=true`），没人叫停就会一直转下去 ——
    // 用户看到的就是"控件/时间说播完了，画面还在动"（kernel.md §5 的 transport 归 group）。
    // 放在 notify 之前：这一次快照就要是"已经停了"的样子。
    if (signal.type === "ended" && signal.kind === group.masterKind)
      group.pause()
    // 先刷新快照再交付事件：事件订阅者（如续播策略）在回调里读快照时
    // 必须已经看到这次迁移后的状态。
    notify()
    publishAll(events)
  }

  // ── 命令（UI 的唯一写入口） ────────────────────────────────

  /**
   * 装载一个条目（`load` 去重后与 `reload` 共用）：
   * **结算旧条目 → 应用变体 → 发事件 → 起心跳 → 通知**。
   *
   * 第一步（补一拍）是"时长不串味"的关键：秒表（`readings().playedMs`）是**整个
   * 页面会话**共用的、只增不减，应用侧靠 `当前读数 − 基准` 算时长。若不在这里结算，
   * `[上一拍, 换集]` 之间的播放时间就没人认领 —— 下一拍落在新条目上，而新条目的
   * 基准是"装载瞬间的读数"，这段被直接跳过（切一次集最多丢一个心跳周期）。
   *
   * 补拍必须发生在**旧变体还在 machine 里**的时候：`heartbeat` 靠当前变体归因，
   * `machine.load` 一执行就换成新条目了（所以下面三步的顺序不能动）。
   */
  function applyLoad(item: PlayerItem, variant: PlayerVariant | null): void {
    flushHeartbeat()
    // 装载瞬间的读数 = 新条目的时长基准，随 `sourcechange` 一起交付给应用侧。
    const readings = group.readings()
    const events = machine.load(item, variant?.id ?? null, readings.playedMs)
    group.setVariant(variant, {
      playing: machine.getState().intent === "play",
    })
    // 先应用新变体再发布 `sourcechange`：续播策略等订阅者收到事件时会立刻
    // dispatch seek，必须让它的落位作用在**新**变体上（kernel.md §7/§9）。
    publishAll(events)
    // 装载完按意图补一次起播尝试 —— 事件流的顺序保证它在续播 seek **之后**。
    //
    // 为什么必须有这一步：重复装载同一条「条目 + 变体 + 轨道」（`reload`：会话重开、
    // 关掉播放面再打开同一作品）时，元素既不会换 src、也不会再来 `canplay`，
    // 全靠媒体事件驱动起播的路径一次都不触发 —— 表现就是"点开后停在暂停态、
    // 必须手点播放"。`play()` 自身幂等：在播 / 没就绪 / 未要求播放时都是空操作。
    if (machine.getState().intent === "play") group.play()
    startHeartbeat()
    notify()
  }

  function dispatch(command: PlayerCommand): void {
    if (destroyed) return

    switch (command.type) {
      case "play": {
        machine.setIntent("play")
        group.play()
        notify()
        return
      }

      case "pause": {
        machine.setIntent("pause")
        group.pause()
        notify()
        return
      }

      case "togglePlay": {
        dispatch({
          type: machine.getState().intent === "play" ? "pause" : "play",
        })
        return
      }

      case "seek": {
        const readings = group.readings()
        const wasPlaying =
          machine.getState().intent === "play" && !readings.masterPaused
        publishAll(
          machine.beginSeek(readings.masterPosition, command.time, wasPlaying),
        )
        group.seek(command.time)
        notify()
        return
      }

      case "seekBy": {
        dispatch({
          type: "seek",
          time: group.readings().masterPosition + command.delta,
        })
        return
      }

      case "scrubStart": {
        const state = machine.getState()
        const readings = group.readings()
        if (state.scrubbing) return
        // metadata 未到 / 没有可播时长时没有可预览的时间轴。
        if (!state.item || readings.masterDuration === null) return
        const wasPlaying = state.intent === "play" && !readings.masterPaused
        publishAll(machine.beginScrub(readings.masterPosition, wasPlaying))
        group.pause()
        notify()
        return
      }

      case "scrubTo": {
        if (!machine.getState().scrubbing) return
        group.previewSeek(command.time)
        notify()
        return
      }

      case "scrubEnd": {
        if (!machine.getState().scrubbing) {
          // 没有 scrubStart 的调用（键盘/外部）退回普通 seek，保持向后兼容。
          dispatch({ type: "seek", time: command.time })
          return
        }
        const wasPlaying = machine.getState().scrubWasPlaying
        // 先发 seeking（一次手势只发这一对事件），再落位；同点 seek 的
        // 同步 seeked 信号会由状态机收尾，不会被 seeking 反转顺序。
        publishAll(machine.endScrub(command.time))
        group.seek(command.time)
        if (wasPlaying) group.play()
        notify()
        return
      }

      case "scrubCancel": {
        if (!machine.getState().scrubbing) return
        const wasPlaying = machine.cancelScrub()
        if (wasPlaying) group.play()
        notify()
        return
      }

      case "load": {
        const variant = resolveVariant(command.item, command.variant ?? null)
        // 幂等（kernel.md §3）：同一「条目 + 变体 + 媒体轨」重复装载不重装媒体。
        // 展示面切换会重挂载播放器组件并再发一次 load；照旧重置状态、发 `sourcechange`，
        // 续播策略就会回一个 seek，慢设备上表现为切面瞬间的 waiting/重缓冲。
        // 但条目对象可能带着新到的元数据（歌词 cue / 标题 / 封面 / 宽高比），
        // 因此命中幂等时仍刷新 item 并通知 —— 只换数据，不碰播放。
        // 需要强制重新装载时用 `reload`。
        if (machine.isSameLoad(command.item, variant?.id ?? null)) {
          machine.refreshItem(command.item)
          notify()
          return
        }
        applyLoad(command.item, variant)
        return
      }

      case "reload": {
        const state = machine.getState()
        if (!state.item) return
        // 显式强制重载（错误重试等）：不走去重。
        applyLoad(state.item, resolveVariant(state.item, state.variantId))
        return
      }

      case "selectVariant": {
        const state = machine.getState()
        if (!state.item) return
        const target = state.item.variants.find((v) => v.id === command.id)
        if (!target || !target.available) return
        if (
          target.id === state.variantId ||
          target.id === state.pendingVariantId
        )
          return

        const readings = group.readings()
        const position = resolveVariantPosition({
          policy: positionPolicy,
          from: machine.currentVariant(),
          to: target,
          position: readings.masterPosition,
        })
        machine.beginVariantSwitch(target.id, readings)
        group.setVariant(target, {
          resumePosition: position,
          playing: state.intent === "play",
        })
        notify()
        return
      }

      case "setVolume": {
        group.setVolume(clamp(command.value, 0, 1))
        const readings = group.readings()
        publish({
          type: "volumechange",
          volume: readings.volume,
          muted: readings.muted,
        })
        notify()
        return
      }

      case "setMuted": {
        group.setMuted(command.muted)
        const readings = group.readings()
        publish({
          type: "volumechange",
          volume: readings.volume,
          muted: readings.muted,
        })
        notify()
        return
      }

      case "toggleMute": {
        dispatch({ type: "setMuted", muted: !group.readings().muted })
        return
      }

      case "setPlaybackRate": {
        const value = clamp(command.value, MIN_RATE, MAX_RATE)
        group.setRate(value)
        publish({ type: "ratechange", value })
        notify()
        return
      }

      case "setTextTrackEnabled": {
        publishAll(machine.setTextTrackEnabled(command.enabled))
        notify()
        return
      }

      case "enterFullscreen": {
        const port = options.fullscreen
        if (!port || !fullscreenElement) return
        void port.request(fullscreenElement).catch(() => {})
        return
      }

      case "exitFullscreen": {
        void options.fullscreen?.exit().catch(() => {})
        return
      }

      case "toggleFullscreen": {
        dispatch({
          type: fullscreenActive ? "exitFullscreen" : "enterFullscreen",
        })
        return
      }

      case "togglePictureInPicture": {
        const port = options.pictureInPicture
        if (!port) return
        if (pictureInPictureActive) {
          void port.exit().catch(() => {})
          return
        }
        const element = group.adapterOf(
          group.readings().masterKind ?? "visual",
        )?.element
        if (!element) return
        void port.request(element).catch(() => {})
        return
      }

      case "setTelemetryContext": {
        machine.setContext(command.patch)
        return
      }

      default:
        return
    }
  }

  // ── 生命周期 ───────────────────────────────────────────────

  function attach(kind: MediaKind, adapter: MediaAdapter): void {
    if (destroyed) return
    group.attach(kind, adapter)
    notify()
  }

  function detach(kind: MediaKind, adapter?: MediaAdapter): void {
    group.detach(kind, adapter)
    notify()
  }

  // 初始媒体策略（kernel.md §6 R2：属性策略归 core 配置，不归 JSX）。
  group.setVolume(clamp(options.volume ?? 1, 0, 1))
  group.setMuted(options.muted ?? false)
  group.setRate(clamp(options.playbackRate ?? 1, MIN_RATE, MAX_RATE))

  if (options.fullscreen) {
    const port = options.fullscreen
    fullscreenActive = port.isActive()
    unsubscribeFullscreen = port.onChange((active) => {
      fullscreenActive = active
      notify()
    })
  }
  if (options.pictureInPicture) {
    const port = options.pictureInPicture
    pictureInPictureActive = port.isActive()
    unsubscribePictureInPicture = port.onChange((active) => {
      pictureInPictureActive = active
      notify()
    })
  }

  // 初始 adapter（也可后续 attach，见 R1）。
  for (const kind of ["visual", "audio"] as const) {
    const adapter = options.adapters?.[kind]
    if (adapter) group.attach(kind, adapter)
  }

  snapshot = buildSnapshot()

  // 心跳定时器延迟到首次 `load` 才启动：从未装载过内容的实例不持有定时器
  // （也避免 React 严格模式下被丢弃的实例留下活跃 interval）。
  function startHeartbeat(): void {
    if (heartbeatTimer !== null || destroyed) return
    if (heartbeatMs <= 0 || typeof setInterval !== "function") return
    heartbeatTimer = setInterval(() => {
      if (destroyed) return
      const current = group.readings()
      // 只在真正推进时打点（kernel.md §8：heartbeat 是累计观看时长的载体）。
      if (machine.status(current) !== "playing") return
      publishAll(machine.heartbeat(current))
    }, heartbeatMs)
  }

  /**
   * 立刻补发一拍 `heartbeat`（结算一次）。与定时器打点的区别只有一个：
   * **不判 `status === "playing"`**。
   *
   * 这个豁免是必须的，不是宽松：结算要发生的时间点恰恰是"已经不在播"之后
   * （换条目前、关播放面前）。而秒表在暂停/结束时就已经停止累计，所以此时读到的
   * `playedMs` 仍然是"到这一刻为止真实播了多少"，不会把空闲时间算进去。
   *
   * 幂等：重复补拍时读数没变，应用侧算出的增量就是 0（不会重复计时）。
   */
  function flushHeartbeat(): void {
    if (destroyed) return
    publishAll(machine.heartbeat(group.readings()))
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    subscribeEvents(listener) {
      eventListeners.add(listener)
      return () => eventListeners.delete(listener)
    },
    subscribePosition(listener) {
      positionListeners.add(listener)
      return () => positionListeners.delete(listener)
    },
    dispatch,
    attach,
    detach,
    flushHeartbeat,
    setFullscreenElement(element, previous) {
      // 身份校验：传了 previous 就只在当前目标仍是它时才清空（重叠挂载的旧树）。
      if (!element && previous && fullscreenElement !== previous) return
      fullscreenElement = element
    },
    getMediaConfig: () => media,
    getClock() {
      const readings = group.readings()
      return {
        position: readings.masterPosition,
        duration: readings.masterDuration,
      }
    },
    setTelemetryContext(patch) {
      machine.setContext(patch)
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      if (heartbeatTimer !== null) clearInterval(heartbeatTimer)
      heartbeatTimer = null
      unsubscribeFullscreen?.()
      unsubscribePictureInPicture?.()
      group.destroy()
      changeListeners.clear()
      eventListeners.clear()
      positionListeners.clear()
    },
  }
}
