import { describe, expect, it } from "vitest"
import { createFakeAdapter, flushMediaEvents } from "../testing/fake-adapter"
import type { MediaConfig, PlayerVariant } from "../types"
import { MediaGroup, type GroupSignal } from "./group"

const editedVariant: PlayerVariant = {
  id: "edited",
  available: true,
  tracks: [{ src: "v.mp4", kind: "visual" }],
}

const completeVariant: PlayerVariant = {
  id: "complete",
  available: true,
  tracks: [
    { src: "a.mp3", kind: "audio" },
    { src: "v.mp4", kind: "visual", loop: true },
  ],
}

function setup(
  overrides: Partial<MediaConfig> = {},
  now: () => number = () => 0,
) {
  const signals: GroupSignal[] = []
  const group = new MediaGroup({
    emit: (signal) => signals.push(signal),
    now,
    media: {
      muteFollower: true,
      inactivePreload: "none",
      playsInline: false,
      disablePictureInPicture: false,
      crossOrigin: null,
      ...overrides,
    },
  })
  return { group, signals }
}

describe("MediaGroup：主从判定与轨属性", () => {
  it("变体含 audio → audio 是 master、visual 是静音 loop follower", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)

    group.setVariant(completeVariant, { playing: false })

    expect(group.masterKind).toBe("audio")
    expect(group.followerKind).toBe("visual")
    expect(audio.muted).toBe(false)
    expect(visual.muted).toBe(true)
    expect(visual.loop).toBe(true)
    expect(audio.src).toBe("a.mp3")
    expect(visual.src).toBe("v.mp4")
  })

  it("播放速率应用到两端（loop 视觉轨保持同速才不会持续掉队）", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: false })

    group.setRate(2)

    expect(audio.playbackRate).toBe(2)
    expect(visual.playbackRate).toBe(2)

    // 切到单轨变体后，新激活的轨也沿用当前速率。
    group.setVariant(editedVariant, { playing: false })
    expect(visual.playbackRate).toBe(2)
  })

  it("只有 visual 的变体 → visual 是 master，且没有 follower", () => {
    const { group } = setup()
    const visual = createFakeAdapter()
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: false })
    expect(group.masterKind).toBe("visual")
    expect(group.followerKind).toBeNull()
  })

  it("切到不含 audio 的变体时释放该轨资源（等价于现状卸载 audio 元素）", () => {
    const { group } = setup()
    const audio = createFakeAdapter({ duration: 60 })
    const visual = createFakeAdapter({ duration: 4 })
    group.attach("visual", visual)
    group.attach("audio", audio)

    group.setVariant(completeVariant, { playing: false })
    expect(audio.src).toBe("a.mp3")

    group.setVariant(editedVariant, { playing: false })
    expect(audio.src).toBeNull()
  })

  it("R1：元素晚于 setVariant 挂载时，立刻被赋 src（否则永远停在 loading）", () => {
    const { group } = setup()
    group.setVariant(completeVariant, { playing: false })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("audio", audio)
    expect(audio.src).toBe("a.mp3")
    expect(group.readings().masterReady).toBe(false)
  })
})

