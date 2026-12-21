import {
  clamp,
  classifyPlayRejection,
  mapFollowerPosition,
  normalizeDrift,
} from "../core/derive"
import type {
  MediaAdapter,
  MediaConfig,
  MediaErrorLike,
  MediaEventType,
  MediaKind,
  MediaTrack,
  PlayerVariant,
} from "../types"
import {
  planFollowerSync,
  type FollowerSyncSnapshot,
  type FollowerSyncTrigger,
} from "./follower-sync"

/**
 * 主从媒体组 + transport 同步引擎（kernel.md §5）。
 *
 * 职责边界：
 * - **只**操作媒体元素（配置属性、起播/暂停/seek、读媒体真相、发信号）；
 * - **不**持有播放状态结论（status/intent/error 归 `PlayerMachine`）；
 * - follower 的事件只用于健康度（drift / followerError），不影响主状态。
 * - follower 什么时候该落位由 `planFollowerSync`（`follower-sync.ts`，纯函数）决定；
 *   这里只负责读元素、应用命令。
 *
 * `syncMode: "continuous"`（drift 阈值 + playbackRate 微调）按 kernel.md §5
 * 留待有等长长视频源时实现，本期只做 transport。
 */

const KINDS: readonly MediaKind[] = ["visual", "audio"]

/**
 * "已经在这个位置上"的判定阈值（秒）。
 *
 * 浏览器对**没有改变位置**的 `currentTime` 赋值不会发 `seeking`/`seeked`。所以"同点 seek"
 * 必须被识别出来：否则 transport 会停下等一个永远不来的事件（见 `seek()`）。
 */
const SAME_POSITION_SECONDS = 0.05

const MEDIA_EVENTS: readonly MediaEventType[] = [
  "loadedmetadata",
  "durationchange",
  "canplay",
  "play",
  "playing",
  "pause",
  "waiting",
  "stalled",
  "seeking",
  "seeked",
  "timeupdate",
  "ended",
  "error",
  "volumechange",
  "ratechange",
  "progress",
  "emptied",
]

export type GroupSignal =
  | { type: "ready"; kind: MediaKind }
  | { type: "emptied"; kind: MediaKind }
  | { type: "loadedmetadata"; kind: MediaKind }
  | { type: "durationchange"; kind: MediaKind; duration: number | null }
  | { type: "play"; kind: MediaKind }
  | { type: "playing"; kind: MediaKind }
  | { type: "pause"; kind: MediaKind }
  | { type: "waiting"; kind: MediaKind }
  | { type: "seeking"; kind: MediaKind }
  | { type: "seeked"; kind: MediaKind }
  | { type: "timeupdate"; kind: MediaKind; position: number }
  /** master 的 buffered 区间变了：只刷新读数，不产生语义事件。 */
  | { type: "progress"; kind: MediaKind }
  | { type: "volumechange"; kind: MediaKind; volume: number; muted: boolean }
  | { type: "ratechange"; kind: MediaKind; value: number }
  | { type: "ended"; kind: MediaKind }
  | { type: "error"; kind: MediaKind; error: MediaErrorLike | null }
  /** master 的 `play()` 被拒绝（自动播放策略等）；归类交给 machine。 */
  | { type: "play-failed"; error: unknown }

export interface GroupReadings {
  masterKind: MediaKind | null
  followerKind: MediaKind | null
  /** 当前变体要求的轨是否都已 canplay（含 follower）。 */
  masterReady: boolean
  followerReady: boolean
  masterPaused: boolean
  masterPosition: number
  masterDuration: number | null
  buffered: ReadonlyArray<readonly [number, number]>
  seekable: readonly [number, number] | null
  /** 视觉轨实际宽高比（未就绪时 null）。 */
  displayAspectRatio: number | null
  drift: number
  playedMs: number
  volume: number
  muted: boolean
  followerError: MediaErrorLike | null
  /**
   * follower 正卡在缓冲里（它自己 `waiting` 之后、恢复之前）。
   * 与 master 的 `buffering` 正交：master 的缓冲是"播放停了"，follower 的
   * 缓冲是"画面跟不上、声音还在走"—— kernel.md §5 的遮罩只看 master，这个标志是
   * 给 UI/监控的补充信息。
   */
  followerBuffering: boolean
  /**
   * follower 正处在"我们自己下的 seek 还没落定"的守卫窗口里（见 `follower-sync.ts`）。
   * 窗口内被动对表被抑制：第一帧 `playing` 不会立刻再发起一次 seek。
   */
  followerSettling: boolean
}

