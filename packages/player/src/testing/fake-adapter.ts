import type { MediaAdapter, MediaErrorLike, MediaEventType } from "../types"

/**
 * 内存假适配器（`dual-track-player/testing`）。
 *
 * 目的是让**状态机与 transport 同步引擎可纯单测**（kernel.md §10）：
 * happy-dom/jest-dom 对 `HTMLMediaElement` 的实现都很浅，真实媒体行为无法自动化，
 * 所以把"媒体真相"做成可编程对象，协议就有确定性的验证方式。
 */
export interface FakeMediaAdapterOptions {
  /** 已知时长（秒）。默认 30。 */
  duration?: number
  /**
   * 就绪时机：
   * - `"manual"`（默认）：测试显式 `emitReady()` 才 canplay；
   * - `"immediate"`：赋 `src` 后异步 emit loadedmetadata + canplay。
   */
  readyTiming?: "manual" | "immediate"
  /**
   * `play()` 的拒绝形态（模拟自动播放被拒 / 起播凭据被打断 / 其他失败）。
   *
   * `"aborted"` = 真实元素那条规范行为：起播凭据还没兑现（数据没到、一直在等）时被
   * 我们自己 pause / seek / 换源，浏览器把那笔"稍后兑现的起播凭据"作废并交回
   * `AbortError`。它**不是**资源失败，回归用例见 `group.test.ts` / `machine.test.ts`。
   */
  rejectPlay?: "not-allowed" | "aborted" | "generic" | null
  /** `play()` 后是否自动异步 emit `playing`。默认 true。 */
  autoPlaying?: boolean
  /** 调试标签：与 `trace` 配合，用于断言跨实例的调用顺序。 */
  label?: string
  /** 共享轨迹数组：按时间顺序记录调用与事件（形如 `audio:play`、`visual:event:playing`）。 */
  trace?: string[]
}

export class FakeMediaAdapter implements MediaAdapter {
  /** 调用轨迹，用于断言协议顺序（如 master.play 先于 follower.play）。 */
  readonly calls: string[] = []

  private readonly options: Required<FakeMediaAdapterOptions>
  private readonly handlers = new Map<MediaEventType, Set<() => void>>()

  private srcValue: string | null = null
  private preloadValue = "auto"
  private loopValue = false
  private mutedValue = false
  private volumeValue = 1
  private rateValue = 1
  private currentTimeValue = 0
  private pausedValue = true
  private seekingValue = false
  private durationValue: number
  private readyStateValue = 0
  private errorValue: MediaErrorLike | null = null
  private bufferedValue: Array<readonly [number, number]> = []
  private seekableValue: Array<readonly [number, number]> = []

  constructor(options: FakeMediaAdapterOptions = {}) {
    this.options = {
      duration: options.duration ?? 30,
      readyTiming: options.readyTiming ?? "manual",
      rejectPlay: options.rejectPlay ?? null,
      autoPlaying: options.autoPlaying ?? true,
      label: options.label ?? "media",
      trace: options.trace ?? [],
    }
    this.durationValue = this.options.duration
    this.seekableValue = [[0, this.options.duration]]
  }

  // ── 测试驱动面 ─────────────────────────────────────────────

  private record(call: string): void {
    this.calls.push(call)
    this.options.trace.push(`${this.options.label}:${call}`)
  }

  /** 触发一个媒体事件。 */
  emit(type: MediaEventType): void {
    this.record(`event:${type}`)
    for (const handler of this.handlers.get(type) ?? []) handler()
  }

  /** 测试中途改变 `play()` 的拒绝行为（如"用户点击后策略不再拦截"）。 */
  setRejectPlay(value: FakeMediaAdapterOptions["rejectPlay"]): void {
    this.options.rejectPlay = value ?? null
  }

  /** 模拟 metadata + canplay 就绪。 */
  emitReady(): void {
    this.readyStateValue = 4
    this.emit("loadedmetadata")
    this.emit("canplay")
  }

  /** 模拟致命媒体错误。 */
  emitError(error: MediaErrorLike = { code: 3, message: "decode" }): void {
    this.errorValue = error
    this.emit("error")
  }

  private displaySizeValue: { width: number; height: number } | undefined

  /** 设定画面尺寸（用于快照 aspectRatio 断言）。 */
  setDisplaySize(width: number, height: number): void {
    this.displaySizeValue = { width, height }
  }

  get displaySize(): { width: number; height: number } | undefined {
    return this.displaySizeValue
  }

  /** 设定时长（用 `Number.NaN` 模拟"metadata 未到"）。 */
  setDuration(value: number): void {
    this.durationValue = value
    this.seekableValue = [[0, value]]
  }

  /** 模拟缓冲区间（用于 buffered 读数断言）。 */
  setBuffered(ranges: Array<readonly [number, number]>): void {
    this.bufferedValue = ranges
  }