describe("MediaGroup：transport 起播协议", () => {
  it("等两端 canplay → 只调 master.play() → master playing 后才拉起 follower", async () => {
    const trace: string[] = []
    const { group } = setup()
    const visual = createFakeAdapter({ label: "visual", trace, duration: 4 })
    const audio = createFakeAdapter({ label: "audio", trace, duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })

    // master 先就绪：还不能起播（要等 follower）
    audio.emitReady()
    expect(trace).not.toContain("audio:play")

    // follower 就绪 → 只调 master
    visual.emitReady()
    expect(trace).toContain("audio:play")
    expect(trace).not.toContain("visual:play")

    // master 真正 playing 之后才拉起 follower
    await flushMediaEvents()
    expect(trace.indexOf("audio:event:playing")).toBeLessThan(
      trace.indexOf("visual:play"),
    )
  })

  it("follower 就绪早于 master 也能起播（两端就绪判定不依赖顺序）", async () => {
    const trace: string[] = []
    const { group } = setup()
    const visual = createFakeAdapter({ label: "visual", trace, duration: 4 })
    const audio = createFakeAdapter({ label: "audio", trace, duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })

    visual.emitReady()
    expect(trace).not.toContain("audio:play")
    audio.emitReady()
    await flushMediaEvents()
    expect(trace).toContain("visual:play")
  })

  it("暂停：先 master（立即停声）后 follower", async () => {
    const trace: string[] = []
    const { group } = setup()
    const visual = createFakeAdapter({ label: "visual", trace, duration: 4 })
    const audio = createFakeAdapter({ label: "audio", trace, duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    trace.length = 0
    group.pause()
    expect(trace.indexOf("audio:pause")).toBeLessThan(
      trace.indexOf("visual:pause"),
    )
    expect(audio.paused).toBe(true)
    expect(visual.paused).toBe(true)
  })

  it("play() 被拒（自动播放策略）→ 发 play-failed 让上层归类", async () => {
    const { group, signals } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60, rejectPlay: "not-allowed" })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    expect(signals.some((signal) => signal.type === "play-failed")).toBe(true)
  })

  it("起播凭据被自己打断（AbortError）→ 不撤起播意图，下一次就绪仍重试起播", async () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4, rejectPlay: "aborted" })
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: true })

    visual.emitReady()
    await flushMediaEvents()
    expect(visual.calls.filter((call) => call === "play")).toHaveLength(1)

    // 意图还在（seek 期间的那次 pause 不该顺手把它撤掉）：再就绪一次就会重新起播。
    visual.emitReady()
    await flushMediaEvents()
    expect(visual.calls.filter((call) => call === "play")).toHaveLength(2)
  })

  it("play() 被拒（非打断的真实失败）→ 仍撤回起播意图，不空转重试", async () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4, rejectPlay: "generic" })
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: true })

    visual.emitReady()
    await flushMediaEvents()
    expect(visual.calls.filter((call) => call === "play")).toHaveLength(1)

    visual.emitReady()
    await flushMediaEvents()
    expect(visual.calls.filter((call) => call === "play")).toHaveLength(1)
  })
})

describe("MediaGroup：seek 协议", () => {
  it("两端暂停并各自落位（follower 按 loop 取模），master seeked 后恢复", async () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    group.seek(10)
    expect(audio.paused).toBe(true)
    expect(visual.paused).toBe(true)
    expect(audio.currentTime).toBe(10)
    expect(visual.currentTime).toBe(2) // 10 % 4

    const playsBefore = audio.calls.filter((call) => call === "play").length
    audio.emitSeeked()
    await flushMediaEvents()
    const playsAfter = audio.calls.filter((call) => call === "play").length
    expect(playsAfter).toBeGreaterThan(playsBefore)
  })

  it("metadata 未到时 seek 挂起，loadedmetadata 后再落位", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 30 })
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: false })

    group.seek(12)
    expect(visual.currentTime).toBe(0) // 还没落位
    visual.emitReady()
    expect(visual.currentTime).toBe(12)
  })

  /**
   * 同点 seek（目标 == 当前位置）：浏览器对"位置没变"的赋值不发 `seeking`/`seeked`，
   * 照标准路径走就会把 transport 停在"等一个永远不来的事件"上。真实用户报的
   * "点开之后停在暂停、没有自动播放"就是这一族（续播游标正好等于元素当前位置）。
   */
  it("同点 seek：不动元素、不暂停，直接以 seeked 收尾", async () => {
    const { group, signals } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    audio.currentTime = 10
    audio.emitSeeked() // 元素已经稳稳停在这个位置上（上一次 seek 早收尾了）
    visual.currentTime = 2
    visual.emitSeeked()

    signals.length = 0
    group.seek(10)

    expect(audio.paused).toBe(false) // 没有白白暂停
    expect(visual.paused).toBe(false)
    expect(audio.currentTime).toBe(10)
    expect(signals).toEqual([{ type: "seeked", kind: "audio" }])
  })
})