export interface MediaGroupOptions {
  emit(signal: GroupSignal): void
  now(): number
  media: Readonly<Required<MediaConfig>>
}

interface Slot {
  adapter: MediaAdapter
  unsubscribes: Array<() => void>
  ready: boolean
  error: MediaErrorLike | null
}

function normalizeDuration(duration: number): number | null {
  if (!Number.isFinite(duration) || duration <= 0) return null
  return duration
}

/** TimeRanges 每次读取都会返回新数组；按内容比较，避免无意义的快照通知。 */
function rangesEqual(
  a: ReadonlyArray<readonly [number, number]>,
  b: ReadonlyArray<readonly [number, number]>,
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false
  }
  return true
}

/**
 * 落位目标夹到媒体可播范围内（时长未知时只保证非负）。
 * 主时钟落位（`applyPendingPosition`）与 seek 共用这一个口径，避免两处漂移。
 */
function clampToDuration(adapter: MediaAdapter, time: number): number {
  const duration = normalizeDuration(adapter.duration)
  return duration === null ? Math.max(0, time) : clamp(time, 0, duration)
}

export class MediaGroup {
  private readonly emit: (signal: GroupSignal) => void
  private readonly now: () => number
  private readonly media: Readonly<Required<MediaConfig>>

  private slots: Partial<Record<MediaKind, Slot>> = {}
  private variant: PlayerVariant | null = null
  private volume = 1
  private userMuted = false
  /** 音量被拖到 0 时的"隐式静音"（与用户显式静音区分）。 */
  private zeroMuted = false
  /** 最近一次非零音量：取消静音时恢复它，避免"永远静音"（YouTube 惯例）。 */
  private lastAudibleVolume = 1
  private rateValue = 1
  /** 起播意图：由 `play()`/`pause()` 设置，seek 期间保持不变（kernel.md §5 的 seek 协议）。 */
  private wantPlay = false
  private followerStarted = false
  /**
   * settling 守卫：输运层每写一次 follower seek 就置位，直到这次 seek 落定
   * （已缓冲：`seeked` 释放；卡顿过：等恢复的 `playing` 帧）。见 `follower-sync.ts`。
   */
  private followerSettling = false
  /** seek 之后 follower 报过 `waiting`/`stalled`：守卫保持到它的下一个 `playing` 帧。 */
  private followerStalledSinceSeek = false
  /** 待落位位置：metadata 未到时不能安全写 `currentTime`，先挂起（见 applyPendingPosition）。 */
  private pendingPosition: number | null = null
  /**
   * 主时钟最后已知位置。元素被卸载（React ref 置 null → `detach`）后仍需可读：
   * 应用在卸载时记录观看时长 / 写续播游标，而 ref 清理发生在 effect 清理之前。
   */
  private lastPosition: number | null = null
  private playingSince: number | null = null
  private playedMs = 0
  /** follower 自己卡在缓冲里（`waiting` 置位，恢复/暂停/换源清位）。 */
  private followerBuffering = false
  /**
   * master 上一次已通知的 buffered 区间。`progress` 可能比 buffered 的**可见变化**
   * 更频繁（字节到了但还没解出新区间），按内容去重后再通知快照，避免无意义重渲染。
   */
  private lastMasterBuffered: ReadonlyArray<readonly [number, number]> = []
  /**
   * 拖动预览的合并槽：元素正在 seek 时不再写 `currentTime`（会取消上一笔 seek），
   * 只记住最新目标，等 `seeked` 后再落位。这样高频拖动不会把解码器打爆，
   * 画面又能尽快追到用户手指最后的位置。
   */
  private pendingPreview: number | null = null

  constructor(options: MediaGroupOptions) {
    this.emit = options.emit
    this.now = options.now
    this.media = options.media
  }

  // ── 拓扑：R1 动态 attach/detach ────────────────────────────

