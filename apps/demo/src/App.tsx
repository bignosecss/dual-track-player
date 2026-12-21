import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react"
import type { PlayerSnapshot, PlayerStatus } from "dual-track-player"
import {
  MediaSlot,
  PlayerProvider,
  useCreatePlayer,
  usePlayer,
  usePlayerDispatch,
  usePlayerEvents,
  usePlayerSelector,
} from "dual-track-player/react"
import {
  COMPLETE_VARIANT_ID,
  DEMO_ITEM,
  EDITED_VARIANT_ID,
} from "./demo-item"
import {
  appendEventRow,
  createEventRow,
  EVENT_STREAM_CAPACITY,
  type EventLogRow,
} from "./event-log"
import {
  createStallInjector,
  DEFAULT_STALL_DURATION_MS,
  type StallInjector,
  type StallTarget,
} from "./fault-injection"
import {
  formatClock,
  formatSecondsValue,
  formatSignedSeconds,
  formatTimestamp,
} from "./format"
import { resolveBufferingDisplay } from "./display"

const REPOSITORY_URL = "https://github.com/bignosecss/dual-track-player"
const ARTICLE_URL =
  "https://github.com/bignosecss/dual-track-player/blob/main/docs/articles/dual-track-playback.md"
const ARCHITECTURE_URL =
  "https://bignosecss.github.io/dual-track-player/architecture/index.html"

const STATUS_LABELS: Record<PlayerStatus, string> = {
  idle: "空闲",
  loading: "加载中",
  ready: "就绪",
  playing: "播放中",
  paused: "已暂停",
  ended: "已结束",
  error: "错误",
}

const selectSnapshot = (snapshot: PlayerSnapshot): PlayerSnapshot => snapshot

type MetricTone = "default" | "good" | "warn" | "error" | "dim"

interface MetricCardProps {
  label: string
  value: string
  display: ReactNode
  testId?: string
  tone?: MetricTone
  hint?: string
}

function MetricCard({
  label,
  value,
  display,
  testId,
  tone = "default",
  hint,
}: MetricCardProps) {
  return (
    <div className="metric-card">
      <span className="metric-label">{label}</span>
      <span
        className="metric-value"
        data-testid={testId}
        data-value={value}
        data-tone={tone}
      >
        {display}
      </span>
      {hint ? <span className="metric-hint">{hint}</span> : null}
    </div>
  )
}

function BooleanValue({ value }: { value: boolean }) {
  return (
    <>
      <span>{String(value)}</span>
      <span className="metric-aside">{value ? "是" : "否"}</span>
    </>
  )
}

function booleanTone(value: boolean, activeIsWarn = true): MetricTone {
  if (value) return activeIsWarn ? "warn" : "good"
  return "dim"
}

function statusTone(status: PlayerStatus): MetricTone {
  if (status === "playing") return "good"
  if (status === "error") return "error"
  if (status === "loading" || status === "ended") return "warn"
  return "default"
}

function PlayIcon({ playing }: { playing: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="control-icon" aria-hidden="true">
      {playing ? (
        <>
          <rect x="3" y="2.5" width="3.5" height="11" rx="1" />
          <rect x="9.5" y="2.5" width="3.5" height="11" rx="1" />
        </>
      ) : (
        <path d="M4 2.4 13.2 8 4 13.6V2.4Z" />
      )}
    </svg>
  )
}

function SoundIcon({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="control-icon" aria-hidden="true">
      <path d="M2.2 6.2h2.5L8 3.4v9.2L4.7 9.8H2.2V6.2Z" />
      {muted ? (
        <path d="m10.4 6.1 3.3 3.8m0-3.8-3.3 3.8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      ) : (
        <>
          <path d="M10.2 5.8c1.3 1.2 1.3 3.2 0 4.4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          <path d="M12.1 4.2c2.4 2.2 2.4 5.4 0 7.6" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </>
      )}
    </svg>
  )
}

