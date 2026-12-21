/**
 * `dual-track-player` 公共类型。
 *
 * 边界铁律（docs/design/kernel.md §2）：本包不得出现任何业务字段名、业务类型名，
 * 不得 import 任何应用代码。业务侧负责把接口响应映射成 `PlayerItem`，
 * 再把 UI 建在 `PlayerSnapshot` 之上。
 */

// ─────────────────────────────────────────────────────────────
// 输入：媒体轨 / 变体 / 条目
// ─────────────────────────────────────────────────────────────

/** 轨的职责：`visual`=画面、`audio`=声音。core 据此决定主从（kernel.md §5）。 */
export type MediaKind = "visual" | "audio"

export interface MediaTrack {
  src: string
  kind: MediaKind
  /**
   * 循环播放。完整版场景：剪辑视频作为 follower 视觉轨循环，
   * 音频才是主时钟（kernel.md §5）。
   */
  loop?: boolean
  preload?: "none" | "metadata" | "auto"
}

/** 一个可切换的版本（业务取值如 edited / complete，包不解释其含义）。 */
export interface PlayerVariant {
  id: string
  /** 仅透传给 UI 显示；i18n 由应用决定。 */
  label?: string
  available: boolean
  tracks: MediaTrack[]
  /**
   * 时间轴信息，供变体切换的位置映射（kernel.md §7）：
   * - `offset`：本变体时间轴相对"作品全局时间轴"的起点（秒）；
   * - `duration`：**可缺省** —— 完整版音频时长在 metadata 到达前不可知。
   */
  timeline?: { offset?: number; duration?: number }
  /** 仅用于布局预设（aspect-ratio）。 */
  aspectRatio?: number
  /**
   * 该版本的歌词/字幕 cue（各自时间轴：剪辑版与完整版的歌词不同）。
   * 只传结构化数据，解析与渲染都归应用。
   */
  cues?: PlayerCue[]
}

/** 字幕/歌词 cue（已解析；解析与渲染都归应用，kernel.md §2）。 */
export interface PlayerCue {
  id: string
  start: number
  end: number
  text: string
}

export interface PlayerItem {
  /** 不透明 id（业务可传任何自己的 id，包不解释它）。 */
  id: string
  title?: string
  poster?: string
  variants: PlayerVariant[]
  defaultVariant: string
}

// ─────────────────────────────────────────────────────────────
// 输出：唯一快照（"翻译表"的产物，kernel.md §4）
// ─────────────────────────────────────────────────────────────

export type PlayerStatus =
  | "idle"
  | "loading"
  | "ready"
  | "playing"
  | "paused"
  | "ended"
  | "error"

/** 音量档位：把 volume+muted "翻译"成 UI 可直接消费的档位（kernel.md §4）。 */
export type VolumeLevel = "high" | "medium" | "low" | "off"

export type PlayerErrorCode =
  /** 自动播放被浏览器拒绝（NotAllowedError）——UI 应提示"点击播放"。 */
  "autoplay-blocked" | "network" | "decode" | "source-not-supported" | "unknown"

export interface PlayerError {
  code: PlayerErrorCode
  message?: string
  /** 出错时的播放位置（秒），埋点用。 */
  position: number
  variant: string
}

export interface PlayerVariantInfo {
  id: string
  label?: string
  available: boolean
}

/** 文本轨描述（包只暴露 cue 数据，不碰元素的 textTrack API）。 */
export interface PlayerTextTrackInfo {
  id: string
  label?: string
}