  attach(kind: MediaKind, adapter: MediaAdapter): void {
    this.detach(kind)
    const slot: Slot = { adapter, unsubscribes: [], ready: false, error: null }
    this.slots[kind] = slot
    for (const type of MEDIA_EVENTS) {
      slot.unsubscribes.push(
        adapter.on(type, () => this.handleMediaEvent(kind, type)),
      )
    }
    adapter.volume = this.volumeValue()
    // 元素晚于 `load` 出现时，立刻把当前变体应用到它（否则会永远停在 loading）。
    if (this.variant) this.applyTrackToSlot(kind)
  }

  detach(kind: MediaKind, adapter?: MediaAdapter): void {
    const slot = this.slots[kind]
    if (!slot) return
    // 身份校验：传了 adapter 就只在它仍是当前挂载者时生效（重叠挂载的旧树卸载）。
    if (adapter && slot.adapter !== adapter) return
    if (kind === this.followerKind) {
      this.followerBuffering = false
      this.followerStarted = false
      this.resetFollowerLifecycle()
    }
    // 卸载主时钟前记下最后位置（见 lastPosition 的说明）。
    if (kind === this.masterKind) {
      const position = slot.adapter.currentTime
      if (Number.isFinite(position) && position > 0)
        this.lastPosition = position
      this.lastMasterBuffered = []
      this.pendingPreview = null
    }
    // 元素离开本次会话就停：否则重叠挂载（退出动画）期间会出现两份声音，
    // 且"内核独占播放"的语义不再成立。
    if (!slot.adapter.paused) slot.adapter.pause()
    for (const unsubscribe of slot.unsubscribes) unsubscribe()
    delete this.slots[kind]
  }

  adapterOf(kind: MediaKind): MediaAdapter | null {
    return this.slots[kind]?.adapter ?? null
  }

  hasSlot(kind: MediaKind): boolean {
    return !!this.slots[kind]
  }

  // ── 角色判定（kernel.md §5：变体里有 audio → audio 是 master） ────

  private requiredKinds(): MediaKind[] {
    if (!this.variant) return []
    const kinds: MediaKind[] = []
    for (const track of this.variant.tracks) {
      if (!kinds.includes(track.kind)) kinds.push(track.kind)
    }
    return kinds
  }

  private trackOfKind(kind: MediaKind): MediaTrack | null {
    return this.variant?.tracks.find((t) => t.kind === kind) ?? null
  }

  get masterKind(): MediaKind | null {
    const kinds = this.requiredKinds()
    if (kinds.includes("audio")) return "audio"
    if (kinds.includes("visual")) return "visual"
    return null
  }

  get followerKind(): MediaKind | null {
    const master = this.masterKind
    if (!master) return null
    return (
      KINDS.find(
        (kind) => kind !== master && this.requiredKinds().includes(kind),
      ) ?? null
    )
  }

  private masterAdapter(): MediaAdapter | null {
    const kind = this.masterKind
    return kind ? this.adapterOf(kind) : null
  }

  private followerAdapter(): MediaAdapter | null {
    const kind = this.followerKind
    return kind ? this.adapterOf(kind) : null
  }

  private isReady(kind: MediaKind): boolean {
    return this.slots[kind]?.ready === true
  }

  private allRequiredReady(): boolean {
    return this.requiredKinds().every((kind) => this.isReady(kind))
  }

  // ── 变体应用 ───────────────────────────────────────────────

  /**
   * 应用变体：只给**当前变体**里的轨赋 `src`（按需加载，kernel.md §6 R2），
   * 其余轨释放资源。切换变体时不会重置播放位置 —— 位置由上层按
   * `VariantPositionPolicy` 决定后经 `resumePosition` 传入（kernel.md §7）。
   */
  setVariant(
    variant: PlayerVariant | null,
    options: { resumePosition?: number; playing?: boolean } = {},
  ): void {
    this.variant = variant
    this.lastPosition = null
    this.followerStarted = false
    this.resetFollowerLifecycle()
    this.wantPlay = options.playing ?? this.wantPlay
    for (const kind of KINDS) this.applyTrackToSlot(kind)

    const resume = options.resumePosition
    // `0` 也必须落位：`reset` 策略的语义就是"从头播"，否则切版本后元素停在旧位置。
    if (variant && resume !== undefined) {
      this.pendingPosition = resume
      this.applyPendingPosition()
    }
  }