  // ── MediaAdapter 实现 ─────────────────────────────────────

  get src(): string | null {
    return this.srcValue
  }

  set src(value: string | null) {
    const unchanged = this.srcValue === value
    this.record(`src=${value ?? "null"}`)
    this.srcValue = value
    if (value === null) {
      this.readyStateValue = 0
      this.pausedValue = true
      this.emit("emptied")
      return
    }
    // 换了新资源：metadata 与播放位置都要重置（与真实元素一致）。
    if (!unchanged) {
      this.readyStateValue = 0
      this.pausedValue = true
      this.currentTimeValue = 0
    }
    if (this.options.readyTiming === "immediate") {
      queueMicrotask(() => this.emitReady())
    }
  }

  get preload(): string {
    return this.preloadValue
  }

  set preload(value: string) {
    this.preloadValue = value
  }

  get loop(): boolean {
    return this.loopValue
  }

  set loop(value: boolean) {
    this.loopValue = value
  }

  get muted(): boolean {
    return this.mutedValue
  }

  set muted(value: boolean) {
    this.mutedValue = value
  }

  get volume(): number {
    return this.volumeValue
  }

  set volume(value: number) {
    this.volumeValue = value
  }

  get playbackRate(): number {
    return this.rateValue
  }

  set playbackRate(value: number) {
    this.rateValue = value
  }

  get currentTime(): number {
    return this.currentTimeValue
  }

  set currentTime(value: number) {
    this.record(`currentTime=${value}`)
    // 与真实元素同口径：落位到**不同**位置才算开始一次 seek（同点赋值不发 seeking/seeked）。
    if (value !== this.currentTimeValue) this.seekingValue = true
    this.currentTimeValue = value
  }

  fastSeek(time: number): void {
    this.record(`fastSeek=${time}`)
    if (time !== this.currentTimeValue) this.seekingValue = true
    this.currentTimeValue = time
  }

  get paused(): boolean {
    return this.pausedValue
  }

  get seeking(): boolean {
    return this.seekingValue
  }

  get duration(): number {
    return this.durationValue
  }

  get readyState(): number {
    return this.readyStateValue
  }

  get buffered(): ReadonlyArray<readonly [number, number]> {
    return this.bufferedValue
  }

  get seekable(): ReadonlyArray<readonly [number, number]> {
    return this.seekableValue
  }

  get error(): MediaErrorLike | null {
    return this.errorValue
  }

  play(): Promise<void> {
    this.record("play")
    if (this.options.rejectPlay === "not-allowed") {
      const error = new Error("play() failed because the user didn't interact")
      error.name = "NotAllowedError"
      return Promise.reject(error)
    }
    if (this.options.rejectPlay === "aborted") {
      // 名字与真实浏览器一致（`AbortError`）：归类只看名字，不看 message。
      const error = new Error(
        "The play() request was interrupted by a call to pause()",
      )
      error.name = "AbortError"
      return Promise.reject(error)
    }
    if (this.options.rejectPlay === "generic") {
      return Promise.reject(new Error("play() failed"))
    }
    this.pausedValue = false
    this.emit("play")
    if (this.options.autoPlaying) {
      queueMicrotask(() => {
        if (!this.pausedValue) this.emit("playing")
      })
    }
    return Promise.resolve()
  }

  pause(): void {
    this.record("pause")
    if (this.pausedValue) return
    this.pausedValue = true
    this.emit("pause")
  }

  /**
   * 模拟"播放自然推进"到某个位置。
   *
   * 与直接写 `currentTime` 不同：元素自己播放前进**不会**进入 `seeking` 状态。
   * 被动对表要求 follower 不在 seeking 中，所以测试模拟"卡顿期间画面继续播"
   * 必须用这个驱动面，而不是赋值 `currentTime`。
   */
  advance(time: number): void {
    this.currentTimeValue = time
  }

  /** 模拟"外部暂停/推进"（如浏览器缓冲导致的 waiting）。 */
  emitWaiting(): void {
    this.emit("waiting")
  }

  /** 模拟 seek 完成。 */
  emitSeeked(): void {
    this.emit("seeking")
    this.seekingValue = false
    this.emit("seeked")
  }

  on(type: MediaEventType, handler: () => void): () => void {
    const set = this.handlers.get(type) ?? new Set<() => void>()
    set.add(handler)
    this.handlers.set(type, set)
    return () => {
      set.delete(handler)
    }
  }
}

export function createFakeAdapter(
  options: FakeMediaAdapterOptions = {},
): FakeMediaAdapter {
  return new FakeMediaAdapter(options)
}

/** 等待微任务与宏任务队列排空（假的 `playing` 是异步 emit 的）。 */
export function flushMediaEvents(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}