/** 主从健康度：调试与监控用，UI 通常不 select（kernel.md §4）。 */
export interface PlayerGroupHealth {
  master: MediaKind | null
  follower: MediaKind | null
  /** follower 当前相对"期望视觉位置"的偏差（秒），见 kernel.md §5 continuous 说明。 */
  drift: number
  followerReady: boolean
  /**
   * follower 自身的错误（kernel.md §3：只进健康度，**不写** status/error）。
   * 应用可据此决定"视觉轨坏了是否算致命"（现状完整版下算致命）。
   */
  followerError: PlayerError | null
  /**
   * follower 正卡在缓冲里（画面跟不上、master 还在走）。
   * 与顶层 `buffering`（只看 master）正交：UI 可据此显示"画面加载中"，
   * 监控/排障可据此区分"声音卡"与"画面卡"。
   */
  followerBuffering: boolean
  /**
   * follower 的 settling 守卫窗口：输运层刚给它下过 seek，还在等这一笔落定。
   * 窗口内第一帧 `playing` 不做被动对表（防止慢 seek 把自己重新武装成对齐循环）。
   * 调试/监控用，UI 一般不需要 select。
   */
  followerSettling: boolean
}

export interface PlayerSnapshot {
  itemId: string | null
  status: PlayerStatus
  /** 与 `status` 正交的四个标志（kernel.md §4：不塞进 status 枚举）。 */
  buffering: boolean
  seeking: boolean
  /**
   * 用户正拖着进度条做实时预览（`scrubStart` → `scrubEnd` 之间）。
   *
   * 与 `seeking` 正交：`scrubbing` 是**手势**，`seeking` 是**transport 的正式落位**。
   * 拖动期间内核会暂停两端、用 `scrubTo` 轻量落位（不发 seek 事件）；只有 `scrubEnd`
   * 才走一次正式的 seek 协议。UI 可据此在拖动中隐藏 loading 遮罩或改控件形态。
   */
  scrubbing: boolean
  blocked: boolean

  /** 以下时间轴字段一律来自 **master**（剪辑版=visual，完整版=audio）。 */
  currentTime: number
  /** `null` = 未知（metadata 未到）。不要用 0 表示未知。 */
  duration: number | null
  buffered: ReadonlyArray<readonly [number, number]>
  seekable: readonly [number, number] | null

  playbackRate: number
  volume: number
  muted: boolean
  volumeLevel: VolumeLevel

  /** 变体路由的**投影**：`variant` 只在切换成功后提交，切换中读 `pendingVariant`。 */
  variant: string | null
  pendingVariant: string | null
  variants: readonly PlayerVariantInfo[]

  /** 画面宽高比：优先取视觉轨的实际尺寸，回退到变体声明的 `aspectRatio`。 */
  aspectRatio: number | null

  textTracks: readonly PlayerTextTrackInfo[]
  textTrackEnabled: boolean
  activeCue: PlayerCue | null

  fullscreen: { active: boolean; available: boolean }
  pictureInPicture: { active: boolean; available: boolean }

  error: PlayerError | null
  group: PlayerGroupHealth
}

// ─────────────────────────────────────────────────────────────
// 下行：命令（UI 唯一的写入口，kernel.md §3）
// ─────────────────────────────────────────────────────────────

export type PlayerCommand =
  | { type: "play" }
  | { type: "pause" }
  | { type: "togglePlay" }
  | { type: "seek"; time: number }
  | { type: "seekBy"; delta: number }
  /**
   * 拖动预览的三段式协议（live scrubbing）：
   * - `scrubStart`：记录拖动意图并暂停两端（不产生 pause 事件）；
   * - `scrubTo`：轻量落位（可 fastSeek），不发 seek 事件、不做 pause/resume；
   * - `scrubEnd`：正式 seek 到最终位置，只发一次 seeking/seeked，并按拖动前的意图恢复。
   *
   * `scrubCancel` 是辅助出口：点中滑块等"按下但没改值"的手势不产生 seek 事件，
   * 直接恢复拖动前的播放意图（否则一次普通点击会白记一次 seek）。
   *
   * 为什么不能每个拖动 tick 都走 `seek`：后者会暂停两端、发事件、等 `seeked`、再恢复；
   * 高频调用会把 telemetry 的 seekCount 打爆，也会让 transport 在 seeked 竞争里抖动。
   */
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
  | { type: "enterFullscreen" }
  | { type: "exitFullscreen" }
  | { type: "toggleFullscreen" }
  | { type: "togglePictureInPicture" }
  /**
   * 声明式装载（**幂等**，kernel.md §7/§9 收口）：同一「条目 + 变体 + 媒体轨」已装载时
   * 不重置播放、不发 `sourcechange`。展示面切换（组件重挂载后又 dispatch 一次 load）
   * 因此不会触发续播 seek 与瞬时重缓冲。
   *
   * 同一媒体但**非媒体字段**（`label`/`cues`/`aspectRatio` 等）有变化时，
   * 只刷新条目对象（快照字段立刻可见），媒体本身不重新装载。
   */
  | { type: "load"; item: PlayerItem; variant?: string }
  /** 强制重新装载同一媒体（错误重试、"重新打开"）：不走去重，必发 `sourcechange`。 */
  | { type: "reload" }
  /** 只影响埋点上下文，绝不影响播放（kernel.md §8）。 */
  | { type: "setTelemetryContext"; patch: Record<string, string | number> }