  /**
   * 落位：只在 master 已有 metadata（`readyState >= 1`）时写 `currentTime` ——
   * 新 `src` 刚赋上时写 `currentTime` 会被浏览器忽略甚至抛错，因此挂起，
   * 等 `loadedmetadata`/`canplay` 再落位。follower 按 loop 取模同步落位。
   */
  private applyPendingPosition(): void {
    const position = this.pendingPosition
    if (position === null) return
    const master = this.masterAdapter()
    if (!master || master.readyState < 1) return
    const target = clampToDuration(master, position)
    master.currentTime = target
    const follower = this.followerAdapter()
    const followerKind = this.followerKind
    if (follower && followerKind) {
      follower.currentTime = mapFollowerPosition(
        target,
        follower.duration,
        !!this.trackOfKind(followerKind)?.loop,
      )
      this.markFollowerSeekCommanded()
    }
    this.pendingPosition = null
  }

  private applyTrackToSlot(kind: MediaKind): void {
    const slot = this.slots[kind]
    if (!slot) return
    const track = this.trackOfKind(kind)
    const adapter = slot.adapter
    const role = kind === this.masterKind ? "master" : "follower"

    if (!track) {
      // 当前变体不含这条轨 → 释放资源（等价于现状"切到剪辑版就卸载 audio 元素"）。
      slot.ready = false
      if (role === "follower") {
        this.followerBuffering = false
        this.followerStarted = false
        this.resetFollowerLifecycle()
      }
      adapter.preload = this.media.inactivePreload
      if (adapter.src !== null) adapter.src = null
      adapter.loop = false
      adapter.muted = true
      return
    }

    adapter.preload = track.preload ?? "auto"
    adapter.loop = !!track.loop
    adapter.muted =
      role === "follower" && this.media.muteFollower
        ? true
        : this.effectiveMuted()
    adapter.playbackRate = this.rateValue
    if (adapter.src !== track.src) {
      slot.ready = false
      slot.error = null
      if (role === "follower") {
        this.followerBuffering = false
        this.resetFollowerLifecycle()
      }
      adapter.src = track.src
    }
  }

  // ── 输运协议（kernel.md §5） ─────────────────────────────────────

  /** 起播：等两端 canplay → **只调 master** → master `playing` 后再启动 follower。 */
  play(): void {
    this.wantPlay = true
    this.tryStartMaster()
  }

  /** 暂停：先 master（立即停声）后 follower。 */
  pause(): void {
    this.wantPlay = false
    this.followerStarted = false
    this.resetFollowerLifecycle()
    this.accumulatePlayed()
    this.masterAdapter()?.pause()
    this.followerAdapter()?.pause()
  }

  /**
   * seek：两端先暂停并各自落位（follower 按 loop 取模），再等 master `seeked`
   * 触发恢复 —— 用 `seeked` 而非 `canplay`，因为 seek 到已缓冲区间时浏览器
   * 不会再发 `canplay`，等它会永久卡住。
   *
   * **例外：同点 seek**（目标就是当前位置）不改动任何东西，浏览器也不会发
   * `seeking`/`seeked`。这种请求直接判定为"已完成"（发一条 `seeked` 信号让状态机
   * 收尾）：否则元素会被白白暂停，而恢复要等的那个事件永远不来 —— 表现为
   * "续播到当前位置 / 在当前位置再点一次进度条之后，播放再也不恢复"。
   */
  seek(time: number): void {
    const master = this.masterAdapter()
    const follower = this.followerAdapter()
    // 正式落位会取代任何还没兑现的预览目标。
    this.pendingPreview = null
    // metadata 未到时无法安全落位：挂起，等 loadedmetadata 再落（kernel.md §5 seek 协议）。
    if (!master || master.readyState < 1) {
      this.pendingPosition = Math.max(0, time)
      return
    }
    const target = clampToDuration(master, time)

    if (
      !master.seeking &&
      Math.abs(master.currentTime - target) <= SAME_POSITION_SECONDS
    ) {
      const kind = this.masterKind
      if (kind) this.emit({ type: "seeked", kind })
      return
    }

    this.accumulatePlayed()
    master.pause()
    follower?.pause()
    this.followerStarted = false

    master.currentTime = target
    master.playbackRate = this.rateValue
    if (follower) {
      follower.currentTime = mapFollowerPosition(
        target,
        follower.duration,
        !!this.trackOfKind(this.followerKind as MediaKind)?.loop,
      )
      this.markFollowerSeekCommanded()
    }
  }