describe("MediaGroup：读数（快照的唯一来源）", () => {
  it("drift 反映 follower 与期望视觉位置的偏差", async () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    audio.currentTime = 10
    visual.currentTime = 2.5
    expect(group.readings().drift).toBeCloseTo(0.5)
  })

  it("follower 的事件只是信号（kind=visual），带不出主状态", async () => {
    const { group, signals } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    signals.length = 0
    visual.emitWaiting()
    expect(signals).toEqual([{ type: "waiting", kind: "visual" }])
  })

  it("follower 卡顿进 followerBuffering（与 master 的 buffering 正交）", async () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    expect(group.readings().followerBuffering).toBe(false)
    visual.emitWaiting()
    expect(group.readings().followerBuffering).toBe(true)
    // 画面恢复 → 清位
    visual.emit("playing")
    expect(group.readings().followerBuffering).toBe(false)
  })

  it("没有 follower 轨（剪辑版）时 followerBuffering 恒为 false", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 30 })
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: true })
    visual.emitReady()
    visual.emitWaiting()
    expect(group.readings().followerBuffering).toBe(false)
  })

  it("playedMs 只在 master 推进时累计", async () => {
    let clock = 0
    const { group } = setup({}, () => clock)
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    clock = 5000
    expect(group.readings().playedMs).toBe(5000)
    group.pause()
    expect(group.readings().playedMs).toBe(5000)
    clock = 9000
    expect(group.readings().playedMs).toBe(5000)
  })

  it("seekable 取 master 的可寻区间；时长未知时为 null", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 30 })
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: false })
    expect(group.readings().masterDuration).toBe(30)
    expect(group.readings().seekable).toEqual([0, 30])

    visual.setDuration(Number.NaN)
    expect(group.readings().masterDuration).toBeNull()
  })
})

describe("MediaGroup：元素卸载后的读数（P2b 接线发现）", () => {
  it("detach 之后 masterPosition 仍返回最后已知位置（供时长记录/续播捕获）", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 30 })
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: false })
    visual.emitReady()

    visual.currentTime = 12
    visual.emit("timeupdate")
    expect(group.readings().masterPosition).toBe(12)

    group.detach("visual")
    expect(group.readings().masterPosition).toBe(12)
  })

  it("切变体（换片）会清掉上一条轨的最后位置", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 30 })
    group.attach("visual", visual)
    group.setVariant(editedVariant, { playing: false })
    visual.emitReady()
    visual.currentTime = 12
    visual.emit("timeupdate")

    group.setVariant(completeVariant, { playing: false })
    expect(group.readings().masterPosition).toBe(0)
  })
})

describe("MediaGroup：切变体的位置落位", () => {
  it("reset（0）也会落位：切版本后元素位置归零", () => {
    const { group } = setup()
    const audio = createFakeAdapter({ duration: 60 })
    const visual = createFakeAdapter({ duration: 4 })
    group.attach("visual", visual)
    group.attach("audio", audio)

    group.setVariant(editedVariant, { playing: false })
    visual.emitReady()
    visual.currentTime = 9

    group.setVariant(completeVariant, { playing: false, resumePosition: 0 })
    expect(audio.currentTime).toBe(0)
    audio.emitReady()
    expect(audio.currentTime).toBe(0)
    expect(visual.currentTime).toBe(0)
  })
})

describe("MediaGroup：重叠挂载（AnimatePresence 退出动画期间新旧树共存）", () => {
  it("detach 带身份：旧树卸载不得夺走新树刚挂上的元素", () => {
    const { group } = setup()
    const first = createFakeAdapter({ duration: 30 })
    const second = createFakeAdapter({ duration: 30 })

    group.setVariant(editedVariant, { playing: false })
    group.attach("visual", first)
    // 新树挂上（内部替换）
    group.attach("visual", second)
    // 旧树此刻才卸载：身份不匹配 → 不生效
    group.detach("visual", first)
    expect(group.adapterOf("visual")).toBe(second)

    // 身份匹配时才真正卸载，并且会停下被卸载的元素（避免双份声音）
    group.detach("visual", second)
    expect(group.adapterOf("visual")).toBeNull()
  })

  it("卸载元素时把它暂停（重叠挂载期间不得双份出声）", () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 30 })
    group.setVariant(editedVariant, { playing: false })
    group.attach("visual", visual)
    visual.emitReady()
    group.play()
    expect(visual.paused).toBe(false)

    group.detach("visual", visual)
    expect(visual.paused).toBe(true)
  })
})