// ─────────────────────────────────────────────────────────────
// 上行：事件（行为数据/监控的唯一来源，kernel.md §8）
// ─────────────────────────────────────────────────────────────

export type PlayerEvent =
  | {
      type: "sourcechange"
      itemId: string
      variant: string
      /**
       * 装载这一刻的累计播放毫秒（与 `heartbeat.playedMs` 是同一个计数器）。
       *
       * 这是**该条目的时长基准**：整个页面会话共用一个只增不减的计数器，应用侧
       * 必须知道"这条从计数器的哪个数开始算"，才能用 `当前读数 − 基准` 得到它的时长。
       * 装载事件自带这个数，就不必再靠"丢弃装载后的第一拍"去猜 —— 那会白白丢掉
       * 装载到第一拍之间的 0~一个心跳周期（表现为 `duration: 0` 的记录）。
       */
      playedMs: number
    }
  /**
   * 元素级事件：完整版里 master 与 follower 都会发一条。
   * `role` 标明是哪条轨 —— 行为统计只认 master，否则 `playCount`/`pauseCount` 会翻倍
   * （与 `waiting`/`error` 的 `role` 同口径）。
   */
  | { type: "play"; role: MediaKind; position: number; variant: string }
  | { type: "pause"; role: MediaKind; position: number; variant: string }
  | { type: "playing"; role: MediaKind; position: number; variant: string }
  | {
      type: "waiting"
      /** 卡顿的是哪条轨 —— 与 `error.role` 同口径，便于区分"声音卡"与"画面卡"。 */
      role: MediaKind
      position: number
      variant: string
    }
  | { type: "seeking"; from: number; to: number; variant: string }
  | { type: "seeked"; from: number; to: number; variant: string }
  | { type: "variantchange"; from: string | null; to: string; position: number }
  | { type: "ratechange"; value: number }
  | { type: "volumechange"; volume: number; muted: boolean }
  | { type: "texttrackchange"; enabled: boolean }
  | { type: "blocked"; position: number; variant: string }
  | {
      type: "error"
      code: PlayerErrorCode
      /** 出错的是哪条轨（master 的错误才是致命的，follower 只进健康度）。 */
      role: MediaKind
      position: number
      variant: string
      message?: string
    }
  | { type: "ended"; position: number; variant: string }
  | { type: "resync"; drift: number; corrected: number; variant: string }
  | {
      type: "heartbeat"
      position: number
      duration: number | null
      /** 累计"实际推进"的毫秒数（主时钟），而非单点位置 —— 见 kernel.md §8。 */
      playedMs: number
      variant: string
    }

/** 事件信封：`at` 与业务上下文一起交付，便于埋点关联（kernel.md §8）。 */
export interface PlayerEventRecord {
  at: number
  context: Readonly<Record<string, string | number>>
  event: PlayerEvent
}

// ─────────────────────────────────────────────────────────────
// 可选能力端口（core 不碰 DOM，见 kernel.md §10）
// ─────────────────────────────────────────────────────────────

export interface FullscreenPort {
  readonly available: boolean
  request(element: Element): Promise<void>
  exit(): Promise<void>
  isActive(): boolean
  onChange(listener: (active: boolean) => void): () => void
}