  /**
   * 拖动预览的**轻量落位**：只写 currentTime（优先 fastSeek），不暂停/不等 seeked/
   * 不发 seek 事件。正式落位仍由 `seek()` 完成 —— 这样一次拖动手势只产生一对
   * `seeking`/`seeked` 事件，telemetry 的 seekCount 不会被拖动的 tick 数放大。
   *
   * 完整版 master 是 audio，用户看到的画面是 follower；所以 follower 也要按
   * loop 取模落位，否则只有声音（暂停中）动了、画面不动。
   */
  previewSeek(time: number): void {
    const master = this.masterAdapter()
    if (!master || master.readyState < 1) return
    const target = clampToDuration(master, time)

    // 上一笔 seek 还在路上：只记最新目标，等 seeked 再落位；现在写 currentTime
    // 会取消它，快速拖动时可能一帧都出不来。
    if (master.seeking) {
      this.pendingPreview = target
      return
    }
    this.pendingPreview = null

    if (master.fastSeek) master.fastSeek(target)
    else master.currentTime = target

    const follower = this.followerAdapter()
    if (follower && follower.readyState >= 1) {
      follower.currentTime = mapFollowerPosition(
        target,
        follower.duration,
        !!this.trackOfKind(this.followerKind as MediaKind)?.loop,
      )
      this.markFollowerSeekCommanded()
    }
    // 元素暂停时写 currentTime 不一定有 timeupdate；这里补上最后位置，
    // 让 detach 后的读数（续播/时长结算）不落回旧值。
    if (Number.isFinite(master.currentTime)) {
      this.lastPosition = master.currentTime
    }
  }

  /**
   * 设置播放速率。**两端同速率**：follower 是 loop 视觉轨，若保持 1× 而 master 2×，
   * 画面会持续掉队，只能靠恢复对表反复 seek；同速才能让 `map(masterTime)` 长期成立。
   */
  setRate(value: number): void {
    this.rateValue = value
    for (const kind of KINDS) {
      const adapter = this.adapterOf(kind)
      if (adapter) adapter.playbackRate = value
    }
  }

  get rate(): number {
    return this.rateValue
  }

  setMuted(muted: boolean): void {
    this.userMuted = muted
    // 取消静音时若音量仍为 0（用户曾把音量拖到底），恢复最近一次非零音量 ——
    // 否则 muted 翻转后依旧没有声音（历史缺陷："M 键一直静音"）。
    if (!muted && this.volume === 0) {
      this.volume = this.lastAudibleVolume > 0 ? this.lastAudibleVolume : 1
      this.zeroMuted = false
      // 恢复的音量必须写回元素，否则只是内部数字变了（元素仍为 0 → 依旧无声）。
      this.applyVolume()
    }
    this.applyMuted()
  }

  setVolume(volume: number): void {
    this.volume = clamp(volume, 0, 1)
    if (this.volume > 0) this.lastAudibleVolume = this.volume
    // 拖到 0 = 隐式静音；从 0 抬起则解除隐式静音（与滑杆交互一致）。
    this.zeroMuted = this.volume === 0
    if (!this.zeroMuted) this.userMuted = false
    this.applyVolume()
    this.applyMuted()
  }

  private applyVolume(): void {
    for (const kind of KINDS) {
      const adapter = this.adapterOf(kind)
      if (adapter) adapter.volume = this.volume
    }
  }

  /** 有效静音态 = 用户显式静音 ∨ 音量为 0。 */
  private effectiveMuted(): boolean {
    return this.userMuted || this.zeroMuted
  }

  private volumeValue(): number {
    return this.volume
  }

  private applyMuted(): void {
    const followerKind = this.followerKind
    for (const kind of KINDS) {
      const adapter = this.adapterOf(kind)
      if (!adapter) continue
      adapter.muted =
        kind === followerKind && this.media.muteFollower
          ? true
          : this.effectiveMuted()
    }
  }