function DemoWorkspace() {
  const player = usePlayer()
  const dispatch = usePlayerDispatch()
  const snapshot = usePlayerSelector(selectSnapshot)
  const [eventRows, setEventRows] = useState<EventLogRow[]>([])
  const [activeStall, setActiveStall] = useState<StallTarget | null>(null)
  const nextEventId = useRef(1)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const injectorRef = useRef<StallInjector | null>(null)
  const scrubbingRef = useRef(false)
  const scrubMovedRef = useRef(false)
  const scrubValueRef = useRef(0)
  const scrubCleanupRef = useRef<(() => void) | null>(null)

  usePlayerEvents((record) => {
    const current = player.getSnapshot()
    const row = createEventRow(record, current, nextEventId.current)
    nextEventId.current += 1
    setEventRows((rows) => appendEventRow(rows, row))
  })

  useEffect(() => {
    const injector = createStallInjector({
      durationMs: DEFAULT_STALL_DURATION_MS,
      resolveElement: (target) => {
        const selector = target === "visual" ? "video" : "audio"
        return stageRef.current?.querySelector<HTMLMediaElement>(selector) ?? null
      },
      onStateChange: (target) => setActiveStall(target),
      // If the transport was paused (or left `playing`) during the injection,
      // recovery must not resume the frozen element behind a paused status.
      shouldResume: () => player.getSnapshot().status === "playing",
    })
    injectorRef.current = injector
    return () => {
      injector.cancel()
      injectorRef.current = null
    }
  }, [player])

  useEffect(() => {
    return () => {
      scrubCleanupRef.current?.()
      scrubCleanupRef.current = null
    }
  }, [])

  useEffect(() => {
    dispatch({ type: "load", item: DEMO_ITEM, variant: COMPLETE_VARIANT_ID })
    return () => {
      injectorRef.current?.cancel()
      player.destroy()
    }
  }, [dispatch, player])

  const duration = snapshot.duration ?? 0
  const currentTime = Math.min(Math.max(snapshot.currentTime, 0), duration)
  const progressPercent = duration > 0 ? (currentTime / duration) * 100 : 0
  const isPlaying = snapshot.status === "playing"
  const isEdited = snapshot.variant === EDITED_VARIANT_ID
  const pendingLabel =
    snapshot.pendingVariant === COMPLETE_VARIANT_ID
      ? "完整版"
      : snapshot.pendingVariant === EDITED_VARIANT_ID
        ? "剪辑版"
        : null
  const master = snapshot.group.master ?? ""
  const follower = snapshot.group.follower ?? ""
  const masterLabel = master || "—"
  const followerLabel = follower || "—"
  const playLabel = isPlaying ? "暂停" : snapshot.status === "ended" ? "从头播放" : "播放"
  const stallDisabled =
    activeStall !== null || !isPlaying || snapshot.pendingVariant !== null
  // Display layer over the frozen kernel: a paused transport masks a stale
  // `buffering` bit (unless a variant switch is pending; see resolveBufferingDisplay).
  const bufferingDisplay = resolveBufferingDisplay(snapshot)
  const driftTone = Math.abs(snapshot.group.drift) > 0.2 ? "warn" : "good"

  const handleSelectVariant = (id: string) => {
    if (snapshot.variant === id && snapshot.pendingVariant === null) return
    injectorRef.current?.cancel()
    dispatch({ type: "selectVariant", id })
  }

  const handleStall = (target: StallTarget) => {
    if (!isPlaying || activeStall || snapshot.pendingVariant !== null) return
    injectorRef.current?.start(target)
  }

  const clampTime = (value: number): number =>
    Math.min(Math.max(value, 0), duration)

  /** Keyboard / programmatic `change` (no pointer session) keeps the direct seek path. */
  const handleSeekInput = (event: ChangeEvent<HTMLInputElement>) => {
    if (duration <= 0) return
    const time = clampTime(Number(event.currentTarget.value))
    if (scrubbingRef.current) {
      scrubMovedRef.current = true
      scrubValueRef.current = time
      dispatch({ type: "scrubTo", time })
      return
    }
    dispatch({ type: "seek", time })
  }

  /** End a pointer-drag session: `scrubEnd` only when the value actually moved. */
  const endScrub = (cancelled: boolean) => {
    scrubCleanupRef.current?.()
    scrubCleanupRef.current = null
    if (!scrubbingRef.current) return
    scrubbingRef.current = false
    if (cancelled || !scrubMovedRef.current) {
      dispatch({ type: "scrubCancel" })
      return
    }
    dispatch({ type: "scrubEnd", time: scrubValueRef.current })
  }

  const handleSeekPointerDown = (event: ReactPointerEvent<HTMLInputElement>) => {
    if (duration <= 0 || event.button !== 0) return
    if (scrubbingRef.current) endScrub(true)
    const input = event.currentTarget
    try {
      // Capture the pointer so pointerup is delivered even when the button is
      // released outside the window (otherwise the scrub session could stay open).
      input.setPointerCapture(event.pointerId)
    } catch {
      // Capture is best-effort; the window listeners below still end normal drags.
    }
    const startValue = clampTime(Number(input.value))
    scrubbingRef.current = true
    scrubMovedRef.current = false
    scrubValueRef.current = startValue
    dispatch({ type: "scrubStart", time: startValue })
    const onPointerEnd = (pointerEvent: PointerEvent) => {
      endScrub(pointerEvent.type === "pointercancel")
    }
    const onBlur = () => endScrub(true)
    window.addEventListener("pointerup", onPointerEnd, { once: true })
    window.addEventListener("pointercancel", onPointerEnd, { once: true })
    input.addEventListener("blur", onBlur, { once: true })
    scrubCleanupRef.current = () => {
      window.removeEventListener("pointerup", onPointerEnd)
      window.removeEventListener("pointercancel", onPointerEnd)
      input.removeEventListener("blur", onBlur)
    }
  }

  /** Keyboard input during a stuck pointer session cancels it before seeking. */
  const handleSeekKeyDown = () => {
    if (scrubbingRef.current) endScrub(true)
  }

  return (
    <div className="app-shell">
      <div className="ambient" aria-hidden="true">
        <span className="ambient-orb ambient-orb-one" />
        <span className="ambient-orb ambient-orb-two" />
      </div>

      <header className="site-header">
        <div className="brand-row">
          <div className="brand-block">
            <div className="brand-mark" aria-hidden="true">
              <span className="brand-track brand-track-master" />
              <span className="brand-track brand-track-follower" />
              <span className="brand-playhead" />
            </div>
            <div>
              <p className="eyebrow">HEADLESS KERNEL · LIVE DEMO</p>
              <h1>dual-track-player · 双轨播放</h1>
            </div>
          </div>
          <nav className="header-links" aria-label="项目链接">
            <a href={REPOSITORY_URL} target="_blank" rel="noreferrer">
              GitHub 仓库 <span aria-hidden="true">↗</span>
            </a>
            <a href={ARTICLE_URL} target="_blank" rel="noreferrer">
              设计文章 <span aria-hidden="true">↗</span>
            </a>
            <a href={ARCHITECTURE_URL} target="_blank" rel="noreferrer">
              活架构图 <span aria-hidden="true">↗</span>
            </a>
          </nav>
        </div>
        <p className="tagline">
          完整音频当主时钟，静音循环视频只负责跟随。用一个可播放的工作台观察
          drift、卡顿恢复、恢复对表与变体切换时的 master 选举。
        </p>
      </header>

      <main className="workspace">
        <section className="player-column" aria-labelledby="stage-heading">
          <div className="panel stage-card">
            <div className="stage-top">
              <div>
                <p className="eyebrow">PLAYBACK STAGE</p>
                <h2 id="stage-heading">
                  {isEdited
                    ? "剪辑版 · 单视频主时钟"
                    : "完整版 · 音频主时钟 + 循环视觉"}
                </h2>
              </div>
              <div className="route-group">
                <div
                  className="route-pill"
                  aria-label={`master ${masterLabel}, follower ${followerLabel}`}
                >
                  <span className="route-node route-master">
                    <span className="route-key">master</span>
                    <strong>{masterLabel}</strong>
                  </span>
                  <span className="route-arrow" aria-hidden="true">
                    →
                  </span>
                  <span
                    className={`route-node ${follower ? "route-follower" : "route-empty"}`}
                  >
                    <span className="route-key">follower</span>
                    <strong>{followerLabel}</strong>
                  </span>
                </div>
                {pendingLabel ? (
                  <span className="pending-chip" role="status">
                    切换中 → {pendingLabel}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="stage-frame" ref={stageRef}>
              <MediaSlot kind="visual" className="stage-video" />
              <MediaSlot kind="audio" className="stage-audio" />
              {activeStall ? (
                <div className="stage-simulation" role="status" aria-live="polite">
                  <span className="simulation-dot" aria-hidden="true" />
                  正在模拟{activeStall === "visual" ? "画面卡顿" : "声音卡顿"} · 约
                  {Math.round(DEFAULT_STALL_DURATION_MS / 100) / 10}s 后恢复
                </div>
              ) : null}
            </div>

            <div className="transport">
              <div className="transport-main">
                <button
                  type="button"
                  className="play-button"
                  data-testid="btn-play-toggle"
                  aria-label={playLabel}
                  onClick={() => dispatch({ type: "togglePlay" })}
                >
                  <PlayIcon playing={isPlaying} />
                  <span>{playLabel}</span>
                </button>

                <div className="time-readout" aria-label="播放时间">
                  <span className="time-current">{formatClock(snapshot.currentTime)}</span>
                  <span className="time-divider" aria-hidden="true">
                    /
                  </span>
                  <span className="time-duration">{formatClock(duration)}</span>
                </div>

                <div className="transport-spacer" />

                <button
                  type="button"
                  className="ghost-button mute-button"
                  data-testid="btn-mute"
                  aria-label={snapshot.muted ? "取消静音" : "静音"}
                  onClick={() => dispatch({ type: "toggleMute" })}
                >
                  <SoundIcon muted={snapshot.muted} />
                  <span>{snapshot.muted ? "已静音" : "声音"}</span>
                </button>
              </div>

              <input
                className="seek-slider"
                data-testid="seek-slider"
                aria-label="播放进度"
                aria-valuetext={`${formatClock(snapshot.currentTime)} / ${formatClock(duration)}`}
                type="range"
                min={0}
                max={duration}
                step={0.01}
                value={currentTime}
                disabled={duration <= 0}
                onPointerDown={handleSeekPointerDown}
                onChange={handleSeekInput}
                onKeyDown={handleSeekKeyDown}
                style={{ "--seek-progress": `${progressPercent}%` } as CSSProperties}
              />

              <div className="variant-row">
                <span className="control-label">变体</span>
                <div className="segmented-control" role="group" aria-label="变体切换">
                  <button
                    type="button"
                    className={`segment-button ${snapshot.variant === COMPLETE_VARIANT_ID ? "is-active" : ""}`}
                    data-testid="btn-variant-complete"
                    aria-pressed={snapshot.variant === COMPLETE_VARIANT_ID}
                    onClick={() => handleSelectVariant(COMPLETE_VARIANT_ID)}
                  >
                    完整版
                    <span className="segment-sub">audio master</span>
                  </button>
                  <button
                    type="button"
                    className={`segment-button ${snapshot.variant === EDITED_VARIANT_ID ? "is-active" : ""}`}
                    data-testid="btn-variant-edited"
                    aria-pressed={snapshot.variant === EDITED_VARIANT_ID}
                    onClick={() => handleSelectVariant(EDITED_VARIANT_ID)}
                  >
                    剪辑版
                    <span className="segment-sub">video master</span>
                  </button>
                </div>
                <span className="variant-meta">
                  {snapshot.pendingVariant
                    ? "正在切换并等待新 master 就绪"
                    : isEdited
                      ? "单个 video 同时承担画面、声音与时间轴"
                      : "audio 是唯一声音与时间轴；visual 静音循环跟随"}
                </span>
              </div>
            </div>
          </div>

          <div className="explain-grid" aria-label="如何阅读这个 demo">
            <article className="explain-card">
              <span className="explain-index">01</span>
              <h3>主时钟唯一</h3>
              <p>完整版里只有 audio 写 status、currentTime 与 ended；visual 仅接收同步命令。</p>
            </article>
            <article className="explain-card">
              <span className="explain-index">02</span>
              <h3>恢复看对表</h3>
              <p>follower 的 canplay 永不寻址；只有显式同步点与恢复帧才可能落位一次。</p>
            </article>
            <article className="explain-card">
              <span className="explain-index">03</span>
              <h3>变体即选举</h3>
              <p>切到剪辑版让 video 成为 master；切回完整版重新选 audio 并接回 visual。</p>
            </article>
          </div>
        </section>

        <aside className="debug-column" aria-labelledby="debug-heading">
          <section className="panel debug-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">KERNEL SNAPSHOT</p>
                <h2 id="debug-heading">调试面板</h2>
              </div>
              <span className={`status-chip status-${snapshot.status}`}>
                {snapshot.status} · {STATUS_LABELS[snapshot.status]}
              </span>
            </div>
            <p className="panel-hint">
              卡顿时看 drift 与 followerBuffering / buffering；恢复后看对表。
            </p>

            <div className="metric-grid">
              <MetricCard
                label="status"
                testId="metric-status"
                value={snapshot.status}
                tone={statusTone(snapshot.status)}
                display={
                  <>
                    <span>{snapshot.status}</span>
                    <span className="metric-aside">{STATUS_LABELS[snapshot.status]}</span>
                  </>
                }
              />
              <MetricCard
                label="variant"
                testId="metric-variant"
                value={snapshot.variant ?? COMPLETE_VARIANT_ID}
                display={
                  <>
                    <span>{isEdited ? "剪辑版" : "完整版"}</span>
                    <span className="metric-aside">
                      {snapshot.variant ?? COMPLETE_VARIANT_ID}
                    </span>
                  </>
                }
              />
              <MetricCard
                label="master"
                testId="metric-master"
                value={master}
                tone={master ? "good" : "dim"}
                display={
                  master ? (
                    <>
                      <span>{master}</span>
                      <span className="metric-aside">时间轴</span>
                    </>
                  ) : (
                    "—"
                  )
                }
              />
              <MetricCard
                label="follower"
                testId="metric-follower"
                value={follower}
                tone={follower ? "default" : "dim"}
                display={
                  follower ? (
                    <>
                      <span>{follower}</span>
                      <span className="metric-aside">从轨</span>
                    </>
                  ) : (
                    "—"
                  )
                }
              />
              <MetricCard
                label="drift"
                testId="metric-drift"
                value={formatSignedSeconds(snapshot.group.drift)}
                tone={driftTone}
                display={`${formatSignedSeconds(snapshot.group.drift)} s`}
                hint="follower − 期望循环位置"
              />
              <MetricCard
                label="position"
                testId="metric-position"
                value={formatSecondsValue(snapshot.currentTime)}
                display={
                  <>
                    <span>{formatClock(snapshot.currentTime)}</span>
                    <span className="metric-aside">
                      {formatSecondsValue(snapshot.currentTime)}s
                    </span>
                  </>
                }
              />
              <MetricCard
                label="duration"
                testId="metric-duration"
                value={formatSecondsValue(snapshot.duration)}
                display={
                  <>
                    <span>{formatClock(duration)}</span>
                    <span className="metric-aside">{formatSecondsValue(snapshot.duration)}s</span>
                  </>
                }
              />
              <MetricCard
                label="buffering"
                testId="metric-buffering"
                value={String(bufferingDisplay.value)}
                tone={booleanTone(bufferingDisplay.value)}
                display={
                  <>
                    <BooleanValue value={bufferingDisplay.value} />
                    {bufferingDisplay.masked ? (
                      <span
                        className="metric-chip"
                        data-testid="metric-buffering-chip"
                        title="内核 buffering 位在 paused 时保留；demo 按显示语义显示为 false，下次 playing 清零"
                      >
                        掩码
                      </span>
                    ) : null}
                  </>
                }
                hint={bufferingDisplay.hint}
              />
              <MetricCard
                label="followerBuffering"
                testId="metric-follower-buffering"
                value={String(snapshot.group.followerBuffering)}
                tone={booleanTone(snapshot.group.followerBuffering)}
                display={<BooleanValue value={snapshot.group.followerBuffering} />}
                hint="画面卡、声音继续"
              />
              <MetricCard
                label="followerSettling"
                testId="metric-follower-settling"
                value={String(snapshot.group.followerSettling)}
                tone={booleanTone(snapshot.group.followerSettling)}
                display={<BooleanValue value={snapshot.group.followerSettling} />}
                hint="seek 守卫窗口"
              />
              <MetricCard
                label="followerReady"
                testId="metric-follower-ready"
                value={String(snapshot.group.followerReady)}
                tone={snapshot.group.followerReady ? "good" : "dim"}
                display={<BooleanValue value={snapshot.group.followerReady} />}
              />
              <MetricCard
                label="blocked"
                testId="metric-blocked"
                value={String(snapshot.blocked)}
                tone={booleanTone(snapshot.blocked)}
                display={<BooleanValue value={snapshot.blocked} />}
              />
              <MetricCard
                label="followerError"
                testId="metric-follower-error"
                value={snapshot.group.followerError?.code ?? "none"}
                tone={snapshot.group.followerError ? "error" : "dim"}
                display={snapshot.group.followerError?.code ?? "none"}
              />
              <MetricCard
                label="error"
                testId="metric-error"
                value={snapshot.error?.code ?? "none"}
                tone={snapshot.error ? "error" : "dim"}
                display={snapshot.error?.code ?? "none"}
              />
            </div>
          </section>

          <section className="panel stall-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">SIMULATED STALLS</p>
                <h2>故障注入</h2>
              </div>
              {activeStall ? (
                <span className="stall-chip" role="status">
                  正在模拟：{activeStall === "visual" ? "画面卡顿" : "声音卡顿"}
                </span>
              ) : (
                <span className="stall-idle">{isPlaying ? "可注入" : "播放后可注入"}</span>
              )}
            </div>
            <p className="panel-hint">
              这是 demo 层的模拟，不是内核特性：短暂冻结目标轨，并派发与真实缓冲欠载一致的
              waiting / playing 事件序列，观察 drift 如何增大并在恢复后对表。
            </p>
            <div className="stall-actions">
              <button
                type="button"
                className="stall-button stall-audio"
                data-testid="btn-stall-audio"
                disabled={stallDisabled}
                aria-busy={activeStall === "audio"}
                onClick={() => handleStall("audio")}
              >
                {activeStall === "audio" ? "声音卡顿中…" : "让声音卡一下"}
              </button>
              <button
                type="button"
                className="stall-button stall-visual"
                data-testid="btn-stall-visual"
                disabled={stallDisabled}
                aria-busy={activeStall === "visual"}
                onClick={() => handleStall("visual")}
              >
                {activeStall === "visual" ? "画面卡顿中…" : "让画面卡一下"}
              </button>
            </div>
          </section>

          <section className="panel event-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">EVENT STREAM</p>
                <h2>事件流</h2>
              </div>
              <span className="stream-count">
                {eventRows.length} / {EVENT_STREAM_CAPACITY}
              </span>
            </div>
            <div
              className="event-stream"
              data-testid="event-stream"
              role="log"
              aria-label="播放器事件流，最新在上"
            >
              {eventRows.length === 0 ? (
                <p className="empty-stream">等待事件…</p>
              ) : (
                eventRows.map((row) => (
                  <article
                    key={row.id}
                    className="event-row"
                    data-testid="event-row"
                    data-event-type={row.type}
                    data-role={row.role}
                  >
                    <div className="event-row-head">
                      <span className="event-type">{row.type}</span>
                      {row.role ? (
                        <span className={`event-role role-${row.role}`}>{row.role}</span>
                      ) : null}
                      <time className="event-time">{formatTimestamp(row.at)}</time>
                    </div>
                    <p className="event-detail">{row.detail}</p>
                  </article>
                ))
              )}
            </div>
          </section>
        </aside>
      </main>

      <footer className="site-footer">
        <span>合成素材 · kernel zero runtime deps · headless by design</span>
        <span>生产构建部署于 /dual-track-player/ 子路径</span>
      </footer>
    </div>
  )
}

export function App() {
  const player = useCreatePlayer({
    autoPlay: false,
    media: {
      muteFollower: true,
      playsInline: true,
    },
  })

  return (
    <PlayerProvider player={player}>
      <DemoWorkspace />
    </PlayerProvider>
  )
}