export interface PictureInPicturePort {
  readonly available: boolean
  request(element: Element): Promise<void>
  exit(): Promise<void>
  isActive(): boolean
  onChange(listener: (active: boolean) => void): () => void
}

// ─────────────────────────────────────────────────────────────
// 媒体适配器（kernel.md §6 R1：支持动态 attach/detach）
// ─────────────────────────────────────────────────────────────

export type MediaEventType =
  | "loadedmetadata"
  | "durationchange"
  | "canplay"
  | "play"
  | "playing"
  | "pause"
  | "waiting"
  | "stalled"
  | "seeking"
  | "seeked"
  | "timeupdate"
  | "ended"
  | "error"
  | "volumechange"
  | "ratechange"
  | "progress"
  | "emptied"

export interface MediaErrorLike {
  code?: number
  message?: string
  name?: string
}

/**
 * 媒体元素的**最小结构化接口**。原生 `<video>/<audio>`、假 adapter
 * （`dual-track-player/testing`）以及未来的自定义媒体元素都实现它。
 */
export interface MediaAdapter {
  // 可读写：由 core 统一设定（kernel.md §6 R2：属性策略归 core，不归 JSX）
  src: string | null
  preload: string
  loop: boolean
  muted: boolean
  volume: number
  playbackRate: number
  currentTime: number

  // 只读：媒体真相
  readonly paused: boolean
  /**
   * 元素是否正处在一次 seek 中（对应 `HTMLMediaElement.seeking`）。
   *
   * 内核靠它区分两种"看起来都不用动"的情况：要落位的地方**就是**当前位置
   * （no-op seek，浏览器不会发 `seeked`）与"另一次 seek 还在路上"（要接着等）。
   * 见 `MediaGroup.seek` 的同点 seek 分支。
   */
  readonly seeking: boolean
  readonly duration: number
  readonly readyState: number
  readonly buffered: ReadonlyArray<readonly [number, number]>
  readonly seekable: ReadonlyArray<readonly [number, number]>
  readonly error: MediaErrorLike | null

  play(): Promise<void>
  pause(): void
  /**
   * 近似 seek 到最近关键帧（可选）。Safari / Firefox 有原生 `fastSeek()`，
   * Chrome / Edge 没有 —— 实现方必须自己回退到 `currentTime`。
   * 只用于拖动预览；正式落位仍走精确的 `currentTime`。
   */
  fastSeek?(time: number): void
  load?(): void
  /** 订阅媒体事件，返回解绑函数。 */
  on(type: MediaEventType, handler: () => void): () => void
  /**
   * 底层 DOM 元素（可选）。仅供需要 Element 的能力端口使用
   * （画中画、以及未来的自定义媒体元素），core 逻辑不得依赖它。
   */
  readonly element?: Element
  /** 画面实际尺寸（可选）：用于快照的 `aspectRatio`（布局预设）。 */
  readonly displaySize?: { width: number; height: number }
  destroy?(): void
}

// ─────────────────────────────────────────────────────────────
// 选项与实例
// ─────────────────────────────────────────────────────────────

export interface MediaConfig {
  /**
   * follower 视觉轨强制静音。默认 true（完整版必须为 true）。
   *
   * 注：`src` 一律**按需赋值** —— 只有当前变体里的轨会被赋 `src`，
   * 非激活变体不预载（kernel.md §6 R2；与现状"切到完整版才挂 audio 元素"等价）。
   */
  muteFollower?: boolean
  /** 当前变体里没有的轨（= 非激活轨）的 `preload`。默认 "none"。 */
  inactivePreload?: "none" | "metadata" | "auto"
  /** 以下三项是**元素创建期**的静态属性，由应用经 core 配置声明（kernel.md §6 R2）。 */
  playsInline?: boolean
  disablePictureInPicture?: boolean
  crossOrigin?: "anonymous" | "use-credentials" | null
}

/** 变体切换时的位置映射策略（kernel.md §7）。默认 `reset`（与现状一致）。 */
export type VariantPositionPolicy =
  | { mode: "reset" }
  | { mode: "identity" }
  | { mode: "offsetMap" }