  private tryStartMaster(): void {
    const master = this.masterAdapter()
    if (!master || !this.wantPlay) return
    if (!master.paused) return
    if (!this.allRequiredReady()) return
    master.play().catch((error: unknown) => {
      // 被拒（自动播放策略等）→ 撤回意图并把原始错误交给 machine 归类。
      //
      // 例外：起播凭据被**我们自己**打断（`AbortError`）时**不能撤意图** —— 这个拒绝
      // 恰恰发生在 transport 主动暂停元素之后（seek 的第一拍就是 pause），撤了意图，
      // 后面的 `seeked` 就再也不会恢复播放（"卡在缓冲里 seek 一下，画面再也不动"）。
      if (classifyPlayRejection(error) !== "superseded") {
        this.wantPlay = false
        this.accumulatePlayed()
      }
      this.emit({ type: "play-failed", error })
    })
  }

  /**
   * 输运层写了一次 follower seek：置 settling 守卫（见 `follower-sync.ts`）。
   * 已缓冲的 seek 由 follower 的 `seeked` 释放；卡顿过的 seek 要等下一帧 `playing`。
   */
  private markFollowerSeekCommanded(): void {
    this.followerSettling = true
    this.followerStalledSinceSeek = false
  }

  /** 复位 follower 的 seek 生命周期（load / pause / ended / error）。 */
  private resetFollowerLifecycle(): void {
    this.followerSettling = false
    this.followerStalledSinceSeek = false
  }

  /**
   * 把两条轨读成同步快照 → 问 `planFollowerSync` 该不该动 → `seek` 时落到 follower 上。
   * 规则全部在 `follower-sync.ts`（纯函数）；这里只负责读元素与应用命令。
   */
  private syncFollower(trigger: FollowerSyncTrigger): void {
    const master = this.masterAdapter()
    const follower = this.followerAdapter()
    if (!master || !follower || master === follower) return
    const snapshot: FollowerSyncSnapshot = {
      masterTime: master.currentTime,
      masterPaused: master.paused,
      followerTime: follower.currentTime,
      followerDuration: follower.duration,
      followerPaused: follower.paused,
      followerSeeking: follower.seeking,
      followerReadyState: follower.readyState,
      followerStarted: this.followerStarted,
      followerSettling: this.followerSettling,
    }
    const command = planFollowerSync(trigger, snapshot)
    if (command.action !== "seek") return
    try {
      follower.currentTime = command.time
      this.markFollowerSeekCommanded()
    } catch {
      // metadata 还没到、还不可寻址；loadedmetadata / 下一次起播会重新对齐。
    }
  }

  /**
   * 起播（或恢复）完整版的静音视觉从轨（主时钟 `playing` 时调用）。
   *
   * - 起播（follower 未启动或已暂停）：强制对齐，同点 0.05s 内不写；
   * - 已在播：只有偏差 ≥ 0.15s 才重新对表；settling 期间不重复落位。
   *
   * `follower.play()` 失败不影响收听（静音视觉轨）：静默降级；下一次 `canplay`
   * 只重试播放、绝不 seek（见 `handleMediaEvent`）。
   */
  private startFollower(): void {
    if (!this.wantPlay) return
    const master = this.masterAdapter()
    const follower = this.followerAdapter()
    if (!follower || !master || master.paused) return
    this.syncFollower("start")
    this.followerStarted = true
    follower.play().catch(() => {})
  }

  /** follower 的期望位置：loop 轨按 master 位置取模（与 seek 落位同一口径）。 */
  private expectedFollowerPosition(
    master: MediaAdapter,
    follower: MediaAdapter,
  ): number {
    return mapFollowerPosition(
      master.currentTime,
      follower.duration,
      !!this.trackOfKind(this.followerKind as MediaKind)?.loop,
    )
  }

  /** follower 当前位置与期望位置的偏差（秒）；loop 轨取模到最短方向。 */
  private followerDrift(): number {
    const master = this.masterAdapter()
    const follower = this.followerAdapter()
    const followerKind = this.followerKind
    if (!master || !follower || !followerKind) return 0
    const followerDuration = normalizeDuration(follower.duration)
    if (followerDuration === null) return 0
    return normalizeDrift(
      follower.currentTime - this.expectedFollowerPosition(master, follower),
      followerDuration,
    )
  }