describe("MediaGroup：卡顿后的重新对表", () => {
  /** 起播一个完整版（audio 主时钟 60s + visual loop 4s），master 位置 10 → follower 期望 2。 */
  async function started() {
    const { group, signals } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    audio.advance(10)
    visual.advance(2)
    return { group, signals, visual, audio }
  }

  it("master 卡顿恢复后把 follower 拉回期望位置（错位不再留着）", async () => {
    const { group, visual, audio } = await started()

    // master 卡住（waiting）期间它停在 10，follower 没人叫停、继续跑了 0.5s
    audio.emitWaiting()
    visual.advance(2.5)
    expect(group.readings().drift).toBeCloseTo(0.5)

    // master 恢复 playing → 对表回 10 % 4 = 2
    audio.emit("playing")
    expect(visual.currentTime).toBe(2)
    expect(group.readings().drift).toBeCloseTo(0)
  })

  it("follower 自己卡顿恢复后同样对表（master 已经走远）", async () => {
    const { group, visual, audio } = await started()

    // follower 卡住 → 恢复时它落后了 0.7s（master 一直在走）
    visual.emitWaiting()
    visual.advance(1.3)
    audio.advance(10)
    expect(group.readings().followerBuffering).toBe(true)

    visual.emit("playing")
    expect(visual.currentTime).toBe(2)
    expect(group.readings().followerBuffering).toBe(false)
  })

  it("偏差小于阈值时不重新落位（避免每次恢复都平白 seek 一下画面）", async () => {
    const { group, visual, audio } = await started()

    visual.advance(2.05) // 偏差 0.05s < 0.15s
    const writes = () =>
      visual.calls.filter((call) => call.startsWith("currentTime=")).length
    const before = writes()

    audio.emit("playing")
    expect(visual.currentTime).toBe(2.05)
    expect(writes()).toBe(before)
    expect(group.readings().drift).toBeCloseTo(0.05)
  })

  it("master 暂停时不写 follower（暂停语义不是卡顿）", async () => {
    const { visual, audio } = await started()

    visual.advance(2.5) // 偏差 0.5s，但 master 停了
    audio.pause()
    const before = visual.currentTime
    visual.emit("playing")
    expect(visual.currentTime).toBe(before)
  })
})