export interface PlayerOptions {
  /** 初始适配器；也可后续 `attach()`（R1）。 */
  adapters?: Partial<Record<MediaKind, MediaAdapter>>
  media?: MediaConfig
  /** 资源就绪后自动起播。默认 true（与现状一致）。 */
  autoPlay?: boolean
  volume?: number
  muted?: boolean
  playbackRate?: number
  /** 文本轨默认是否开启。默认 true。 */
  textTrackEnabled?: boolean
  /** 心跳间隔（毫秒）。默认 10000。 */
  heartbeatMs?: number
  telemetryContext?: Record<string, string | number>
  variantPosition?: VariantPositionPolicy
  fullscreen?: FullscreenPort
  pictureInPicture?: PictureInPicturePort
  /** 注入时钟（测试用）。默认 `Date.now`。 */
  now?: () => number
}

export interface Player {
  getSnapshot(): PlayerSnapshot
  subscribe(listener: () => void): () => void
  dispatch(command: PlayerCommand): void
  subscribeEvents(listener: (record: PlayerEventRecord) => void): () => void
  /**
   * 订阅主时钟位置（秒）。**高频率**（`timeupdate` ~4Hz + seek 落点），
   * 刻意不走快照 —— 进度条/歌词这类 60Hz 消费者用它，避免把高频值塞进
   * store 触发全量重渲染。
   */
  subscribePosition(listener: (position: number) => void): () => void
  /** R1：元素动态挂载/卸载（React ref 回调、条件渲染）。 */
  attach(kind: MediaKind, adapter: MediaAdapter): void
  /**
   * 卸载某条轨的元素。可选 `adapter` 做**身份校验**：只有当前挂载的仍是它时才卸载。
   * 重叠挂载场景（React 退出动画期间新旧两棵树共存）必须传，否则旧树的卸载会把
   * 新树刚挂上的元素夺走（kernel.md §6 R1）。
   */
  detach(kind: MediaKind, adapter?: MediaAdapter): void
  /**
   * R3：全屏目标容器，由应用注入（`useFullscreenRef`）。
   *
   * 可选 `previous` 做**身份校验**：只有当前目标仍是它时才清空。重叠挂载
   * （退出动画期间新旧两棵树共存）必须传，否则旧树的 ref 置空会把新树刚注册的
   * 全屏目标清掉，之后按 F 全屏会静默失效。
   */
  setFullscreenElement(element: Element | null, previous?: Element): void
  /**
   * 媒体属性策略（**谁创建 adapter 谁读**：包内 `<MediaSlot>`、以及应用侧自建常驻元素
   * 的 adapter 装配处，kernel.md §6 R2）。
   */
  getMediaConfig(): Readonly<Required<MediaConfig>>
  /**
   * 精确读取主时钟（秒）。快照里的 `currentTime`/`duration` 是**上次媒体事件时**的
   * 值，可能滞后一个事件周期（timeupdate ~4Hz）；需要精确落点/统计时用这个。
   */
  getClock(): { position: number; duration: number | null }
  /**
   * **立刻补发一拍 `heartbeat`**（结算），不走心跳定时器、也**不判当前是否在播**。
   *
   * 秒表（`readings().playedMs`）只在真正推进时增长，暂停/结束时它已经停住 ——
   * 所以任何时刻读它都安全：读到的是"到这一刻为止真实播了多少"，不会把空闲算进去。
   * 而未真正起播过的尾巴本就没有增量，补拍是**幂等**的（差值恒为 0）。
   *
   * 两处用途（见 `behavior-telemetry` 的结算模型）：
   * - **换条目**：内核在 `applyLoad` 里自动补一拍，把旧条目的尾巴结算掉；
   * - **关播放面**（关弹窗/关小窗/离开 watch）：应用在卸载时主动调一次。
   *
   * 未装载任何条目（没有可用变体）时是 no-op。
   */
  flushHeartbeat(): void
  setTelemetryContext(patch: Record<string, string | number>): void
  destroy(): void
}