  // ── 心跳/累计播放时长（kernel.md §8） ─────────────────────────────

  private accumulatePlayed(): void {
    if (this.playingSince === null) return
    this.playedMs += Math.max(0, this.now() - this.playingSince)
    this.playingSince = null
  }

  private beginPlayed(): void {
    if (this.playingSince === null) this.playingSince = this.now()
  }

  // ── 媒体事件 → 信号 ────────────────────────────────────────

  private handleMediaEvent(kind: MediaKind, type: MediaEventType): void {
    const slot = this.slots[kind]
    if (!slot) return
    const adapter = slot.adapter
    const isMaster = kind === this.masterKind

    switch (type) {
      case "canplay":
        slot.ready = true
        this.emit({ type: "ready", kind })
        this.applyPendingPosition()
        if (!isMaster) {
          // 共享规则：follower 的 canplay 永不对齐（`follower-sync.ts`）。
          // 在 canplay 里写 currentTime 会发起下一次 seek，下一次 seek 又送来下一个
          // canplay —— 一个停不下来的寻址循环，画面冻住而主时钟继续走。
          this.syncFollower("follower-canplay")
        }
        // 任何一端就绪都要试一次起播：master 可能先于 follower 就绪，
        // "等两端 canplay"的要求由 tryStartMaster 内部统一判定。
        this.tryStartMaster()
        if (!isMaster) {
          // 但被拒/被打断的 follower.play() 不能把画面永远晾着：
          // 只重试播放，绝不 seek（主时钟在播、follower 已启动却停着时）。
          const master = this.masterAdapter()
          if (
            this.followerStarted &&
            master &&
            !master.paused &&
            adapter.paused
          ) {
            adapter.play().catch(() => {})
          }
        }
        return
      case "emptied":
        slot.ready = false
        if (!isMaster) {
          this.followerBuffering = false
          this.resetFollowerLifecycle()
        } else {
          this.lastMasterBuffered = []
        }
        this.emit({ type: "emptied", kind })
        return
      case "loadedmetadata":
        this.emit({ type: "loadedmetadata", kind })
        this.applyPendingPosition()
        // follower 可寻址了：每个源做一次对齐。canplay / seeked 在每次 seek 后都会
        // 再来，不能在那里强制对齐（见 follower-sync.ts）。
        if (isMaster) this.syncFollower("seek")
        else this.syncFollower("follower-loadedmetadata")
        return
      case "durationchange":
        this.emit({
          type: "durationchange",
          kind,
          duration: normalizeDuration(adapter.duration),
        })
        return
      case "timeupdate":
        if (isMaster) this.lastPosition = adapter.currentTime
        this.emit({ type: "timeupdate", kind, position: adapter.currentTime })
        return
      case "play":
        this.emit({ type: "play", kind })
        return
      case "playing":
        if (isMaster) {
          this.beginPlayed()
          // 起播顺序：master 先真正 playing，再拉起 follower（kernel.md §5）。
          this.startFollower()
        } else {
          this.followerBuffering = false
          const master = this.masterAdapter()
          // follower 的第一帧（或卡顿后的恢复帧）：主时钟在走、且 follower 确实
          // 有一帧画面时，才按阈值把落后的画面拉回来。
          // settling 期间这一帧不对表（守卫），由下面的释放让下一帧才可对表。
          if (
            this.followerStarted &&
            master &&
            !master.paused &&
            !adapter.paused &&
            adapter.readyState >= 2
          ) {
            const wasSettling = this.followerSettling
            this.syncFollower("follower-playing")
            if (wasSettling) this.resetFollowerLifecycle()
          }
        }
        this.emit({ type: "playing", kind })
        return
      case "pause":
        if (isMaster) {
          this.accumulatePlayed()
          // 主时钟停了：follower 生命周期跟着结束，下一次起播重新对齐。
          this.followerStarted = false
          this.resetFollowerLifecycle()
        } else {
          this.followerBuffering = false
        }
        this.emit({ type: "pause", kind })
        return
      case "waiting":
      case "stalled":
        if (isMaster) {
          this.accumulatePlayed()
        } else {
          // seek 之后 follower 卡住了：settling 守卫保持到它的下一个 playing 帧。
          if (this.followerSettling) this.followerStalledSinceSeek = true
          this.followerBuffering = true
        }
        this.emit({ type: "waiting", kind })
        return
      case "seeking":
        if (isMaster) this.accumulatePlayed()
        this.emit({ type: "seeking", kind })
        return
      case "seeked":
        if (!isMaster) {
          this.followerBuffering = false
          // 已缓冲的 seek 以 seeked 结束、不会有 playing：立即释放守卫，
          // 否则守卫会卡死。卡顿过的 seek 保持守卫，等它的恢复 playing 帧。
          if (this.followerSettling && !this.followerStalledSinceSeek) {
            this.followerSettling = false
          }
        }
        this.emit({ type: "seeked", kind })
        if (isMaster) {
          // 主时钟落位完成：把 follower 对齐到它的新位置（同点 0.05s 内不写）。
          this.syncFollower("seek")
          this.tryStartMaster()
        }
        // 拖动期间被合并的最新预览目标：上一笔 seek 完成后立刻落位。
        if (isMaster && this.pendingPreview !== null) {
          const next = this.pendingPreview
          this.pendingPreview = null
          this.previewSeek(next)
        }
        return
      case "ended":
        if (isMaster) {
          this.accumulatePlayed()
          this.followerStarted = false
          this.resetFollowerLifecycle()
        }
        this.emit({ type: "ended", kind })
        return
      case "volumechange":
        this.emit({
          type: "volumechange",
          kind,
          volume: adapter.volume,
          muted: adapter.muted,
        })
        return
      case "ratechange":
        this.emit({ type: "ratechange", kind, value: adapter.playbackRate })
        return
      case "error":
        slot.error = adapter.error
        if (!isMaster) {
          this.followerBuffering = false
          // 画面轨坏了不拖垮音频主时钟：只清掉 follower 生命周期，
          // 错误交给状态机记进 group.followerError（非致命）。
          this.followerStarted = false
          this.resetFollowerLifecycle()
        }
        this.emit({ type: "error", kind, error: adapter.error })
        return
      case "progress": {
        if (!isMaster) return
        const next = adapter.buffered
        if (rangesEqual(this.lastMasterBuffered, next)) return
        this.lastMasterBuffered = next
        this.emit({ type: "progress", kind })
        return
      }
      default:
        return
    }
  }