describe("MediaGroup：follower 的 canplay 与 settling 守卫（follower-sync.ts）", () => {
  /** 起播一个完整版（audio 主时钟 60s + visual loop 4s），master 10 → follower 期望 2。 */
  async function started() {
    const { group, signals } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    audio.advance(10)
    visual.advance(2)
    return { group, signals, visual, audio }
  }

  const writesOf = (adapter: ReturnType<typeof createFakeAdapter>) =>
    adapter.calls.filter((call) => call.startsWith("currentTime=")).length

  it("follower 的 canplay 永不对齐（哪怕偏差远超阈值）；恢复的 playing 帧才对表", async () => {
    const { group, visual, audio } = await started()
    audio.advance(12.5) // 期望视觉位置 12.5 % 4 = 0.5；follower 停在 2 → 偏差 1.5s
    const writesBefore = writesOf(visual)

    visual.emit("canplay")
    expect(visual.currentTime).toBe(2)
    expect(writesOf(visual)).toBe(writesBefore)

    // 对表只发生在恢复帧上（偏差 1.5 ≥ 0.15），并置 settling 守卫。
    visual.emit("playing")
    expect(visual.currentTime).toBe(0.5)
    expect(group.readings().followerSettling).toBe(true)
  })

  it("follower 的 play() 被拒后，canplay 只重试播放、绝不 seek", async () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4, rejectPlay: "aborted" })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()

    // master 已在播；follower 的起播被自己人打断 → 画面还停着。
    expect(audio.paused).toBe(false)
    expect(visual.paused).toBe(true)

    audio.advance(10)
    visual.advance(2) // 与期望位置一致，排除对表干扰
    const writesBefore = writesOf(visual)
    const playsBefore = visual.calls.filter((call) => call === "play").length

    visual.setRejectPlay(null)
    visual.emit("canplay")
    expect(visual.paused).toBe(false)
    expect(visual.calls.filter((call) => call === "play")).toHaveLength(
      playsBefore + 1,
    )
    expect(writesOf(visual)).toBe(writesBefore)
    expect(visual.currentTime).toBe(2)
  })

  it("已缓冲的 seek：follower 的 seeked 立即释放守卫，之后的恢复帧仍可对表", async () => {
    const { group, visual, audio } = await started()

    // 画面卡顿恢复 → 触发一次被动对表（偏差 1.0s）：settling 置位。
    visual.emitWaiting()
    visual.advance(1)
    visual.emit("playing")
    expect(visual.currentTime).toBe(2) // 10 % 4
    expect(group.readings().followerSettling).toBe(true)

    // 我们下的 seek 在缓冲内完成：只有 seeked、没有 playing → 守卫立即释放
    // （否则守卫会卡死，之后再也不会恢复对表）。
    visual.emitSeeked()
    expect(group.readings().followerSettling).toBe(false)

    // 主时钟继续走；下一次恢复帧（偏差 1.0s ≥ 0.15）可以正常对表。
    audio.advance(11)
    visual.emit("playing")
    expect(visual.currentTime).toBe(3) // 11 % 4
    expect(group.readings().followerSettling).toBe(true)
  })

  it("卡顿过的 seek：守卫保持到恢复的 playing 帧（该帧跳过对表），下一帧才可对表", async () => {
    const { group, visual, audio } = await started()

    // 第一次对表 seek（画面卡顿恢复，偏差 1.0s）。
    visual.emitWaiting()
    visual.advance(1)
    visual.emit("playing")
    expect(visual.currentTime).toBe(2)
    expect(group.readings().followerSettling).toBe(true)
    const writesAfterSeek = writesOf(visual)

    // 这笔 seek 撞上未缓冲区间：先 waiting，之后 seeked 才到 → 守卫不能靠它释放。
    visual.emitWaiting()
    visual.emitSeeked()
    expect(group.readings().followerBuffering).toBe(false) // seeked 结束缓冲态
    expect(group.readings().followerSettling).toBe(true) // 但守卫还在

    // 主时钟在 follower 慢慢落位期间继续走：期望位置 10.9 % 4 = 2.9。
    audio.advance(10.9)
    // 恢复后的第一帧 playing 被守卫消费：不追加 seek；守卫在这一帧之后释放。
    visual.emit("playing")
    expect(visual.currentTime).toBe(2)
    expect(writesOf(visual)).toBe(writesAfterSeek)
    expect(group.readings().followerSettling).toBe(false)

    // 再下一帧（真正的后续恢复帧）按阈值对表到 2.9。
    visual.emit("playing")
    expect(visual.currentTime).toBeCloseTo(2.9)
    expect(writesOf(visual)).toBe(writesAfterSeek + 1)
    expect(group.readings().followerSettling).toBe(true)
  })
})

describe("MediaGroup：拖动预览（previewSeek）", () => {
  it("轻量落位 master/follower，不暂停、不发 seek 信号", async () => {
    const { group, signals } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    group.pause()
    signals.length = 0

    group.previewSeek(10)

    expect(audio.currentTime).toBe(10)
    expect(visual.currentTime).toBe(2) // 10 % 4
    expect(audio.calls).toContain("fastSeek=10")
    // 预览不是正式 seek：没有 seeking/seeked 信号。
    expect(signals).toEqual([])
  })

  it("上一笔 seek 未完成时只记最新目标，seeked 后再落位", async () => {
    const { group } = setup()
    const visual = createFakeAdapter({ duration: 4 })
    const audio = createFakeAdapter({ duration: 60 })
    group.attach("visual", visual)
    group.attach("audio", audio)
    group.setVariant(completeVariant, { playing: true })
    audio.emitReady()
    visual.emitReady()
    await flushMediaEvents()
    group.pause()

    group.previewSeek(5)
    expect(audio.currentTime).toBe(5)

    // fake 的 fastSeek 把 seeking 置位；这一笔只进合并槽，不能取消上一笔。
    group.previewSeek(8)
    expect(audio.currentTime).toBe(5)

    audio.emitSeeked()
    expect(audio.currentTime).toBe(8)
    expect(visual.currentTime).toBe(0) // 8 % 4
    expect(audio.calls).toContain("fastSeek=8")
  })
})