  // ── 媒体真相（快照的唯一来源） ──────────────────────────────

  readings(): GroupReadings {
    const masterKind = this.masterKind
    const followerKind = this.followerKind
    const master = this.masterAdapter()
    const follower = this.followerAdapter()
    const masterDuration = master ? normalizeDuration(master.duration) : null

    const seekable = master?.seekable ?? []
    const playedMs =
      this.playingSince === null
        ? this.playedMs
        : this.playedMs + Math.max(0, this.now() - this.playingSince)

    return {
      masterKind,
      followerKind,
      masterReady: this.allRequiredReady(),
      followerReady: followerKind ? this.isReady(followerKind) : true,
      masterPaused: master ? master.paused : true,
      masterPosition: master?.currentTime ?? this.lastPosition ?? 0,
      masterDuration,
      buffered: master?.buffered ?? [],
      seekable: seekable.length > 0 ? seekable[seekable.length - 1] : null,
      displayAspectRatio: this.displayAspectRatio(),
      drift: this.followerDrift(),
      playedMs,
      volume: this.volume,
      muted: this.effectiveMuted(),
      followerError: followerKind
        ? (this.slots[followerKind]?.error ?? null)
        : null,
      // 没有 follower 轨（剪辑版）时永远不是"画面在缓冲"。
      followerBuffering: followerKind
        ? this.followerBuffering && !!follower
        : false,
      followerSettling: followerKind ? this.followerSettling : false,
    }
  }

  /** 视觉轨的实际宽高比（未就绪 / 尺寸未知时 null）。 */
  private displayAspectRatio(): number | null {
    const size = this.adapterOf("visual")?.displaySize
    if (!size || !size.width || !size.height) return null
    const ratio = size.width / size.height
    return Number.isFinite(ratio) && ratio > 0 ? ratio : null
  }

  destroy(): void {
    for (const kind of KINDS) this.detach(kind)
    this.variant = null
    this.pendingPosition = null
    this.wantPlay = false
    this.accumulatePlayed()
  }
}
